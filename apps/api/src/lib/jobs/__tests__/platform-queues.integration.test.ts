import { describe, it, expect, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Worker } from "bullmq";

// Frontiere : l'API Steam. Redis (BullMQ) et BDD sont reels.
vi.mock("../../../modules/platforms/steam/steam.client.js", () => ({
  getOwnedGames: vi.fn(),
  getPlayerSummary: vi.fn(),
}));

import { db, users, connectedServices } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { getOwnedGames } from "../../../modules/platforms/steam/steam.client.js";
import { linkSteamAccount } from "../../../modules/platforms/steam/steam.service.js";
import { workerConnection } from "../connection.js";
import {
  ACHIEVEMENTS_SYNC_QUEUE,
  PLATFORM_SYNC_QUEUE,
  createQueue,
  enqueueAchievementsSync,
  enqueuePlatformSync,
  type AchievementsSyncJob,
  type PlatformSyncJob,
} from "../queues.js";
import { startPlatformSyncWorker } from "../workers.js";

// Prefixe unique : le Redis local est partage, on ne touche qu'a nos cles et on les
// supprime (obliterate) a la fin. Aucun FLUSH.
const prefix = `test-plateformes-${randomUUID()}`;
const syncQueue = createQueue<PlatformSyncJob>(PLATFORM_SYNC_QUEUE, { prefix });
const achQueue = createQueue<AchievementsSyncJob>(ACHIEVEMENTS_SYNC_QUEUE, { prefix });
const workers: Worker[] = [];
const log = { info: () => {}, error: () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(25);
  }
}

const achJob = (userGameId: string): AchievementsSyncJob => ({
  userGameId,
  connectionId: "c",
  externalId: "1",
  platformCode: "pc",
  progressMarker: "10",
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  for (const q of [syncQueue, achQueue]) {
    await q.obliterate({ force: true });
    await q.close();
  }
});

beforeEach(async () => {
  await syncQueue.obliterate({ force: true });
  await achQueue.obliterate({ force: true });
});

describe("file platform-sync (BullMQ reel)", () => {
  it("deux demandes pour la meme connexion donnent un seul job, une autre connexion en donne un second", async () => {
    await enqueuePlatformSync(["conn-1"], { queue: syncQueue });
    await enqueuePlatformSync(["conn-1", "conn-2"], { queue: syncQueue });
    expect(await syncQueue.getWaitingCount()).toBe(2);
  });

  it("la cle de deduplication reste posee pendant que le job s'execute", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = false;
    const w = new Worker<PlatformSyncJob>(
      PLATFORM_SYNC_QUEUE,
      async () => {
        started = true;
        await gate;
      },
      { connection: workerConnection(), prefix },
    );
    workers.push(w);

    await enqueuePlatformSync(["conn-active"], { queue: syncQueue });
    await waitFor(() => started);
    await enqueuePlatformSync(["conn-active"], { queue: syncQueue });

    expect(await syncQueue.getWaitingCount()).toBe(0);
    release();
    await w.close();
  });
});

describe("file achievements-sync (BullMQ reel)", () => {
  it("une demande pendant l'execution cree un second job quand le processeur a retire la cle", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = false;
    const w = new Worker<AchievementsSyncJob>(
      ACHIEVEMENTS_SYNC_QUEUE,
      async (job) => {
        await job.removeDeduplicationKey();
        started = true;
        await gate;
      },
      { connection: workerConnection(), prefix },
    );
    workers.push(w);

    await enqueueAchievementsSync([achJob("ug-1")], { queue: achQueue });
    await waitFor(() => started);
    await enqueueAchievementsSync([achJob("ug-1")], { queue: achQueue });

    expect(await achQueue.getWaitingCount()).toBe(1);
    release();
    await w.close();
  });
});

describe("worker platform-sync : statut d'echec (BullMQ reel)", () => {
  it("n'ecrit error qu'apres le dernier essai, pas pendant les nouveaux essais", async () => {
    await db.delete(connectedServices);
    await db.delete(users);
    const [u] = await db
      .insert(users)
      .values({ email: "q@test.com", username: "queuer", passwordHash: "x" })
      .returning({ id: users.id });
    await linkSteamAccount(u.id, "76561198000000003", "Queuer");
    const [conn] = await db.select().from(connectedServices).where(eq(connectedServices.userId, u.id));

    const statusAtCall: (string | null)[] = [];
    vi.mocked(getOwnedGames).mockImplementation(async () => {
      const [c] = await db.select().from(connectedServices).where(eq(connectedServices.id, conn.id));
      statusAtCall.push(c.lastSyncStatus);
      throw new Error("ECONNRESET");
    });

    workers.push(startPlatformSyncWorker(log, { prefix }));
    await syncQueue.add(
      "sync",
      { connectionId: conn.id },
      { attempts: 2, backoff: { type: "fixed", delay: 50 } },
    );

    await waitFor(async () => {
      const [c] = await db.select().from(connectedServices).where(eq(connectedServices.id, conn.id));
      return c.lastSyncStatus === "error";
    });

    // Au second essai (le dernier), le premier echec n'avait rien ecrit.
    expect(statusAtCall).toEqual([null, null]);
    const [c] = await db.select().from(connectedServices).where(eq(connectedServices.id, conn.id));
    expect(c.lastSyncError).toBe("La synchronisation a echoue, elle sera retentee plus tard.");
  });
});

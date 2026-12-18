import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { db, users, connectedServices, services } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { workerConnection } from "../connection.js";
import {
  SCHEDULER_NAMES,
  processSchedulerJob,
  selectConnectionsToResync,
  setupSchedulers,
} from "../schedulers.js";

const log = { info: vi.fn(), error: vi.fn() };

describe("selectConnectionsToResync (fan-out du re-sync)", () => {
  beforeEach(async () => {
    await db.delete(connectedServices);
    await db.delete(users);
  });

  it("garde les connexions jamais synchronisees et en ok ou error, exclut reauth_required et les services sans API", async () => {
    const [steam] = await db.select().from(services).where(eq(services.code, "steam"));
    const [noApi] = await db
      .insert(services)
      .values({ name: "Sans API", code: `noapi-${randomUUID().slice(0, 8)}`, apiAvailable: false })
      .returning();
    const mk = async (n: string) =>
      (await db.insert(users).values({ email: `${n}@t.com`, username: n, passwordHash: "x" }).returning())[0].id;
    const link = async (userId: string, serviceId: string, status: "ok" | "error" | "reauth_required" | null) =>
      (
        await db
          .insert(connectedServices)
          .values({ userId, serviceId, externalUserId: userId, lastSyncStatus: status })
          .returning()
      )[0].id;

    const never = await link(await mk("u1"), steam.id, null);
    const ok = await link(await mk("u2"), steam.id, "ok");
    const err = await link(await mk("u3"), steam.id, "error");
    await link(await mk("u4"), steam.id, "reauth_required");
    await link(await mk("u5"), noApi.id, null);

    try {
      const ids = await selectConnectionsToResync();
      expect(ids.sort()).toEqual([never, ok, err].sort());
    } finally {
      await db.delete(connectedServices);
      await db.delete(services).where(eq(services.id, noApi.id));
    }
  });
});

describe("processSchedulerJob", () => {
  const deps = () => ({
    selectConnections: vi.fn().mockResolvedValue(["c1", "c2"]),
    enqueueSync: vi.fn().mockResolvedValue(undefined),
    enqueueEnrich: vi.fn().mockResolvedValue(undefined),
    runReleaseRefresh: vi.fn().mockResolvedValue(null),
  });

  it("platform-resync enfile une synchro par connexion retenue", async () => {
    const d = deps();
    await processSchedulerJob({ name: SCHEDULER_NAMES.platformResync }, log, d);
    expect(d.enqueueSync).toHaveBeenCalledWith(["c1", "c2"]);
    expect(d.enqueueEnrich).not.toHaveBeenCalled();
  });

  it("metadata-refresh lance l'enrichissement du catalogue, sans recommandations", async () => {
    const d = deps();
    await processSchedulerJob({ name: SCHEDULER_NAMES.metadataRefresh }, log, d);
    expect(d.enqueueEnrich).toHaveBeenCalledOnce();
    expect(d.enqueueSync).not.toHaveBeenCalled();
  });

  it("release-refresh lance le refresh des sorties", async () => {
    const d = deps();
    await processSchedulerJob({ name: SCHEDULER_NAMES.releaseRefresh }, log, d);
    expect(d.runReleaseRefresh).toHaveBeenCalledOnce();
  });
});

// Vrai Redis : prefixe unique (le Redis local est partage), obliterate a la fin, aucun FLUSH.
describe("setupSchedulers (BullMQ reel)", () => {
  const prefix = `test-plateformes-${randomUUID()}`;
  const queue = new Queue("scheduler", { connection: workerConnection(), prefix });
  const ids = async () => (await queue.getJobSchedulers()).map((s) => s.key).sort();
  const all = ["metadata-refresh", "platform-resync", "release-refresh"];

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it("pose les trois planifications quand tout est actif, en heure de Paris", async () => {
    await setupSchedulers(queue, { RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "7" }, log);
    expect(await ids()).toEqual(all);
    const resync = (await queue.getJobSchedulers()).find((s) => s.key === "platform-resync");
    expect(resync).toMatchObject({ pattern: "0 4 * * *", tz: "Europe/Paris" });
    const release = (await queue.getJobSchedulers()).find((s) => s.key === "release-refresh");
    expect(release?.pattern).toBe("0 7 * * *");
  });

  it("est idempotent : un second demarrage ne duplique rien", async () => {
    await setupSchedulers(queue, { RELEASE_REFRESH_ENABLED: "true" }, log);
    await setupSchedulers(queue, { RELEASE_REFRESH_ENABLED: "true" }, log);
    expect(await ids()).toEqual(all);
  });

  it("retire les planifications que les variables coupent", async () => {
    await setupSchedulers(queue, { RELEASE_REFRESH_ENABLED: "true" }, log);
    expect(await ids()).toEqual(all);

    await setupSchedulers(queue, { PLATFORM_RESYNC_ENABLED: "false" }, log);
    expect(await ids()).toEqual(["metadata-refresh"]);
  });

  it("retire release-refresh et journalise quand l'heure est invalide", async () => {
    const l = { info: vi.fn(), error: vi.fn() };
    await setupSchedulers(queue, { RELEASE_REFRESH_ENABLED: "true", RELEASE_REFRESH_HOUR: "6h" }, l);
    expect(await ids()).toEqual(["metadata-refresh", "platform-resync"]);
    expect(l.error).toHaveBeenCalledOnce();
  });
});

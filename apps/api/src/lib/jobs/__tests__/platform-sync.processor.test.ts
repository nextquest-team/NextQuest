import { describe, it, expect, beforeEach, vi } from "vitest";

// Frontieres : l'API Steam et la file de jobs (Redis). BDD, adaptateur, import
// et service de synchro restent reels.
vi.mock("../../../modules/platforms/steam/steam.client.js", () => ({
  getOwnedGames: vi.fn(),
  getPlayerSummary: vi.fn(),
}));
vi.mock("../queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../queues.js")>()),
  enqueueAchievementsSync: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../igdb-enrich.queue.js", () => ({
  enqueueIgdbEnrich: vi.fn().mockResolvedValue(undefined),
}));

import { UnrecoverableError } from "bullmq";
import pino from "pino";
import { db, users, connectedServices, userGames, games } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { getOwnedGames } from "../../../modules/platforms/steam/steam.client.js";
import { linkSteamAccount } from "../../../modules/platforms/steam/steam.service.js";
import { runPlatformSync, markSyncFailure } from "../../../modules/platforms/core/platform-sync.service.js";
import { ReauthRequiredError } from "../../../modules/platforms/core/platform-errors.js";
import {
  processPlatformSync,
  handlePlatformSyncFailed,
  UnrecoverableSyncError,
} from "../platform-sync.processor.js";
import { enqueueAchievementsSync } from "../queues.js";
import { enqueueIgdbEnrich } from "../igdb-enrich.queue.js";

const mockedOwned = vi.mocked(getOwnedGames);
const mockedAch = vi.mocked(enqueueAchievementsSync);
const mockedEnrich = vi.mocked(enqueueIgdbEnrich);
const log = { info: vi.fn(), error: vi.fn() };

const owned = (appid: number, name: string, playtimeMinutes: number) => ({
  appid,
  name,
  playtimeMinutes,
  playtimeRecentMinutes: 0,
});

async function cleanup() {
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(connectedServices);
  await db.delete(users);
}

async function linkedUser() {
  const [u] = await db
    .insert(users)
    .values({ email: "sync@test.com", username: "syncer", passwordHash: "x" })
    .returning({ id: users.id });
  await linkSteamAccount(u.id, "76561198000000001", "Syncer");
  const [c] = await db
    .select()
    .from(connectedServices)
    .where(eq(connectedServices.userId, u.id));
  return { userId: u.id, connectionId: c.id };
}

const connection = async (id: string) =>
  (await db.select().from(connectedServices).where(eq(connectedServices.id, id)))[0];

beforeEach(async () => {
  vi.clearAllMocks();
  await cleanup();
});

describe("processPlatformSync", () => {
  it("une synchro reussie ecrit ok, la date de succes et l'essai, et vide l'erreur precedente", async () => {
    const { connectionId } = await linkedUser();
    await db
      .update(connectedServices)
      .set({ lastSyncStatus: "error", lastSyncError: "ancien echec" })
      .where(eq(connectedServices.id, connectionId));
    mockedOwned.mockResolvedValue([owned(10, "Alpha", 120)]);

    const processedOn = Date.now();
    await processPlatformSync({ data: { connectionId }, processedOn }, log);

    const c = await connection(connectionId);
    expect(c.lastSyncStatus).toBe("ok");
    expect(c.lastSyncError).toBeNull();
    expect(c.lastSyncedAt).not.toBeNull();
    expect(c.lastSyncAttemptAt?.getTime()).toBe(processedOn);
  });

  it("n'enfile les succes que des jeux deja lances, avec leur marqueur", async () => {
    const { connectionId } = await linkedUser();
    mockedOwned.mockResolvedValue([owned(10, "Joue", 120), owned(11, "Jamais lance", 0)]);

    await processPlatformSync({ data: { connectionId }, processedOn: Date.now() }, log);

    expect(mockedAch).toHaveBeenCalledOnce();
    const jobs = mockedAch.mock.calls[0][0];
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      connectionId,
      externalId: "10",
      platformCode: "pc",
      progressMarker: "120",
    });
  });

  it("enrichit IGDB seulement si la synchro a cree des jeux", async () => {
    const { userId, connectionId } = await linkedUser();
    mockedOwned.mockResolvedValue([owned(10, "Alpha", 120)]);

    await processPlatformSync({ data: { connectionId }, processedOn: Date.now() }, log);
    expect(mockedEnrich).toHaveBeenCalledOnce();
    expect(mockedEnrich).toHaveBeenCalledWith(userId, { thenRecommend: true });

    // Deuxieme passe : meme bibliotheque, rien de nouveau.
    mockedEnrich.mockClear();
    await processPlatformSync({ data: { connectionId }, processedOn: Date.now() + 1 }, log);
    expect(mockedEnrich).not.toHaveBeenCalled();
  });

  it("une file des succes en panne n'echoue pas la synchro, avec le logger pino du worker", async () => {
    // Le worker recoit un vrai logger pino, dont les methodes dependent de `this` :
    // les passer detachees ferait planter la journalisation de l'erreur elle-meme.
    const lines: string[] = [];
    const pinoLog = pino({}, { write: (l: string) => void lines.push(l) });
    const { connectionId } = await linkedUser();
    mockedOwned.mockResolvedValue([owned(10, "Alpha", 120)]);
    mockedAch.mockRejectedValueOnce(new Error("redis down"));

    await processPlatformSync({ data: { connectionId }, processedOn: Date.now() }, pinoLog);

    expect((await connection(connectionId)).lastSyncStatus).toBe("ok");
    expect(lines.join("")).toContain("Enfilement des succes echoue");
  });

  it("un jeu absent de la nouvelle liste reste dans la collection", async () => {
    const { userId, connectionId } = await linkedUser();
    mockedOwned.mockResolvedValueOnce([owned(10, "Alpha", 60), owned(11, "Beta", 60)]);
    await processPlatformSync({ data: { connectionId }, processedOn: Date.now() }, log);

    mockedOwned.mockResolvedValueOnce([owned(10, "Alpha", 90)]);
    await processPlatformSync({ data: { connectionId }, processedOn: Date.now() + 1 }, log);

    const rows = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(rows).toHaveLength(2);
  });

  it("une bibliotheque vide (profil prive) est une erreur d'acces sans nouvel essai", async () => {
    const { connectionId } = await linkedUser();
    mockedOwned.mockResolvedValue([]);

    const err = await processPlatformSync(
      { data: { connectionId }, processedOn: Date.now() },
      log,
    ).catch((e) => e);

    expect(err).toBeInstanceOf(UnrecoverableSyncError);
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect(err.status).toBe("error");
    expect(err.message).toMatch(/publics/);
  });

  it("une panne reseau est relancee telle quelle pour que BullMQ rejoue", async () => {
    const { connectionId } = await linkedUser();
    mockedOwned.mockRejectedValue(new Error("ECONNRESET"));

    const err = await processPlatformSync(
      { data: { connectionId }, processedOn: Date.now() },
      log,
    ).catch((e) => e);

    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect(err.message).toBe("ECONNRESET");
  });

  it("une erreur de reliaison donne un echec non rejouable au statut reauth_required", async () => {
    const { connectionId } = await linkedUser();
    mockedOwned.mockRejectedValue(new ReauthRequiredError("jeton expire"));
    const err = await processPlatformSync(
      { data: { connectionId }, processedOn: Date.now() },
      log,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(UnrecoverableSyncError);
    expect(err.status).toBe("reauth_required");
  });

  it("un compte delie termine sans erreur ni appel a la plateforme", async () => {
    const { connectionId } = await linkedUser();
    await db.delete(connectedServices).where(eq(connectedServices.id, connectionId));

    await expect(
      processPlatformSync({ data: { connectionId }, processedOn: Date.now() }, log),
    ).resolves.toBeUndefined();
    expect(mockedOwned).not.toHaveBeenCalled();
  });

  it("un essai plus recent n'est pas ecrase par la fin d'un essai perime", async () => {
    const { connectionId } = await linkedUser();
    // Pendant la lecture chez Steam, un autre job demarre un essai plus recent.
    mockedOwned.mockImplementation(async () => {
      await db
        .update(connectedServices)
        .set({ lastSyncAttemptAt: new Date("2030-01-01T00:00:00Z"), lastSyncStatus: "error", lastSyncError: "plus recent" })
        .where(eq(connectedServices.id, connectionId));
      return [owned(10, "Alpha", 60)];
    });

    await runPlatformSync(connectionId, { attemptAt: new Date("2029-01-01T00:00:00Z") });

    const c = await connection(connectionId);
    expect(c.lastSyncStatus).toBe("error");
    expect(c.lastSyncError).toBe("plus recent");
    expect(c.lastSyncedAt).toBeNull();
  });
});

describe("handlePlatformSyncFailed", () => {
  const attemptAt = new Date("2026-12-18T10:00:00Z");

  async function setup() {
    const { connectionId } = await linkedUser();
    await db
      .update(connectedServices)
      .set({ lastSyncAttemptAt: attemptAt })
      .where(eq(connectedServices.id, connectionId));
    const job = (attemptsMade: number) => ({
      data: { connectionId },
      attemptsMade,
      opts: { attempts: 3 },
      processedOn: attemptAt.getTime(),
    });
    return { connectionId, job };
  }

  it("n'ecrit rien tant qu'il reste des essais", async () => {
    const { connectionId, job } = await setup();
    await handlePlatformSyncFailed(job(2), new Error("ECONNRESET"));
    expect((await connection(connectionId)).lastSyncStatus).toBeNull();
  });

  it("ecrit error au dernier essai, avec un message lisible sans le detail technique", async () => {
    const { connectionId, job } = await setup();
    await handlePlatformSyncFailed(job(3), new Error("connect ECONNREFUSED 10.0.0.1:443 token=abc"));
    const c = await connection(connectionId);
    expect(c.lastSyncStatus).toBe("error");
    expect(c.lastSyncError).toBe("La synchronisation a echoue, elle sera retentee plus tard.");
  });

  it("ecrit tout de suite un echec non rejouable, avec son statut", async () => {
    const { connectionId, job } = await setup();
    await handlePlatformSyncFailed(
      job(1),
      new UnrecoverableSyncError("Relie de nouveau ton compte", "reauth_required"),
    );
    const c = await connection(connectionId);
    expect(c.lastSyncStatus).toBe("reauth_required");
    expect(c.lastSyncError).toBe("Relie de nouveau ton compte");
  });

  it("n'ecrase pas le statut d'un essai plus recent", async () => {
    const { connectionId, job } = await setup();
    await db
      .update(connectedServices)
      .set({ lastSyncAttemptAt: new Date("2026-12-18T11:00:00Z"), lastSyncStatus: "ok" })
      .where(eq(connectedServices.id, connectionId));
    await handlePlatformSyncFailed(job(3), new Error("x"));
    expect((await connection(connectionId)).lastSyncStatus).toBe("ok");
  });
});

describe("markSyncFailure", () => {
  it("tronque le message a 500 caracteres", async () => {
    const { connectionId } = await linkedUser();
    await markSyncFailure(connectionId, "error", "x".repeat(900));
    expect((await connection(connectionId)).lastSyncError).toHaveLength(500);
  });
});

import { describe, it, expect, beforeEach, vi } from "vitest";

// Frontiere : l'API Steam. BDD, adaptateur et ecriture des succes restent reels.
vi.mock("../../../modules/platforms/steam/steam.client.js", () => ({
  getSchemaForGame: vi.fn(),
  getPlayerAchievements: vi.fn(),
  getGlobalAchievementPercentages: vi.fn(),
}));

import { UnrecoverableError } from "bullmq";
import {
  db, users, games, platforms, services, userGames, connectedServices, externalAchievements,
} from "@nextquest/db";
import { eq } from "drizzle-orm";
import {
  getSchemaForGame, getPlayerAchievements, getGlobalAchievementPercentages,
} from "../../../modules/platforms/steam/steam.client.js";
import { linkSteamAccount } from "../../../modules/platforms/steam/steam.service.js";
import { PlatformAccessError } from "../../../modules/platforms/core/platform-errors.js";
import { processAchievementsSync } from "../achievements-sync.processor.js";

const mSchema = vi.mocked(getSchemaForGame);
const mPlayer = vi.mocked(getPlayerAchievements);
const mRarity = vi.mocked(getGlobalAchievementPercentages);
const log = { info: vi.fn(), error: vi.fn() };

async function cleanup() {
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(connectedServices);
  await db.delete(users);
}

async function setup() {
  const [u] = await db
    .insert(users)
    .values({ email: "achp@test.com", username: "achp", passwordHash: "x" })
    .returning({ id: users.id });
  await linkSteamAccount(u.id, "76561198000000002", "Achp");
  const [conn] = await db.select().from(connectedServices).where(eq(connectedServices.userId, u.id));
  const [g] = await db.insert(games).values({ title: "G", slug: "g-achp", steamAppid: 440 }).returning({ id: games.id });
  const [p] = await db.select({ id: platforms.id }).from(platforms).limit(1);
  const [s] = await db.select({ id: services.id }).from(services).limit(1);
  const [ug] = await db
    .insert(userGames)
    .values({ userId: u.id, gameId: g.id, platformId: p.id, serviceId: s.id })
    .returning({ id: userGames.id });
  const removeDeduplicationKey = vi.fn().mockResolvedValue(true);
  const job = (marker: string | null = "120") => ({
    data: {
      userGameId: ug.id,
      connectionId: conn.id,
      externalId: "440",
      platformCode: "pc",
      progressMarker: marker,
    },
    removeDeduplicationKey,
  });
  return { userGameId: ug.id, connectionId: conn.id, job, removeDeduplicationKey };
}

beforeEach(async () => {
  vi.clearAllMocks();
  await cleanup();
  mRarity.mockResolvedValue({ A: 12.5 });
});

describe("processAchievementsSync", () => {
  it("ecrit les succes fusionnes, la date et le marqueur de progression", async () => {
    const { userGameId, job } = await setup();
    mSchema.mockResolvedValue([
      { name: "A", displayName: "Alpha", description: "d", icon: "i" },
      { name: "B", displayName: "Beta", description: null, icon: null },
    ]);
    mPlayer.mockResolvedValue([
      { apiname: "A", achieved: true, unlockTime: 1700000000 },
      { apiname: "B", achieved: false, unlockTime: 0 },
    ]);

    await processAchievementsSync(job("120"), log);

    const rows = await db.select().from(externalAchievements).where(eq(externalAchievements.userGameId, userGameId));
    const a = rows.find((r) => r.externalId === "A")!;
    expect(a).toMatchObject({ name: "Alpha", unlocked: true, rarity: "12.50" });
    expect(a.unlockedAt?.toISOString()).toBe("2023-11-14T22:13:20.000Z");
    expect(rows.find((r) => r.externalId === "B")?.unlocked).toBe(false);
    const [ug] = await db.select().from(userGames).where(eq(userGames.id, userGameId));
    expect(ug.achievementsSyncMarker).toBe("120");
    expect(ug.achievementsSyncedAt).not.toBeNull();
  });

  it("un jeu sans succes est marque synchronise avec zero ligne", async () => {
    const { userGameId, job } = await setup();
    mSchema.mockResolvedValue(null);

    await processAchievementsSync(job(), log);

    const rows = await db.select().from(externalAchievements).where(eq(externalAchievements.userGameId, userGameId));
    expect(rows).toHaveLength(0);
    const [ug] = await db.select().from(userGames).where(eq(userGames.id, userGameId));
    expect(ug.achievementsSyncedAt).not.toBeNull();
  });

  it("retire la cle de deduplication des le debut, meme si le compte est delie", async () => {
    const { connectionId, job, removeDeduplicationKey } = await setup();
    await db.delete(connectedServices).where(eq(connectedServices.id, connectionId));

    await processAchievementsSync(job(), log);

    expect(removeDeduplicationKey).toHaveBeenCalledOnce();
    expect(mSchema).not.toHaveBeenCalled();
  });

  it("un profil prive donne un echec sans nouvel essai et n'ecrit rien", async () => {
    const { userGameId, job } = await setup();
    mSchema.mockResolvedValue([{ name: "A", displayName: "Alpha", description: null, icon: null }]);
    mPlayer.mockRejectedValue(new PlatformAccessError("rends les details publics"));

    const err = await processAchievementsSync(job(), log).catch((e) => e);

    expect(err).toBeInstanceOf(UnrecoverableError);
    expect(err.message).toBe("rends les details publics");
    const [ug] = await db.select().from(userGames).where(eq(userGames.id, userGameId));
    expect(ug.achievementsSyncedAt).toBeNull();
  });

  it("une panne passagere est relancee pour que BullMQ rejoue", async () => {
    const { job } = await setup();
    mSchema.mockRejectedValue(new Error("HTTP 503"));
    const err = await processAchievementsSync(job(), log).catch((e) => e);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
  });
});

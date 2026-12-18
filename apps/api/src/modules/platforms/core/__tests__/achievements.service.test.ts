import { describe, it, expect, beforeEach } from "vitest";
import {
  db,
  users,
  games,
  platforms,
  services,
  userGames,
  externalAchievements,
} from "@nextquest/db";
import { eq } from "drizzle-orm";
import {
  saveAchievements,
  selectGamesNeedingAchievements,
} from "../achievements.service.js";
import type { ExternalAchievement } from "../platform-adapter.js";

async function cleanup() {
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(users);
}

async function setup() {
  const [u] = await db
    .insert(users)
    .values({ email: "ach@test.com", username: "achiever", passwordHash: "x" })
    .returning({ id: users.id });
  const [g] = await db
    .insert(games)
    .values({ title: "G", slug: "g-ach" })
    .returning({ id: games.id });
  const [p] = await db.select({ id: platforms.id }).from(platforms).limit(1);
  const [s] = await db.select({ id: services.id }).from(services).limit(1);
  const [ug] = await db
    .insert(userGames)
    .values({ userId: u.id, gameId: g.id, platformId: p.id, serviceId: s.id })
    .returning({ id: userGames.id });
  return { userId: u.id, serviceId: s.id, userGameId: ug.id };
}

const ach = (id: string, over: Partial<ExternalAchievement> = {}): ExternalAchievement => ({
  externalId: id,
  name: `Nom ${id}`,
  description: null,
  iconUrl: null,
  unlocked: false,
  unlockedAt: null,
  rarity: null,
  ...over,
});

const rowsOf = (userGameId: string) =>
  db.select().from(externalAchievements).where(eq(externalAchievements.userGameId, userGameId));

beforeEach(cleanup);

describe("saveAchievements", () => {
  it("un succes debloque ne se reverrouille pas et garde sa date", async () => {
    const { userGameId } = await setup();
    const d = new Date("2026-01-01T00:00:00Z");
    await saveAchievements(userGameId, "10", [ach("A", { unlocked: true, unlockedAt: d })]);

    await saveAchievements(userGameId, "20", [ach("A", { unlocked: false, unlockedAt: null })]);

    const [row] = await rowsOf(userGameId);
    expect(row.unlocked).toBe(true);
    expect(row.unlockedAt?.toISOString()).toBe(d.toISOString());
  });

  it("un succes debloque sans date puis avec date prend la date", async () => {
    const { userGameId } = await setup();
    await saveAchievements(userGameId, "10", [ach("A", { unlocked: true })]);
    const d = new Date("2026-02-02T00:00:00Z");
    await saveAchievements(userGameId, "11", [ach("A", { unlocked: true, unlockedAt: d })]);
    const [row] = await rowsOf(userGameId);
    expect(row.unlockedAt?.toISOString()).toBe(d.toISOString());
  });

  it("un succes verrouille puis obtenu devient debloque, et nom et rarete se mettent a jour", async () => {
    const { userGameId } = await setup();
    await saveAchievements(userGameId, "10", [ach("A", { rarity: 10 })]);
    await saveAchievements(userGameId, "11", [
      ach("A", { name: "Renomme", unlocked: true, rarity: 7.5 }),
    ]);
    const [row] = await rowsOf(userGameId);
    expect(row).toMatchObject({ name: "Renomme", unlocked: true, rarity: "7.50" });
  });

  it("ne supprime aucun succes absent de la nouvelle liste", async () => {
    const { userGameId } = await setup();
    await saveAchievements(userGameId, "10", [ach("A"), ach("B")]);
    await saveAchievements(userGameId, "11", [ach("A")]);
    expect((await rowsOf(userGameId)).map((r) => r.externalId).sort()).toEqual(["A", "B"]);
  });

  it("pose la date de synchro et le marqueur", async () => {
    const { userGameId } = await setup();
    await saveAchievements(userGameId, "42", [ach("A")]);
    const [ug] = await db.select().from(userGames).where(eq(userGames.id, userGameId));
    expect(ug.achievementsSyncMarker).toBe("42");
    expect(ug.achievementsSyncedAt).toBeInstanceOf(Date);
  });

  it("null : jeu sans succes, marque synchronise avec 0 ligne", async () => {
    const { userGameId } = await setup();
    await saveAchievements(userGameId, "42", null);
    expect(await rowsOf(userGameId)).toHaveLength(0);
    const [ug] = await db.select().from(userGames).where(eq(userGames.id, userGameId));
    expect(ug.achievementsSyncedAt).toBeInstanceOf(Date);
  });

  it("une ligne user_games absente ne leve pas d'erreur et n'ecrit rien", async () => {
    await expect(
      saveAchievements("00000000-0000-4000-8000-000000000000", "1", [ach("A")]),
    ).resolves.toBeUndefined();
    expect(await db.select().from(externalAchievements)).toHaveLength(0);
  });
});

describe("selectGamesNeedingAchievements", () => {
  const cand = (userGameId: string, progressMarker: string | null) => ({
    userGameId,
    externalId: "1",
    platformCode: "pc",
    progressMarker,
  });

  it("garde marqueur non nul et different du marqueur stocke, ecarte le reste", async () => {
    const { userId, serviceId, userGameId } = await setup();
    // jamais synchronise : a faire
    expect(await selectGamesNeedingAchievements(userId, serviceId, [cand(userGameId, "10")])).toHaveLength(1);
    // marqueur nul : rien a faire
    expect(await selectGamesNeedingAchievements(userId, serviceId, [cand(userGameId, null)])).toHaveLength(0);

    await saveAchievements(userGameId, "10", null);
    // meme marqueur : deja a jour
    expect(await selectGamesNeedingAchievements(userId, serviceId, [cand(userGameId, "10")])).toHaveLength(0);
    // marqueur change : a refaire
    expect(await selectGamesNeedingAchievements(userId, serviceId, [cand(userGameId, "11")])).toHaveLength(1);
  });

  it("n'accepte pas une ligne d'un autre utilisateur ou d'un autre service", async () => {
    const { userId, serviceId, userGameId } = await setup();
    expect(
      await selectGamesNeedingAchievements("00000000-0000-4000-8000-000000000000", serviceId, [cand(userGameId, "10")]),
    ).toHaveLength(0);
    expect(
      await selectGamesNeedingAchievements(userId, "00000000-0000-4000-8000-000000000000", [cand(userGameId, "10")]),
    ).toHaveLength(0);
  });
});

import { describe, it, expect, beforeEach, vi } from "vitest";
import { db, users, userGames, games, services } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { importLibrary } from "../library-import.service.js";
import { steamAdapter } from "../../steam/steam.adapter.js";
import type { ExternalGame } from "../platform-adapter.js";

const silent = { warn: vi.fn() };
const g = (id: string, minutes: number, marker: string | null = null): ExternalGame => ({
  externalId: id,
  name: `Jeu ${id}`,
  platformCode: "pc",
  playtimeMinutes: minutes,
  progressMarker: marker,
});

async function createUser() {
  const [u] = await db
    .insert(users)
    .values({ email: "sync@test.com", username: "syncer", passwordHash: "x" })
    .returning({ id: users.id });
  return u.id;
}

beforeEach(async () => {
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(users);
});

describe("importLibrary : added et entries", () => {
  it("added ne compte que les creations, pas les mises a jour", async () => {
    const userId = await createUser();
    const first = await importLibrary(userId, steamAdapter, [g("1", 10), g("2", 20)], silent);
    expect(first).toMatchObject({ imported: 2, added: 2 });

    const second = await importLibrary(userId, steamAdapter, [g("1", 15), g("2", 20), g("3", 5)], silent);
    expect(second).toMatchObject({ imported: 3, added: 1 });

    const third = await importLibrary(userId, steamAdapter, [g("1", 99)], silent);
    expect(third).toMatchObject({ imported: 1, added: 0 });
  });

  it("entries relie chaque ligne user_games a son identifiant externe et a son marqueur", async () => {
    const userId = await createUser();
    const res = await importLibrary(userId, steamAdapter, [g("1", 10, "10"), g("2", 0, null)], silent);
    const rows = await db.select().from(userGames).where(eq(userGames.userId, userId));
    const idOf = (ext: string) => res.entries.find((e) => e.externalId === ext)!;
    expect(res.entries).toHaveLength(2);
    expect(idOf("1").progressMarker).toBe("10");
    expect(idOf("2").progressMarker).toBeNull();
    const [row1] = await db
      .select({ title: games.title })
      .from(userGames)
      .innerJoin(games, eq(games.id, userGames.gameId))
      .where(eq(userGames.id, idOf("1").userGameId));
    expect(row1.title).toBe("Jeu 1");
    expect(rows.map((r) => r.id).sort()).toEqual(res.entries.map((e) => e.userGameId).sort());
  });

  it("reprend service_id sur une ligne ajoutee a la main, sans le changer s'il existe deja", async () => {
    const userId = await createUser();
    const first = await importLibrary(userId, steamAdapter, [g("1", 10)], silent);
    const [steam] = await db.select({ id: services.id }).from(services).where(eq(services.code, "steam"));
    const [other] = await db
      .insert(services)
      .values({ name: "Autre", code: "autre-test" })
      .returning({ id: services.id });
    const ugId = first.entries[0].userGameId;

    await db.update(userGames).set({ serviceId: null }).where(eq(userGames.id, ugId));
    await importLibrary(userId, steamAdapter, [g("1", 12)], silent);
    expect((await db.select().from(userGames).where(eq(userGames.id, ugId)))[0].serviceId).toBe(steam.id);

    await db.update(userGames).set({ serviceId: other.id }).where(eq(userGames.id, ugId));
    await importLibrary(userId, steamAdapter, [g("1", 14)], silent);
    expect((await db.select().from(userGames).where(eq(userGames.id, ugId)))[0].serviceId).toBe(other.id);
    await db.update(userGames).set({ serviceId: null }).where(eq(userGames.id, ugId));
    await db.delete(services).where(eq(services.id, other.id));
  });
});

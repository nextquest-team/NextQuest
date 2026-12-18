import { describe, it, expect, beforeEach, vi } from "vitest";
import { db, users, connectedServices, userGames, games } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { importLibrary } from "../library-import.service.js";
import type { ExternalGame, PlatformAdapter } from "../platform-adapter.js";
import { steamAdapter } from "../../steam/steam.adapter.js";

async function cleanup() {
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(connectedServices);
  await db.delete(users);
}

async function createUser() {
  const [u] = await db
    .insert(users)
    .values({ email: "import@test.com", username: "importer", passwordHash: "x" })
    .returning({ id: users.id });
  return u.id;
}

const game = (
  externalId: string,
  name: string,
  playtimeMinutes: number | null,
  platformCode = "pc",
): ExternalGame => ({ externalId, name, platformCode, playtimeMinutes });

const silent = { warn: vi.fn() };

beforeEach(async () => {
  vi.clearAllMocks();
  await cleanup();
});

describe("importLibrary", () => {
  it("un reimport garde le statut et l'exclusion de l'utilisateur mais met a jour le temps de jeu", async () => {
    const userId = await createUser();
    await importLibrary(userId, steamAdapter, [game("570", "Dota 2", 100)], silent);
    const excludedAt = new Date("2026-01-01T00:00:00Z");
    await db
      .update(userGames)
      .set({ status: "completed", excludedAt })
      .where(eq(userGames.userId, userId));

    await importLibrary(userId, steamAdapter, [game("570", "Dota 2", 250)], silent);

    const [row] = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(row.status).toBe("completed");
    expect(row.excludedAt?.toISOString()).toBe(excludedAt.toISOString());
    expect(row.playtimeMinutes).toBe(250);
  });

  it("un temps de jeu null ne detruit pas la valeur deja connue", async () => {
    const userId = await createUser();
    await importLibrary(userId, steamAdapter, [game("570", "Dota 2", 100)], silent);

    await importLibrary(userId, steamAdapter, [game("570", "Dota 2", null)], silent);

    const [row] = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(row.playtimeMinutes).toBe(100);
  });

  it("un doublon dans le lot ne fait pas echouer l'import, le dernier l'emporte", async () => {
    const userId = await createUser();

    const res = await importLibrary(
      userId,
      steamAdapter,
      [game("570", "Dota 2", 10), game("570", "Dota 2", 20)],
      silent,
    );

    expect(res).toMatchObject({ imported: 1, skipped: 0 });
    const rows = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0].playtimeMinutes).toBe(20);
  });

  it("un meme jeu sur deux plateformes donne un seul jeu et deux lignes de collection", async () => {
    const userId = await createUser();

    // Cas PS4 + PS5 des prochaines plateformes, simule ici avec l'adaptateur Steam.
    const res = await importLibrary(
      userId,
      steamAdapter,
      [game("570", "Dota 2", 10, "pc"), game("570", "Dota 2", 20, "steam_deck")],
      silent,
    );

    expect(res).toMatchObject({ imported: 2, skipped: 0 });
    expect(await db.select().from(games).where(eq(games.steamAppid, 570))).toHaveLength(1);
    const rows = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(rows.map((r) => r.playtimeMinutes).sort()).toEqual([10, 20]);
  });

  it("une plateforme inconnue est ignoree et comptee sans annuler les autres jeux", async () => {
    const userId = await createUser();
    const warn = vi.fn();

    const res = await importLibrary(
      userId,
      steamAdapter,
      [game("570", "Dota 2", 10), game("999", "Fantome", 5, "plateforme-inconnue")],
      { warn },
    );

    expect(res).toMatchObject({ imported: 1, skipped: 1 });
    const rows = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(rows).toHaveLength(1);
    expect(warn).toHaveBeenCalledOnce();
    expect(await db.select().from(games).where(eq(games.steamAppid, 999))).toHaveLength(0);
  });

  it("le statut initial vient de l'adaptateur", async () => {
    const userId = await createUser();
    const adapter: PlatformAdapter = {
      ...steamAdapter,
      initialStatus: () => "backlog",
    };

    await importLibrary(userId, adapter, [game("570", "Dota 2", 5000)], silent);

    const [row] = await db.select().from(userGames).where(eq(userGames.userId, userId));
    expect(row.status).toBe("backlog");
  });
});

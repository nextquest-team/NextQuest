import { describe, it, expect, vi, afterEach } from "vitest";

// Redis est la frontiere : cache en memoire.
vi.mock("../../../../lib/redis.js", () => {
  const store = new Map<string, string>();
  return {
    redis: {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
        return "OK";
      },
    },
  };
});

import { steamAdapter } from "../steam.adapter.js";
import { PlatformAccessError } from "../../core/platform-errors.js";

const account = { userId: "u", connectionId: "c", externalUserId: "7656" };
const game = (id: string) => ({
  externalId: id,
  name: "G",
  platformCode: "pc",
  playtimeMinutes: 60,
});
const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function stubSteam(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      for (const [frag, res] of Object.entries(routes)) {
        if (url.includes(frag)) return res;
      }
      throw new Error(`appel inattendu ${url}`);
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("steamAdapter.fetchAchievements", () => {
  it("fusionne schema, succes du joueur et rarete", async () => {
    stubSteam({
      GetSchemaForGame: json(200, {
        game: {
          availableGameStats: {
            achievements: [
              { name: "A", displayName: "Alpha", description: "d", icon: "i" },
              { name: "B", displayName: "Beta", icon: "j" },
              { name: "C", displayName: "Gamma", icon: "k" },
            ],
          },
        },
      }),
      GetPlayerAchievements: json(200, {
        playerstats: {
          success: true,
          achievements: [
            { apiname: "A", achieved: 1, unlocktime: 1700000000 },
            { apiname: "B", achieved: 1, unlocktime: 0 },
            { apiname: "C", achieved: 0, unlocktime: 0 },
          ],
        },
      }),
      GetGlobalAchievementPercentages: json(200, {
        achievementpercentages: { achievements: [{ name: "A", percent: 50 }] },
      }),
    });
    const res = await steamAdapter.fetchAchievements!(account, game("100"));
    expect(res).toEqual([
      { externalId: "A", name: "Alpha", description: "d", iconUrl: "i", unlocked: true, unlockedAt: new Date(1700000000 * 1000), rarity: 50 },
      { externalId: "B", name: "Beta", description: null, iconUrl: "j", unlocked: true, unlockedAt: null, rarity: null },
      { externalId: "C", name: "Gamma", description: null, iconUrl: "k", unlocked: false, unlockedAt: null, rarity: null },
    ]);
  });

  it("un jeu sans succes donne null sans appeler le joueur", async () => {
    stubSteam({ GetSchemaForGame: json(200, { game: {} }) });
    expect(await steamAdapter.fetchAchievements!(account, game("101"))).toBeNull();
  });
});

describe("steamAdapter.fetchLibrary", () => {
  it("failOnEmpty : une bibliotheque vide leve PlatformAccessError, sans l'option elle reste vide", async () => {
    stubSteam({ GetOwnedGames: json(200, { response: {} }) });
    await expect(
      steamAdapter.fetchLibrary(account, { failOnEmpty: true }),
    ).rejects.toBeInstanceOf(PlatformAccessError);
    expect(await steamAdapter.fetchLibrary(account)).toEqual([]);
  });

  it("le marqueur est le temps de jeu en chaine, null si jamais lance", async () => {
    stubSteam({
      GetOwnedGames: json(200, {
        response: { games: [
          { appid: 1, name: "A", playtime_forever: 90 },
          { appid: 2, name: "B", playtime_forever: 0 },
        ] },
      }),
    });
    const lib = await steamAdapter.fetchLibrary(account);
    expect(lib.map((g) => g.progressMarker)).toEqual(["90", null]);
  });
});

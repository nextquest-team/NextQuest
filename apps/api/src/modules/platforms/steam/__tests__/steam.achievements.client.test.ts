import { describe, it, expect, vi } from "vitest";
import {
  getSchemaForGame,
  getPlayerAchievements,
  getGlobalAchievementPercentages,
  type SteamCache,
} from "../steam.client.js";
import {
  PlatformAccessError,
  RetryablePlatformError,
} from "../../core/platform-errors.js";

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number, body: unknown = {}) => ({
  ok: false,
  status,
  json: async () => body,
});

function memoryCache(): SteamCache & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k) => store.get(k) ?? null,
    set: async (k, v) => {
      store.set(k, v);
      return "OK";
    },
  };
}
const brokenCache: SteamCache = {
  get: async () => {
    throw new Error("redis down");
  },
  set: async () => {
    throw new Error("redis down");
  },
};

const schemaBody = {
  game: {
    gameName: "X",
    availableGameStats: {
      achievements: [
        { name: "ACH_1", displayName: "Premier", description: "Un", icon: "http://i/1.jpg" },
        { name: "ACH_2", displayName: "Second", icon: "http://i/2.jpg" },
      ],
    },
  },
};

describe("getSchemaForGame", () => {
  it("demande le francais et mappe nom, description et icone", async () => {
    const f = vi.fn().mockResolvedValue(ok(schemaBody));
    const res = await getSchemaForGame(10, "KEY", f, memoryCache());
    expect(String(f.mock.calls[0][0])).toContain("l=french");
    expect(String(f.mock.calls[0][0])).toContain("appid=10");
    expect(res).toEqual([
      { name: "ACH_1", displayName: "Premier", description: "Un", icon: "http://i/1.jpg" },
      { name: "ACH_2", displayName: "Second", description: null, icon: "http://i/2.jpg" },
    ]);
  });

  it.each([
    ["game vide", { game: {} }],
    ["reponse vide", {}],
    ["achievements vide", { game: { availableGameStats: { achievements: [] } } }],
  ])("un jeu sans succes (%s) donne null", async (_n, body) => {
    const f = vi.fn().mockResolvedValue(ok(body));
    expect(await getSchemaForGame(10, "KEY", f, memoryCache())).toBeNull();
  });

  it("le second appel vient du cache (un seul appel Steam), y compris pour null", async () => {
    const cache = memoryCache();
    const f = vi.fn().mockResolvedValue(ok(schemaBody));
    await getSchemaForGame(10, "KEY", f, cache);
    await getSchemaForGame(10, "KEY", f, cache);
    expect(f).toHaveBeenCalledTimes(1);
    expect(cache.store.has("steam:schema:10:fr")).toBe(true);

    const f2 = vi.fn().mockResolvedValue(ok({ game: {} }));
    await getSchemaForGame(11, "KEY", f2, cache);
    expect(await getSchemaForGame(11, "KEY", f2, cache)).toBeNull();
    expect(f2).toHaveBeenCalledTimes(1);
  });

  it("une panne Redis n'empeche pas la synchro", async () => {
    const f = vi.fn().mockResolvedValue(ok(schemaBody));
    const res = await getSchemaForGame(10, "KEY", f, brokenCache);
    expect(res).toHaveLength(2);
  });

  it("une erreur Steam n'est pas mise en cache", async () => {
    const cache = memoryCache();
    const f = vi.fn().mockResolvedValue(fail(500));
    await expect(getSchemaForGame(10, "KEY", f, cache)).rejects.toBeInstanceOf(
      RetryablePlatformError,
    );
    expect(cache.store.size).toBe(0);
  });
});

describe("getPlayerAchievements", () => {
  it("achieved=1 avec unlocktime=0 : obtenu, date inconnue", async () => {
    const f = vi.fn().mockResolvedValue(
      ok({
        playerstats: {
          success: true,
          achievements: [
            { apiname: "A", achieved: 1, unlocktime: 0 },
            { apiname: "B", achieved: 1, unlocktime: 1700000000 },
            { apiname: "C", achieved: 0, unlocktime: 0 },
          ],
        },
      }),
    );
    expect(await getPlayerAchievements("7656", 10, "KEY", f)).toEqual([
      { apiname: "A", achieved: true, unlockTime: 0 },
      { apiname: "B", achieved: true, unlockTime: 1700000000 },
      { apiname: "C", achieved: false, unlockTime: 0 },
    ]);
  });

  it("400 'Requested app has no stats' donne null", async () => {
    const f = vi
      .fn()
      .mockResolvedValue(fail(400, { playerstats: { error: "Requested app has no stats", success: false } }));
    expect(await getPlayerAchievements("7656", 10, "KEY", f)).toBeNull();
  });

  it.each([401, 403])("%i leve PlatformAccessError", async (status) => {
    const f = vi.fn().mockResolvedValue(fail(status));
    await expect(getPlayerAchievements("7656", 10, "KEY", f)).rejects.toBeInstanceOf(
      PlatformAccessError,
    );
  });

  it("200 avec success:false (profil prive) leve PlatformAccessError", async () => {
    const f = vi
      .fn()
      .mockResolvedValue(ok({ playerstats: { error: "Profile is not public", success: false } }));
    await expect(getPlayerAchievements("7656", 10, "KEY", f)).rejects.toBeInstanceOf(
      PlatformAccessError,
    );
  });

  it.each([429, 500, 503])("%i leve une erreur rejouable", async (status) => {
    const f = vi.fn().mockResolvedValue(fail(status));
    await expect(getPlayerAchievements("7656", 10, "KEY", f)).rejects.toBeInstanceOf(
      RetryablePlatformError,
    );
  });

  it("un echec reseau est rejouable", async () => {
    const f = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(getPlayerAchievements("7656", 10, "KEY", f)).rejects.toBeInstanceOf(
      RetryablePlatformError,
    );
  });
});

describe("getGlobalAchievementPercentages", () => {
  it("mappe nom -> pourcentage (nombre ou chaine) et met en cache", async () => {
    const cache = memoryCache();
    const f = vi.fn().mockResolvedValue(
      ok({ achievementpercentages: { achievements: [{ name: "A", percent: 12.5 }, { name: "B", percent: "3.25" }] } }),
    );
    expect(await getGlobalAchievementPercentages(10, f, cache)).toEqual({ A: 12.5, B: 3.25 });
    await getGlobalAchievementPercentages(10, f, cache);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("un refus (403) donne une table vide, une panne 503 est rejouable", async () => {
    expect(
      await getGlobalAchievementPercentages(10, vi.fn().mockResolvedValue(fail(403)), memoryCache()),
    ).toEqual({});
    await expect(
      getGlobalAchievementPercentages(10, vi.fn().mockResolvedValue(fail(503)), memoryCache()),
    ).rejects.toBeInstanceOf(RetryablePlatformError);
  });
});

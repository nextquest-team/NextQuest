import { describe, it, expect, beforeEach, vi } from "vitest";

// Frontiere : la file de jobs (Redis). BDD et routes restent reelles.
vi.mock("../../../../lib/jobs/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/jobs/queues.js")>()),
  enqueuePlatformSync: vi.fn().mockResolvedValue(undefined),
}));

import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import {
  db, users, connectedServices, userGames, games, platforms, services, externalAchievements,
} from "@nextquest/db";
import { eq } from "drizzle-orm";
import { registerRateLimit } from "../../../../plugins/rate-limit.js";
import { enqueuePlatformSync } from "../../../../lib/jobs/queues.js";
import { registerJwt } from "../../../../plugins/jwt.js";
import { platformServicesRoutes } from "../platforms.routes.js";
import { linkSteamAccount } from "../../steam/steam.service.js";

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerJwt(app);
  await registerRateLimit(app);
  await app.register(platformServicesRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

async function createUser(email: string, username: string) {
  const [u] = await db
    .insert(users)
    .values({ email, username, passwordHash: "x" })
    .returning({ id: users.id });
  return u.id;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(connectedServices);
  await db.delete(users);
});

type Item = { code: string; linked: boolean; externalUsername: string | null };

describe("GET /api/platforms/services", () => {
  it("renvoie 401 sans jeton", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/platforms/services" });
    expect(res.statusCode).toBe(401);
  });

  it("Steam apparait non lie quand l'utilisateur n'a rien lie", async () => {
    const app = await buildApp();
    const userId = await createUser("p1@test.com", "p1");
    const token = app.jwt.sign({ sub: userId });

    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/services",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    const steam = (res.json().items as Item[]).find((i) => i.code === "steam");
    expect(steam).toMatchObject({
      name: "Steam",
      linked: false,
      externalUsername: null,
      lastSyncedAt: null,
    });
  });

  it("Steam apparait lie avec le pseudo, et seulement pour l'utilisateur concerne", async () => {
    const app = await buildApp();
    const userId = await createUser("p2@test.com", "p2");
    const otherId = await createUser("p3@test.com", "p3");
    await linkSteamAccount(otherId, "76561198000000009", "Autre");
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    const token = app.jwt.sign({ sub: userId });

    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/services",
      headers: { authorization: `Bearer ${token}` },
    });

    const items = res.json().items as Item[];
    expect(items.filter((i) => i.code === "steam")).toEqual([
      expect.objectContaining({ linked: true, externalUsername: "Gaben" }),
    ]);
  });
});

describe("GET /api/platforms/services : etat de synchro", () => {
  it("renvoie statut, message et date d'essai de la connexion de l'utilisateur", async () => {
    const app = await buildApp();
    const userId = await createUser("s1@test.com", "s1");
    await linkSteamAccount(userId, "76561198000000011", "S1");
    const attempt = new Date("2026-12-18T04:00:00Z");
    await db
      .update(connectedServices)
      .set({ lastSyncStatus: "error", lastSyncError: "Profil prive", lastSyncAttemptAt: attempt })
      .where(eq(connectedServices.userId, userId));

    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/services",
      headers: { authorization: `Bearer ${app.jwt.sign({ sub: userId })}` },
    });

    const steam = (res.json().items as Record<string, unknown>[]).find((i) => i.code === "steam");
    expect(steam).toMatchObject({
      lastSyncStatus: "error",
      lastSyncError: "Profil prive",
      lastSyncAttemptAt: "2026-12-18T04:00:00.000Z",
    });
  });
});

describe("POST /api/platforms/:code/sync", () => {
  const post = (app: Awaited<ReturnType<typeof buildApp>>, code: string, token?: string) =>
    app.inject({
      method: "POST",
      url: `/api/platforms/${code}/sync`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("renvoie 401 sans jeton", async () => {
    const app = await buildApp();
    expect((await post(app, "steam")).statusCode).toBe(401);
  });

  it("renvoie 404 pour un code de plateforme inconnu", async () => {
    const app = await buildApp();
    const userId = await createUser("y1@test.com", "y1");
    const res = await post(app, "inconnue", app.jwt.sign({ sub: userId }));
    expect(res.statusCode).toBe(404);
    expect(enqueuePlatformSync).not.toHaveBeenCalled();
  });

  it("renvoie 409 si l'utilisateur n'a pas lie ce service, meme si un autre l'a lie", async () => {
    const app = await buildApp();
    const userId = await createUser("y2@test.com", "y2");
    const otherId = await createUser("y3@test.com", "y3");
    await linkSteamAccount(otherId, "76561198000000012", "Autre");
    const res = await post(app, "steam", app.jwt.sign({ sub: userId }));
    expect(res.statusCode).toBe(409);
    expect(enqueuePlatformSync).not.toHaveBeenCalled();
  });

  it("met la synchro de SA connexion en file et renvoie 202", async () => {
    const app = await buildApp();
    const userId = await createUser("y4@test.com", "y4");
    await linkSteamAccount(userId, "76561198000000013", "Moi");
    const [conn] = await db.select().from(connectedServices).where(eq(connectedServices.userId, userId));

    const res = await post(app, "steam", app.jwt.sign({ sub: userId }));

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ queued: true });
    expect(enqueuePlatformSync).toHaveBeenCalledWith([conn.id]);
  });

  it("renvoie 503 si la file de jobs est indisponible", async () => {
    const app = await buildApp();
    const userId = await createUser("y5@test.com", "y5");
    await linkSteamAccount(userId, "76561198000000014", "Moi");
    vi.mocked(enqueuePlatformSync).mockRejectedValueOnce(new Error("Redis ne repond pas"));
    const res = await post(app, "steam", app.jwt.sign({ sub: userId }));
    expect(res.statusCode).toBe(503);
  });

  it("limite a 5 demandes par minute", async () => {
    const app = await buildApp();
    const userId = await createUser("y6@test.com", "y6");
    await linkSteamAccount(userId, "76561198000000015", "Moi");
    const token = app.jwt.sign({ sub: userId });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await post(app, "steam", token)).statusCode);
    expect(codes).toEqual([202, 202, 202, 202, 202, 429]);
  });
});

describe("GET /api/collection/:userGameId/achievements", () => {
  async function ownedGame(userId: string, slug: string, syncedAt: Date | null) {
    const [g] = await db.insert(games).values({ title: slug, slug }).returning({ id: games.id });
    const [p] = await db.select({ id: platforms.id }).from(platforms).limit(1);
    const [s] = await db.select({ id: services.id }).from(services).limit(1);
    const [ug] = await db
      .insert(userGames)
      .values({ userId, gameId: g.id, platformId: p.id, serviceId: s.id, achievementsSyncedAt: syncedAt })
      .returning({ id: userGames.id });
    return ug.id;
  }
  const get = (app: Awaited<ReturnType<typeof buildApp>>, id: string, token?: string) =>
    app.inject({
      method: "GET",
      url: `/api/collection/${id}/achievements`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("renvoie 401 sans jeton", async () => {
    const app = await buildApp();
    expect((await get(app, "7d6f1c1e-0000-4000-8000-000000000000")).statusCode).toBe(401);
  });

  it("renvoie 400 pour un identifiant qui n'est pas un UUID", async () => {
    const app = await buildApp();
    const userId = await createUser("a0@test.com", "a0");
    const res = await get(app, "pas-un-uuid", app.jwt.sign({ sub: userId }));
    expect(res.statusCode).toBe(400);
  });

  it("renvoie le meme 404 pour une ligne absente et pour la ligne d'un autre utilisateur", async () => {
    const app = await buildApp();
    const userId = await createUser("a1@test.com", "a1");
    const otherId = await createUser("a2@test.com", "a2");
    const othersGame = await ownedGame(otherId, "g-autre", new Date());
    const token = app.jwt.sign({ sub: userId });

    const foreign = await get(app, othersGame, token);
    const missing = await get(app, "7d6f1c1e-0000-4000-8000-000000000000", token);

    expect(foreign.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(foreign.json()).toEqual(missing.json());
  });

  it("trie les debloques d'abord par date decroissante, puis les verrouilles, et compte", async () => {
    const app = await buildApp();
    const userId = await createUser("a3@test.com", "a3");
    const ugId = await ownedGame(userId, "g-tri", new Date("2026-12-18T10:00:00Z"));
    const row = (externalId: string, unlocked: boolean, unlockedAt: Date | null, rarity: string | null = null) => ({
      userGameId: ugId, externalId, name: externalId, unlocked, unlockedAt, rarity,
    });
    await db.insert(externalAchievements).values([
      row("verrouille-a", false, null),
      row("ancien", true, new Date("2025-01-01T00:00:00Z")),
      row("z-sans-date", true, null),
      row("recent", true, new Date("2026-06-01T00:00:00Z"), "3.50"),
      row("verrouille-b", false, null),
    ]);

    const res = await get(app, ugId, app.jwt.sign({ sub: userId }));

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.syncedAt).toBe("2026-12-18T10:00:00.000Z");
    expect(body.unlocked).toBe(3);
    expect(body.total).toBe(5);
    expect(body.achievements.map((a: { externalId: string }) => a.externalId)).toEqual([
      "recent", "ancien", "z-sans-date", "verrouille-a", "verrouille-b",
    ]);
    expect(body.achievements[0].rarity).toBe(3.5);
  });

  it("distingue non synchronise (syncedAt nul) de sans succes (syncedAt present, total 0)", async () => {
    const app = await buildApp();
    const userId = await createUser("a4@test.com", "a4");
    const never = await ownedGame(userId, "g-jamais", null);
    const none = await ownedGame(userId, "g-aucun", new Date("2026-12-18T10:00:00Z"));
    const token = app.jwt.sign({ sub: userId });

    expect((await get(app, never, token)).json()).toMatchObject({ syncedAt: null, total: 0, unlocked: 0 });
    expect((await get(app, none, token)).json()).toMatchObject({
      syncedAt: "2026-12-18T10:00:00.000Z", total: 0, achievements: [],
    });
  });
});

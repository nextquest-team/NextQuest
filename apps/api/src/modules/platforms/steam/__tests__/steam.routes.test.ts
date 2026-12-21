import { describe, it, expect, beforeEach, vi } from "vitest";

// On mocke le reseau Steam et IGDB ; la BDD et les services restent reels (integration).
vi.mock("../steam.openid.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../steam.openid.js")>();
  return { ...actual, verifySteamAssertion: vi.fn() };
});
vi.mock("../steam.client.js", () => ({
  getOwnedGames: vi.fn(),
  getPlayerSummary: vi.fn(),
}));
// Frontiere : la file de jobs (Redis/BullMQ). Le suivi de progression reste reel.
vi.mock("../../../../lib/jobs/igdb-enrich.queue.js", () => ({
  enqueueIgdbEnrich: vi.fn().mockResolvedValue(undefined),
}));

// Frontiere : la file des succes (Redis), pour ne rien poser dans le Redis partage.
vi.mock("../../../../lib/jobs/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/jobs/queues.js")>()),
  enqueueAchievementsSync: vi.fn().mockResolvedValue(undefined),
}));

import Fastify from "fastify";
import { ZodError } from "zod";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { db, users, connectedServices, userGames, games } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { registerJwt } from "../../../../plugins/jwt.js";
import { registerRateLimit } from "../../../../plugins/rate-limit.js";
import { steamRoutes } from "../steam.routes.js";
import { verifySteamAssertion } from "../steam.openid.js";
import { getOwnedGames, getPlayerSummary } from "../steam.client.js";
import { linkSteamAccount } from "../steam.service.js";
import { enqueueAchievementsSync } from "../../../../lib/jobs/queues.js";
import { enqueueIgdbEnrich } from "../../../../lib/jobs/igdb-enrich.queue.js";
import { markEnrichStart, readEnrichProgress } from "../../../games/igdb/enrich-progress.js";

const mockedVerify = vi.mocked(verifySteamAssertion);
const mockedGetOwnedGames = vi.mocked(getOwnedGames);
const mockedGetPlayerSummary = vi.mocked(getPlayerSummary);
const mockedEnqueue = vi.mocked(enqueueIgdbEnrich);

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(
    (error: Error & { statusCode?: number }, _request, reply) => {
      if (error instanceof ZodError) {
        return reply.code(400).send({ error: "Validation Error" });
      }
      return reply
        .code(error.statusCode ?? 500)
        .send({ error: error.message || "Internal Server Error" });
    },
  );
  await registerJwt(app);
  await registerRateLimit(app);
  await app.register(steamRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

async function cleanup() {
  await db.delete(userGames);
  await db.delete(games);
  await db.delete(connectedServices);
  await db.delete(users);
}

async function createUserAndToken(app: Awaited<ReturnType<typeof buildApp>>) {
  const [u] = await db
    .insert(users)
    .values({
      email: "steam-route@test.com",
      username: "steamroute",
      passwordHash: "x",
    })
    .returning({ id: users.id });
  const token = app.jwt.sign({ sub: u.id });
  return { userId: u.id, token };
}

beforeEach(async () => {
  vi.clearAllMocks();
  await cleanup();
});

describe("GET /api/platforms/steam/link", () => {
  it("renvoie 401 sans JWT", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam/link",
    });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie l'URL OpenID Steam avec un state quand authentifie", async () => {
    const app = await buildApp();
    const { token } = await createUserAndToken(app);

    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam/link",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    const { url } = JSON.parse(res.body);
    expect(url).toContain("https://steamcommunity.com/openid/login");
    const parsed = new URL(url);
    expect(parsed.searchParams.get("openid.return_to")).toContain("state=");
  });
});

describe("GET /api/platforms/steam/callback", () => {
  it("renvoie 401 si le state est invalide", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam/callback?state=garbage&openid.claimed_id=https://steamcommunity.com/openid/id/76561198000000000",
    });
    expect(res.statusCode).toBe(401);
  });

  it("lie le compte et redirige quand l'assertion est valide", async () => {
    const app = await buildApp();
    const { userId } = await createUserAndToken(app);
    const state = app.jwt.sign(
      { sub: userId, scope: "steam_link" },
      { expiresIn: "10m" },
    );
    mockedVerify.mockResolvedValue("76561198000000000");
    mockedGetPlayerSummary.mockResolvedValue({
      personaName: "Gaben",
      avatarUrl: null,
    });

    const res = await app.inject({
      method: "GET",
      url: `/api/platforms/steam/callback?state=${state}&openid.claimed_id=https://steamcommunity.com/openid/id/76561198000000000`,
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("steam=linked");

    const conn = await db
      .select()
      .from(connectedServices)
      .where(eq(connectedServices.userId, userId));
    expect(conn).toHaveLength(1);
    expect(conn[0].externalUserId).toBe("76561198000000000");
    expect(conn[0].externalUsername).toBe("Gaben");
  });

  // Casse attrapee : sans traduction du conflit d'unicite (service, compte externe),
  // un SteamID deja lie a un autre joueur finit en 500, ou ecrase la liaison existante.
  it("refuse un compte Steam deja lie a un autre joueur, sans toucher a sa liaison", async () => {
    const app = await buildApp();
    const { userId: ownerId } = await createUserAndToken(app);
    await linkSteamAccount(ownerId, "76561198000000000", "Gaben");
    const [other] = await db
      .insert(users)
      .values({ email: "steam-other@test.com", username: "steamother", passwordHash: "x" })
      .returning({ id: users.id });
    const state = app.jwt.sign(
      { sub: other.id, scope: "steam_link" },
      { expiresIn: "10m" },
    );
    mockedVerify.mockResolvedValue("76561198000000000");
    mockedGetPlayerSummary.mockResolvedValue({ personaName: "Gaben", avatarUrl: null });

    const res = await app.inject({
      method: "GET",
      url: `/api/platforms/steam/callback?state=${state}&openid.claimed_id=https://steamcommunity.com/openid/id/76561198000000000`,
    });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(/\/game-list\?steam=already_linked$/);
    const rows = await db
      .select({ userId: connectedServices.userId })
      .from(connectedServices)
      .where(eq(connectedServices.externalUserId, "76561198000000000"));
    expect(rows).toEqual([{ userId: ownerId }]);
  });

  it("renvoie 401 si Steam invalide l'assertion", async () => {
    const app = await buildApp();
    const { userId } = await createUserAndToken(app);
    const state = app.jwt.sign(
      { sub: userId, scope: "steam_link" },
      { expiresIn: "10m" },
    );
    mockedVerify.mockResolvedValue(null);

    const res = await app.inject({
      method: "GET",
      url: `/api/platforms/steam/callback?state=${state}`,
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("GET /api/platforms/steam (statut)", () => {
  it("reflete l'etat de connexion", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);

    let res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(JSON.parse(res.body).connected).toBe(false);

    await linkSteamAccount(userId, "76561198000000000", "Gaben");

    res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam",
      headers: { authorization: `Bearer ${token}` },
    });
    const body = JSON.parse(res.body);
    expect(body.connected).toBe(true);
    expect(body.steamId).toBe("76561198000000000");
  });
});

describe("DELETE /api/platforms/steam", () => {
  it("delie le compte Steam", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");

    const res = await app.inject({
      method: "DELETE",
      url: "/api/platforms/steam",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).unlinked).toBe(true);
  });
});

describe("POST /api/platforms/steam/import", () => {
  // Garde-fou : la limite (10/min) doit etre active. La forme
  // preHandler: app.rateLimit(...) laissait passer toutes les requetes.
  it("renvoie 429 au-dela de 10 imports par minute", async () => {
    const app = await buildApp();
    const { token } = await createUserAndToken(app);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/platforms/steam/import",
        headers: { authorization: `Bearer ${token}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 409)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it("renvoie 409 si aucun compte Steam n'est lie", async () => {
    const app = await buildApp();
    const { token } = await createUserAndToken(app);

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(409);
  });

  it("importe la bibliotheque quand un compte est lie", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([
      { appid: 570, name: "Dota 2", playtimeMinutes: 1200 },
    ]);

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).imported).toBe(1);
  });

  it("avertit quand le profil est prive (aucun jeu recupere)", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([]);

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    const body = JSON.parse(res.body);
    expect(body.imported).toBe(0);
    expect(body.warning).toBeTruthy();
  });

  it("renvoie 502 si l'API Steam echoue", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockRejectedValue(new Error("HTTP 500"));

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(502);
  });

  it("ecrit la date et le statut de synchro, et met en file les succes des jeux deja lances", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([
      { appid: 570, name: "Dota 2", playtimeMinutes: 1200 },
      { appid: 571, name: "Jamais lance", playtimeMinutes: 0 },
    ]);

    await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    const [c] = await db.select().from(connectedServices).where(eq(connectedServices.userId, userId));
    expect(c.lastSyncStatus).toBe("ok");
    expect(c.lastSyncedAt).not.toBeNull();
    const jobs = vi.mocked(enqueueAchievementsSync).mock.calls[0][0];
    expect(jobs.map((j) => j.externalId)).toEqual(["570"]);
  });

  it("une panne Steam ecrit le statut error avec un message sans detail technique", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockRejectedValue(new Error("HTTP 500 key=SECRET"));

    await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    const [c] = await db.select().from(connectedServices).where(eq(connectedServices.userId, userId));
    expect(c.lastSyncStatus).toBe("error");
    expect(c.lastSyncError).not.toContain("SECRET");
    expect(c.lastSyncedAt).toBeNull();
  });

  it("un profil prive garde le contrat {imported:0, warning} et ecrit le statut error", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([]);

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      imported: 0,
      warning:
        "Aucun jeu recupere. Verifie que les details de jeu de ton profil Steam sont en public.",
    });
    const [c] = await db.select().from(connectedServices).where(eq(connectedServices.userId, userId));
    expect(c.lastSyncStatus).toBe("error");
  });

  it("met l'enrichissement IGDB en file (avec les recos) apres import", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([
      { appid: 570, name: "Dota 2", playtimeMinutes: 1200 },
    ]);

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(mockedEnqueue).toHaveBeenCalledWith(userId, { thenRecommend: true });
  });

  it("ecrase un ancien etat done par running avant d'enfiler (la modale ne se ferme pas)", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([
      { appid: 570, name: "Dota 2", playtimeMinutes: 1200 },
    ]);
    const oldRun = await markEnrichStart(userId, ["g1"]);
    const { markEnrichDone } = await import("../../../games/igdb/enrich-progress.js");
    await markEnrichDone(userId, oldRun);

    await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    const progress = await readEnrichProgress(userId);
    expect(progress?.status).toBe("running");
    expect(progress?.runId).not.toBe(oldRun);
  });

  it("repond 200 et importe meme si l'enfilement echoue", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await linkSteamAccount(userId, "76561198000000000", "Gaben");
    mockedGetOwnedGames.mockResolvedValue([
      { appid: 570, name: "Dota 2", playtimeMinutes: 1200 },
    ]);
    mockedEnqueue.mockRejectedValueOnce(new Error("Redis down"));

    const res = await app.inject({
      method: "POST",
      url: "/api/platforms/steam/import",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ imported: 1 });
    // Aucun job ne cloturera l'etat pose avant l'enfilement : la route doit le
    // clore elle-meme, sinon la modale du front tourne jusqu'a l'expiration.
    expect((await readEnrichProgress(userId))?.status).toBe("done");
  });
});

describe("GET /api/platforms/steam/import/status", () => {
  it("renvoie 401 sans JWT", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam/import/status",
    });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie idle quand aucun enrichissement n'est en cours", async () => {
    const app = await buildApp();
    const { token } = await createUserAndToken(app);

    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam/import/status",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      status: "idle",
      total: 0,
      done: 0,
      games: [],
    });
  });

  it("renvoie la progression en cours", async () => {
    const app = await buildApp();
    const { userId, token } = await createUserAndToken(app);
    await markEnrichStart(userId, ["ug-1", "ug-2", "ug-3", "ug-4", "ug-5"]);

    const res = await app.inject({
      method: "GET",
      url: "/api/platforms/steam/import/status",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe("running");
    expect(body.total).toBe(5);
    expect(body.done).toBe(0);
    expect(body.games).toEqual([]);
  });
});

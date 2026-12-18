import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { registerJwt } from "../../../../plugins/jwt.js";
import { registerRateLimit } from "../../../../plugins/rate-limit.js";
import { registerErrorHandler } from "../../../../lib/error-handler.js";
import { registerSwagger } from "../../../../plugins/swagger.js";
import { igdbRoutes } from "../igdb.routes.js";
import { enqueueIgdbEnrich } from "../../../../lib/jobs/igdb-enrich.queue.js";
import * as discovery from "../igdb.discovery.service.js";

// Frontiere : la file de jobs (Redis/BullMQ).
vi.mock("../../../../lib/jobs/igdb-enrich.queue.js", () => ({
  enqueueIgdbEnrich: vi.fn().mockResolvedValue(undefined),
}));

const upcomingSample = [
  {
    igdbId: 1,
    title: "Coming Soon",
    releaseDate: "2027-01-01",
    releaseDatePrecision: "day",
    coverUrl: "https://img/cover.jpg",
    hypes: 100,
    genres: [{ igdbId: 12, name: "RPG", slug: "rpg" }],
    platforms: [{ igdbId: 6, name: "PC", abbreviation: "PC" }],
    companies: [{ igdbId: 70, name: "Studio", developer: true, publisher: false }],
  },
];
// Forme complete d'un GameDetailDTO (gameDetailDTOSchema) : nullables a null,
// tableaux vides. La reponse etant desormais serialisee/validee par le schema
// Zod, le mock du service doit refleter la vraie forme, pas un stub partiel.
const detailSample = {
  igdbId: 1020,
  title: "GTA V",
  summary: null,
  storyline: null,
  releaseDate: null,
  releaseDatePrecision: null,
  releaseStatus: "released",
  coverUrl: null,
  artworkUrl: null,
  screenshots: [],
  videos: [],
  rating: null,
  ratingCount: null,
  hypes: null,
  developer: null,
  publisher: null,
  genres: [],
  themes: [],
  gameModes: [],
  playerPerspectives: [],
  platforms: [],
  websites: [],
  similarGames: [],
};

const getUpcomingSpy = vi.spyOn(discovery, "getUpcomingGames");
const getDetailSpy = vi.spyOn(discovery, "getGameDetail");

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await registerRateLimit(app);
  await app.register(igdbRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  getUpcomingSpy.mockResolvedValue(upcomingSample as never);
  getDetailSpy.mockResolvedValue(detailSample as never);
});

describe("POST /api/users/me/library/enrich", () => {
  it("401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/users/me/library/enrich" });
    expect(res.statusCode).toBe(401);
  });

  it("met en file l'enrichissement scopé au user et répond 202", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "user-123", role: "user" });
    const res = await app.inject({
      method: "POST",
      url: "/api/users/me/library/enrich",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ queued: true });
    expect(enqueueIgdbEnrich).toHaveBeenCalledWith("user-123", { thenRecommend: false });
  });

  it("503 si la file de jobs est indisponible", async () => {
    vi.mocked(enqueueIgdbEnrich).mockRejectedValueOnce(new Error("Redis down"));
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "user-123", role: "user" });
    const res = await app.inject({
      method: "POST",
      url: "/api/users/me/library/enrich",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(503);
  });
});

describe("POST /api/admin/games/enrich", () => {
  it("403 pour un user non admin", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/games/enrich",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(403);
    expect(enqueueIgdbEnrich).not.toHaveBeenCalled();
  });

  it("met en file l'enrichissement du catalogue entier pour un admin", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "admin-1", role: "admin" });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/games/enrich",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(202);
    expect(enqueueIgdbEnrich).toHaveBeenCalledWith(null, { thenRecommend: false });
  });

  // Garde-fou : la limite doit etre declaree par config.rateLimit. La forme
  // preHandler: app.rateLimit(...) laissait passer toutes les requetes.
  it("429 au-dela de 2 appels par minute", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "admin-1", role: "admin" });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/admin/games/enrich",
        headers: { authorization: `Bearer ${token}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([202, 202, 429]);
  });
});

describe("GET /api/games/upcoming", () => {
  it("401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/games/upcoming" });
    expect(res.statusCode).toBe(401);
    expect(getUpcomingSpy).not.toHaveBeenCalled();
  });

  it("200 : renvoie items + pagination, defauts limit/offset/sort", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: upcomingSample, limit: 20, offset: 0 });
    expect(getUpcomingSpy).toHaveBeenCalledWith({ limit: 20, offset: 0, sort: "hype" });
  });

  it("passe sort/limit/offset au service", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming?sort=date&limit=5&offset=10",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(getUpcomingSpy).toHaveBeenCalledWith({ limit: 5, offset: 10, sort: "date" });
  });

  // Casses attrapees : parametre repete refuse ou reduit a sa derniere valeur,
  // filtre non transmis au service.
  it("transmet les filtres repetes et la periode au service", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming?genre=12&genre=31&platform=6&company=70&from=2027-01-01&to=2027-01-31",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(getUpcomingSpy).toHaveBeenCalledWith({
      limit: 20,
      offset: 0,
      sort: "hype",
      genre: [12, 31],
      platform: [6],
      company: [70],
      from: "2027-01-01",
      to: "2027-01-31",
    });
  });

  // Casse attrapee : ids en double non dedupliques, donc une cle de cache
  // differente (et un appel IGDB) pour une requete identique.
  it("deduplique les ids repetes d'un filtre", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming?genre=12&genre=31&genre=12",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(getUpcomingSpy).toHaveBeenCalledWith({ limit: 20, offset: 0, sort: "hype", genre: [12, 31] });
  });

  // Casse attrapee : borne trop basse qui refuserait une selection legitime.
  it("accepte 20 ids sur un filtre", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const query = Array.from({ length: 20 }, (_, i) => `platform=${i + 1}`).join("&");
    const res = await app.inject({
      method: "GET",
      url: `/api/games/upcoming?${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
  });

  it.each([
    ["fin avant le debut", "from=2027-02-01&to=2027-01-01"],
    ["date mal formee", "from=01-02-2027"],
    ["genre non numerique", "genre=rpg"],
    // Sans borne, chaque combinaison d'ids ouvre une cle de cache et un appel IGDB.
    ["plus de 20 ids sur un filtre", Array.from({ length: 21 }, (_, i) => `company=${i + 1}`).join("&")],
  ])("400 si %s", async (_cas, query) => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: `/api/games/upcoming?${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(getUpcomingSpy).not.toHaveBeenCalled();
  });

  it("400 si sort invalide", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming?sort=banana",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(getUpcomingSpy).not.toHaveBeenCalled();
  });

  it("400 si limit hors bornes", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming?limit=100",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
  });

  it("502 si IGDB est indisponible", async () => {
    getUpcomingSpy.mockRejectedValueOnce(new Error("IGDB games a repondu HTTP 503"));
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/upcoming",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(502);
  });
});

describe("GET /api/games/igdb/:igdbId", () => {
  it("401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/games/igdb/1020" });
    expect(res.statusCode).toBe(401);
    expect(getDetailSpy).not.toHaveBeenCalled();
  });

  it("200 : renvoie le detail et appelle le service avec l'igdbId", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/igdb/1020",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(detailSample);
    expect(getDetailSpy).toHaveBeenCalledWith(1020);
  });

  it("404 si le jeu est introuvable sur IGDB", async () => {
    getDetailSpy.mockResolvedValueOnce(null);
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/igdb/999999",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it("400 si igdbId n'est pas un entier positif", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/igdb/abc",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(getDetailSpy).not.toHaveBeenCalled();
  });

  it("502 si IGDB est indisponible", async () => {
    getDetailSpy.mockRejectedValueOnce(new Error("IGDB games a repondu HTTP 500"));
    const app = await buildApp();
    const token = app.jwt.sign({ sub: "u", role: "user" });
    const res = await app.inject({
      method: "GET",
      url: "/api/games/igdb/1020",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(502);
  });
});

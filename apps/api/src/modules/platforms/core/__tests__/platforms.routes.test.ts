import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { db, users, connectedServices, userGames, games } from "@nextquest/db";
import { registerJwt } from "../../../../plugins/jwt.js";
import { platformServicesRoutes } from "../platforms.routes.js";
import { linkSteamAccount } from "../../steam/steam.service.js";
import { signAccessToken } from "../../../../lib/access-token.js";

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerJwt(app);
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
    const token = signAccessToken(app, { id: userId, role: "user" });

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
    const token = signAccessToken(app, { id: userId, role: "user" });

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

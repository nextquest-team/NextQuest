import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { eq } from "drizzle-orm";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { db, users, sessions, authProviders } from "@nextquest/db";
import { registerJwt } from "../../../plugins/jwt.js";
import { registerErrorHandler } from "../../../lib/error-handler.js";
import { registerSwagger } from "../../../plugins/swagger.js";
import { usersRoutes } from "../users.routes.js";
import { signAccessToken } from "../../../lib/access-token.js";

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await app.register(usersRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

async function cleanup() {
  await db.delete(sessions);
  await db.delete(authProviders);
  await db.delete(users);
}

async function createTestUser() {
  const [user] = await db
    .insert(users)
    .values({
      email: `u-${Date.now()}-${Math.random()}@test.com`,
      username: `user${Date.now()}${Math.floor(Math.random() * 1000)}`,
      passwordHash: "argon2id$dummy",
      displayName: "Initial",
    })
    .returning();
  return user;
}

function getToken(app: Awaited<ReturnType<typeof buildApp>>, userId: string) {
  return signAccessToken(app, { id: userId, role: "user" });
}

describe("GET /api/users/me", () => {
  beforeEach(cleanup);

  it("renvoie 401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/users/me" });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie le DTO du user authentifie", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "GET",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.id).toBe(user.id);
    expect(body.displayName).toBe("Initial");
    expect(body.onboardingCompleted).toBe(false);
  });

  it("ne fuite JAMAIS les champs sensibles", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "GET",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
    });

    const body = res.json();
    expect(body.passwordHash).toBeUndefined();
    expect(body.failedLoginAttempts).toBeUndefined();
    expect(body.lockedUntil).toBeUndefined();
    expect(body.deletedAt).toBeUndefined();
    expect(body.role).toBeUndefined();
  });

  it("renvoie 404 si user soft-deleted", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, user.id));
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "GET",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(404);
  });
});

describe("PATCH /api/users/me", () => {
  beforeEach(cleanup);

  it("renvoie 401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      payload: { displayName: "X" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("met a jour le profil et renvoie le DTO", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { displayName: "Modifie", bio: "Nouvelle bio" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.displayName).toBe("Modifie");
    expect(body.bio).toBe("Nouvelle bio");
  });

  it("renvoie 400 sur body vide", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });

    expect(res.statusCode).toBe(400);
  });

  it("renvoie 400 sur avatarUrl invalide", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { avatarUrl: "pas une url" },
    });

    expect(res.statusCode).toBe(400);
  });

  it("renvoie 400 sur visibility inconnue", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { visibility: "everyone" },
    });

    expect(res.statusCode).toBe(400);
  });

  it("met a jour et persiste les champs profil etendus", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        country: "FR",
        birthdate: "1990-05-12",
        favoritePlatform: "pc",
        socialLinks: { twitch: "https://twitch.tv/jb" },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.country).toBe("FR");
    expect(body.birthdate).toBe("1990-05-12");
    expect(body.favoritePlatform).toBe("pc");
    expect(body.socialLinks).toEqual({ twitch: "https://twitch.tv/jb" });

    // Persistance reelle, pas juste l'echo du handler
    const again = await app.inject({
      method: "GET",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
    });
    const persisted = again.json();
    expect(persisted.country).toBe("FR");
    expect(persisted.birthdate).toBe("1990-05-12");
    expect(persisted.favoritePlatform).toBe("pc");
    expect(persisted.socialLinks).toEqual({ twitch: "https://twitch.tv/jb" });
  });

  it("efface un champ etendu avec null", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);
    await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { country: "BE" },
    });

    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { country: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().country).toBeNull();
  });

  it("rejette une cle de lien social hors whitelist", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/users/me",
      headers: { authorization: `Bearer ${token}` },
      payload: { socialLinks: { myspace: "https://myspace.com/jb" } },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /api/users/me/onboarding/complete", () => {
  beforeEach(cleanup);

  it("renvoie 401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/users/me/onboarding/complete",
    });
    expect(res.statusCode).toBe(401);
  });

  it("passe onboardingCompleted a true", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    const res = await app.inject({
      method: "POST",
      url: "/api/users/me/onboarding/complete",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ onboardingCompleted: true });

    const [reloaded] = await db.select().from(users).where(eq(users.id, user.id));
    expect(reloaded.onboardingCompleted).toBe(true);
  });

  it("est idempotent (deux appels successifs renvoient 200)", async () => {
    const app = await buildApp();
    const user = await createTestUser();
    const token = getToken(app, user.id);

    await app.inject({
      method: "POST",
      url: "/api/users/me/onboarding/complete",
      headers: { authorization: `Bearer ${token}` },
    });

    const res2 = await app.inject({
      method: "POST",
      url: "/api/users/me/onboarding/complete",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res2.statusCode).toBe(200);
    expect(res2.json()).toEqual({ onboardingCompleted: true });
  });
});

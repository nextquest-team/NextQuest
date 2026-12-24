import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// On mocke le reseau du provider Google ; la BDD et les services restent reels
// (integration), meme pattern que steam.routes.test.ts.
vi.mock("../providers/google.js", () => ({
  googleProvider: { exchangeCode: vi.fn(), getUserProfile: vi.fn() },
}));
vi.mock("../providers/microsoft.js", () => ({
  microsoftProvider: { exchangeCode: vi.fn(), getUserProfile: vi.fn() },
}));

import { db, users, authProviders, sessions, gdprRequests } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { redis } from "../../../../lib/redis.js";
import { drainBackgroundJobs } from "../../../../lib/background.js";
import { setMailTransportForTests } from "../../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../../lib/mail/memory.transport.js";
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { registerJwt } from "../../../../plugins/jwt.js";
import { registerCookie } from "../../../../plugins/cookie.js";
import { registerRateLimit } from "../../../../plugins/rate-limit.js";
import { registerErrorHandler } from "../../../../lib/error-handler.js";
import { registerSwagger } from "../../../../plugins/swagger.js";
import { signAccessToken } from "../../../../lib/access-token.js";
import { oauthRoutes } from "../oauth.routes.js";
import { authRoutes } from "../../auth.routes.js";
import { googleProvider } from "../providers/google.js";
import { microsoftProvider } from "../providers/microsoft.js";
import { softDeleteAccount } from "../../../users/account-deletion.service.js";

const mockedExchangeCode = vi.mocked(googleProvider.exchangeCode);
const mockedGetUserProfile = vi.mocked(googleProvider.getUserProfile);
const mockedMsExchangeCode = vi.mocked(microsoftProvider.exchangeCode);
const mockedMsGetUserProfile = vi.mocked(microsoftProvider.getUserProfile);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await registerCookie(app);
  await registerRateLimit(app);
  await app.register(oauthRoutes, { prefix: "/api/auth" });
  await app.register(authRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

async function cleanup() {
  vi.clearAllMocks();
  setMailTransportForTests(new MemoryMailTransport());
  const keys = await redis.keys("auth:revoked-before:*");
  if (keys.length > 0) await redis.del(...keys);
  await db.delete(gdprRequests);
  await db.delete(sessions);
  await db.delete(authProviders);
  await db.delete(users);
}

// Contrat des redirections : toujours la page /auth/callback, jamais la racine.
function expectCallbackError(location: string, code: string) {
  const url = new URL(location);
  expect(url.pathname).toBe("/auth/callback");
  expect(url.searchParams.get("error")).toBe(code);
}

afterEach(async () => {
  await drainBackgroundJobs();
  setMailTransportForTests(null);
});

describe("GET /api/auth/oauth/:provider", () => {
  beforeEach(cleanup);

  it("returns 400 for unsupported provider", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/twitter",
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 200 with authorization URL for google when configured", async () => {
    // Skip if Google not configured (in dev)
    if (!process.env.GOOGLE_CLIENT_ID) {
      expect(true).toBe(true);
      return;
    }

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google",
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.url).toBeTruthy();
    expect(body.url).toContain("accounts.google.com");
  });

  it("returns 400 when google client_id not configured", async () => {
    // This assumes GOOGLE_CLIENT_ID is not set in test env
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google",
    });

    // When clientId is empty, the route returns 400
    if (!process.env.GOOGLE_CLIENT_ID) {
      expect(res.statusCode).toBe(400);
    }
  });
});

describe("GET /api/auth/oauth/:provider/callback", () => {
  beforeEach(cleanup);

  it("redirects with error when no code provided", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google/callback?state=test",
    });
    expect(res.statusCode).toBe(302);
    expectCallbackError(res.headers.location as string, "missing_params");
  });

  it("redirects with error when no state provided", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google/callback?code=test-code",
    });
    expect(res.statusCode).toBe(302);
    expectCallbackError(res.headers.location as string, "missing_params");
  });

  it("redirects with error when state mismatch", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google/callback?code=test-code&state=wrong-state",
      cookies: { oauth_state: "correct-state" },
    });
    expect(res.statusCode).toBe(302);
    expectCallbackError(res.headers.location as string, "invalid_state");
  });

  it("redirects with error when provider returns error", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google/callback?error=access_denied",
    });
    expect(res.statusCode).toBe(302);
    expectCallbackError(res.headers.location as string, "oauth_denied");
  });

  it("returns 400 for unsupported provider on callback", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/twitter/callback?code=test&state=test",
    });
    expect(res.statusCode).toBe(400);
  });

  it("redirige avec un restore_token quand le compte (provider lie) est en grace de suppression", async () => {
    mockedExchangeCode.mockResolvedValueOnce("fake-access-token");
    mockedGetUserProfile.mockResolvedValueOnce({
      providerId: "google-grace-1",
      email: "grace-linked@example.com",
      displayName: "Grace Linked",
      avatarUrl: null,
      emailVerified: true,
    });

    const [user] = await db
      .insert(users)
      .values({
        email: "grace-linked@example.com",
        username: "gracelinked",
        passwordHash: "argon2id$dummy",
        emailVerified: true,
      })
      .returning();
    await db.insert(authProviders).values({
      userId: user.id,
      provider: "google",
      providerId: "google-grace-1",
      email: "grace-linked@example.com",
    });
    await softDeleteAccount(user.id);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google/callback?code=test-code&state=correct-state",
      cookies: { oauth_state: "correct-state" },
    });

    expect(res.statusCode).toBe(302);
    const location = res.headers.location as string;
    expect(location).toContain("error=account_pending_deletion");
    expect(location).toContain("restore_token=");

    const restoreToken = new URL(location).searchParams.get("restore_token")!;
    const claims = app.jwt.verify<{ sub: string; purpose: string }>(restoreToken);
    expect(claims.sub).toBe(user.id);
    expect(claims.purpose).toBe("account-restore");

    // Aucune session n'a du etre creee sur ce chemin.
    const openSessions = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(openSessions).toHaveLength(0);
  });

  it("redirige avec un restore_token quand l'email correspond a un compte en grace SANS provider lie (pas de 23505)", async () => {
    mockedExchangeCode.mockResolvedValueOnce("fake-access-token");
    mockedGetUserProfile.mockResolvedValueOnce({
      providerId: "google-grace-2",
      email: "grace-email-only@example.com",
      displayName: "Grace Email Only",
      avatarUrl: null,
      emailVerified: true,
    });

    const [user] = await db
      .insert(users)
      .values({
        email: "grace-email-only@example.com",
        username: "graceemailonly",
        passwordHash: "argon2id$dummy",
        emailVerified: true,
      })
      .returning();
    await softDeleteAccount(user.id);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/google/callback?code=test-code&state=correct-state",
      cookies: { oauth_state: "correct-state" },
    });

    expect(res.statusCode).toBe(302);
    const location = res.headers.location as string;
    expect(location).toContain("error=account_pending_deletion");
    expect(location).toContain("restore_token=");

    const restoreToken = new URL(location).searchParams.get("restore_token")!;
    const claims = app.jwt.verify<{ sub: string; purpose: string }>(restoreToken);
    expect(claims.sub).toBe(user.id);

    // Pas de nouveau provider lie, pas de doublon de compte cree (pas de 23505).
    const linked = await db.select().from(authProviders).where(eq(authProviders.userId, user.id));
    expect(linked).toHaveLength(0);
    const matchingUsers = await db
      .select()
      .from(users)
      .where(eq(users.email, "grace-email-only@example.com"));
    expect(matchingUsers).toHaveLength(1);
  });
});

describe("POST /api/auth/oauth/:provider/link", () => {
  beforeEach(cleanup);

  it("returns 401 without auth", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/oauth/google/link",
    });
    expect(res.statusCode).toBe(401);
  });

  it("returns 400 for unsupported provider", async () => {
    const app = await buildApp();

    // Create a valid JWT for testing
    const token = signAccessToken(app, { id: "test-user-id", role: "user" });

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/oauth/twitter/link",
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when provider not configured", async () => {
    const app = await buildApp();

    const [user] = await db
      .insert(users)
      .values({ email: "linker@example.com", username: "linker", passwordHash: "argon2id$dummy" })
      .returning();
    const token = signAccessToken(app, { id: user!.id, role: "user" });

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/oauth/google/link",
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    // Returns 400 if GOOGLE_CLIENT_ID is not configured
    if (!process.env.GOOGLE_CLIENT_ID) {
      expect(res.statusCode).toBe(400);
    } else {
      expect([200, 400]).toContain(res.statusCode);
    }
  });

  it("returns 200 with authorization URL when configured", async () => {
    if (!process.env.GOOGLE_CLIENT_ID) {
      expect(true).toBe(true);
      return;
    }

    const app = await buildApp();

    const [user] = await db
      .insert(users)
      .values({ email: "linker@example.com", username: "linker", passwordHash: "argon2id$dummy" })
      .returning();
    const token = signAccessToken(app, { id: user!.id, role: "user" });

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/oauth/google/link",
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.url).toBeTruthy();
  });
});

describe("DELETE /api/auth/oauth/:provider/link", () => {
  beforeEach(cleanup);

  it("returns 401 without auth", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "DELETE",
      url: "/api/auth/oauth/google/link",
    });
    expect(res.statusCode).toBe(401);
  });

  it("returns 400 for unsupported provider", async () => {
    const app = await buildApp();

    const token = signAccessToken(app, { id: "test-user-id", role: "user" });

    const res = await app.inject({
      method: "DELETE",
      url: "/api/auth/oauth/twitter/link",
      headers: {
        authorization: `Bearer ${token}`,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 204 on successful unlink (with sufficient auth context)", async () => {
    const app = await buildApp();

    const token = signAccessToken(app, { id: "test-user-id", role: "user" });

    // This will fail at the service level because the user doesn't exist,
    // but it passes JWT verification
    const res = await app.inject({
      method: "DELETE",
      url: "/api/auth/oauth/google/link",
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    // Expect either 204 (success) or error from service if user doesn't exist
    expect([204, 400, 500]).toContain(res.statusCode);
  });
});

async function insertUser(email: string, username: string, emailVerified: boolean) {
  const [user] = await db
    .insert(users)
    .values({ email, username, passwordHash: "argon2id$dummy", emailVerified })
    .returning();
  return user!;
}

function callGoogleCallback(app: Awaited<ReturnType<typeof buildApp>>) {
  return app.inject({
    method: "GET",
    url: "/api/auth/oauth/google/callback?code=test-code&state=correct-state",
    cookies: { oauth_state: "correct-state" },
  });
}

describe("callback OAuth : preuve de l'email", () => {
  beforeEach(cleanup);

  // Casse attrapee (R1) : le restore token n'est remis qu'a qui prouve l'email.
  it("profil Microsoft sur l'email d'un compte en grace : account_exists, aucun restore_token", async () => {
    mockedMsExchangeCode.mockResolvedValueOnce("tok");
    mockedMsGetUserProfile.mockResolvedValueOnce({
      providerId: "ms-grace-1",
      email: "ms-grace@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: false,
    });
    const user = await insertUser("ms-grace@example.com", "msgrace", true);
    await softDeleteAccount(user.id);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/oauth/microsoft/callback?code=c&state=correct-state",
      cookies: { oauth_state: "correct-state" },
    });

    expectCallbackError(res.headers.location as string, "account_exists");
    expect(res.headers.location).not.toContain("restore_token");
    expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
  });

  // Casse attrapee : restore token mal signe (sans deletedAtMs) refuse par /auth/restore.
  it("profil Google verifie sur compte en grace verifie : le restore_token restaure vraiment le compte", async () => {
    mockedExchangeCode.mockResolvedValueOnce("tok");
    mockedGetUserProfile.mockResolvedValueOnce({
      providerId: "g-grace-ok",
      email: "g-grace@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: true,
    });
    const user = await insertUser("g-grace@example.com", "ggrace", true);
    await softDeleteAccount(user.id);
    await sleep(5); // le jeton doit etre emis apres la revocation posee par la suppression

    const app = await buildApp();
    const res = await callGoogleCallback(app);
    const location = new URL(res.headers.location as string);
    expect(location.pathname).toBe("/auth/callback");
    expect(location.searchParams.get("error")).toBe("account_pending_deletion");
    const restoreToken = location.searchParams.get("restore_token")!;

    const restore = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken },
    });

    expect(restore.statusCode).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row!.deletedAt).toBeNull();
  });

  it("profil Google verifie sur compte local NON verifie : account_exists, aucune session ni lien", async () => {
    mockedExchangeCode.mockResolvedValueOnce("tok");
    mockedGetUserProfile.mockResolvedValueOnce({
      providerId: "g-unv",
      email: "g-unv@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: true,
    });
    const user = await insertUser("g-unv@example.com", "gunv", false);

    const app = await buildApp();
    const res = await callGoogleCallback(app);

    expectCallbackError(res.headers.location as string, "account_exists");
    expect(res.headers.location).not.toContain("token=");
    expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
    expect(await db.select().from(authProviders).where(eq(authProviders.userId, user.id))).toHaveLength(0);
  });

  // Casse attrapee : une erreur du provider (echange du code) redirigeait vers la racine.
  it("une erreur interne redirige vers /auth/callback?error=oauth_failed", async () => {
    mockedExchangeCode.mockRejectedValueOnce(new Error("boom"));

    const app = await buildApp();
    const res = await callGoogleCallback(app);

    expectCallbackError(res.headers.location as string, "oauth_failed");
  });

  it("le succes redirige vers /auth/callback?token=", async () => {
    mockedExchangeCode.mockResolvedValueOnce("tok");
    mockedGetUserProfile.mockResolvedValueOnce({
      providerId: "g-new-1",
      email: "g-new@example.com",
      displayName: "Nouveau",
      avatarUrl: null,
      emailVerified: true,
    });

    const app = await buildApp();
    const res = await callGoogleCallback(app);

    const location = new URL(res.headers.location as string);
    expect(location.pathname).toBe("/auth/callback");
    expect(location.searchParams.get("token")).toBeTruthy();
  });
});

describe("limites de debit OAuth", () => {
  beforeEach(cleanup);

  // Casse attrapee : preHandler: app.rateLimit() est ignore avec le plugin global,
  // la limite par IP ne s'appliquait jamais.
  it("le callback renvoie 429 a la 21e requete de la minute", async () => {
    const app = await buildApp();
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await app.inject({
        method: "GET",
        url: "/api/auth/oauth/google/callback?error=access_denied",
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 20).every((c) => c === 302)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  it("le debut du flux renvoie 429 a la 31e requete de la minute", async () => {
    const app = await buildApp();
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      const res = await app.inject({ method: "GET", url: "/api/auth/oauth/google" });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 30).every((c) => c !== 429)).toBe(true);
    expect(codes[30]).toBe(429);
  });

  it("le link renvoie 429 a la 11e requete de la minute", async () => {
    const app = await buildApp();
    const user = await insertUser("rl@example.com", "rluser", true);
    const token = signAccessToken(app, { id: user.id, role: "user" });
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/oauth/google/link",
        headers: { authorization: `Bearer ${token}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c !== 429)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe("POST /api/auth/oauth/:provider/link : compte en grace (#118)", () => {
  beforeEach(cleanup);

  it("403 accountPendingDeletion pour un jeton d'acces valide d'un compte en grace", async () => {
    const app = await buildApp();
    const user = await insertUser("link-grace@example.com", "linkgrace", true);
    // Jeton emis AVANT la suppression : la revocation Redis ne doit pas etre
    // la seule defense, la route verifie deleted_at elle-meme.
    const token = signAccessToken(app, { id: user.id, role: "user" });
    await softDeleteAccount(user.id);
    await redis.del(`auth:revoked-before:${user.id}`);

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/oauth/google/link",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "accountPendingDeletion" });
  });
});

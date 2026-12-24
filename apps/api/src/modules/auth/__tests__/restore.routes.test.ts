import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db, users, authProviders, sessions, verificationTokens } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { redis } from "../../../lib/redis.js";
import { drainBackgroundJobs } from "../../../lib/background.js";
import { setMailTransportForTests } from "../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../lib/mail/memory.transport.js";
import { issueToken } from "../account-tokens.service.js";
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { registerJwt } from "../../../plugins/jwt.js";
import { registerCookie } from "../../../plugins/cookie.js";
import { registerRateLimit } from "../../../plugins/rate-limit.js";
import { registerErrorHandler } from "../../../lib/error-handler.js";
import { registerSwagger } from "../../../plugins/swagger.js";
import { authRoutes } from "../auth.routes.js";
import { softDeleteAccount } from "../../users/account-deletion.service.js";
import { RESTORE_TOKEN_PURPOSE } from "../auth.schemas.js";
import { signRestoreToken } from "../../users/account-deletion.service.js";
import { signAccessToken } from "../../../lib/access-token.js";

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await registerCookie(app);
  await registerRateLimit(app);
  await app.register(authRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

async function cleanup() {
  const keys = await redis.keys("auth:revoked-before:*");
  if (keys.length > 0) await redis.del(...keys);
  setMailTransportForTests(new MemoryMailTransport());
  await db.delete(verificationTokens);
  await db.delete(sessions);
  await db.delete(authProviders);
  await db.delete(users);
}

const PASSWORD = "Test1234!";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("POST /api/auth/restore", () => {
  beforeEach(cleanup);
  afterEach(async () => {
    await drainBackgroundJobs();
    setMailTransportForTests(null);
  });

  it("200 : restaure le compte et reconnecte (tokens + cookie)", async () => {
    const app = await buildApp();

    const registerRes = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "restore@test.com",
        username: "restoreuser",
        password: PASSWORD,
      },
    });
    const { user } = JSON.parse(registerRes.body);
    const { deletedAt } = await softDeleteAccount(user.id);

    await sleep(5); // le jeton doit etre emis apres la revocation posee par la suppression
    const restoreToken = signRestoreToken(app, user.id, deletedAt);

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.accessToken).toBeTruthy();
    expect(body.refreshToken).toBeTruthy();
    expect(body.user).toMatchObject({
      id: user.id,
      email: "restore@test.com",
      username: "restoreuser",
      locale: "fr",
      role: "user",
    });
    // La forme doit etre identique au login : pas de champs du DTO complet
    expect(body.user.passwordHash).toBeUndefined();
    expect(body.user.avatarUrl).toBeUndefined();
    expect(res.headers["set-cookie"]).toBeDefined();

    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.deletedAt).toBeNull();
  });

  it("401 : access token classique refuse (purpose manquant)", async () => {
    const app = await buildApp();

    const registerRes = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "classic@test.com",
        username: "classicuser",
        password: PASSWORD,
      },
    });
    const { user } = JSON.parse(registerRes.body);
    await softDeleteAccount(user.id);

    // Un access token normal (sub + role, pas de purpose) ne doit jamais suffire
    const accessToken = signAccessToken(app, { id: user.id, role: "user" });

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken: accessToken },
    });

    expect(res.statusCode).toBe(401);

    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.deletedAt).not.toBeNull();
  });

  it("401 : token expire ou signature invalide", async () => {
    const app = await buildApp();

    const registerRes = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "expired@test.com",
        username: "expireduser",
        password: PASSWORD,
      },
    });
    const { user } = JSON.parse(registerRes.body);
    await softDeleteAccount(user.id);

    const expiredToken = app.jwt.sign(
      { sub: user.id, purpose: RESTORE_TOKEN_PURPOSE },
      { expiresIn: "1ms" },
    );
    // Laisser le temps au token d'expirer (1ms est borderline sinon)
    await new Promise((resolve) => setTimeout(resolve, 50));

    const resExpired = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken: expiredToken },
    });
    expect(resExpired.statusCode).toBe(401);

    const resBogus = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken: "abc" },
    });
    expect(resBogus.statusCode).toBe(401);
  });

  it("410 : grace expiree", async () => {
    const app = await buildApp();

    const registerRes = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "gone@test.com",
        username: "goneuser",
        password: PASSWORD,
      },
    });
    const { user } = JSON.parse(registerRes.body);
    await softDeleteAccount(user.id);

    // Grace par defaut = 30 jours : J-31 simule une grace deja expiree
    const expiredDeletedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await db.update(users).set({ deletedAt: expiredDeletedAt }).where(eq(users.id, user.id));

    await sleep(5);
    const restoreToken = signRestoreToken(app, user.id, expiredDeletedAt);

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken },
    });

    expect(res.statusCode).toBe(410);
  });

  it("410 : compte deja actif (token rejoue apres restauration)", async () => {
    const app = await buildApp();

    const registerRes = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "replay@test.com",
        username: "replayuser",
        password: PASSWORD,
      },
    });
    const { user } = JSON.parse(registerRes.body);
    const { deletedAt } = await softDeleteAccount(user.id);

    await sleep(5); // le jeton doit etre emis apres la revocation posee par la suppression
    const restoreToken = signRestoreToken(app, user.id, deletedAt);

    const first = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: "POST",
      url: "/api/auth/restore",
      payload: { restoreToken },
    });
    expect(second.statusCode).toBe(410);
  });
});

// Un restore token ne vaut que pour LA suppression qu'il annule, et tant que rien
// n'a revoque le compte depuis son emission (R6).
describe("POST /api/auth/restore : jetons rejoues ou perimes", () => {
  beforeEach(cleanup);
  afterEach(async () => {
    await drainBackgroundJobs();
    setMailTransportForTests(null);
  });

  async function pendingAccount(app: Awaited<ReturnType<typeof buildApp>>, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: `${name}@test.com`, username: name, password: PASSWORD },
    });
    const { user } = res.json();
    const { deletedAt } = await softDeleteAccount(user.id);
    await sleep(5);
    return { user, deletedAt };
  }

  const restore = (app: Awaited<ReturnType<typeof buildApp>>, restoreToken: string) =>
    app.inject({ method: "POST", url: "/api/auth/restore", payload: { restoreToken } });

  // Casse : le jeton d'une premiere grace restaure une seconde suppression (defaut E).
  it("un jeton emis avant une seconde suppression est refuse et le compte reste supprime", async () => {
    const app = await buildApp();
    const { user, deletedAt } = await pendingAccount(app, "twice");
    const oldToken = signRestoreToken(app, user.id, deletedAt);
    expect((await restore(app, oldToken)).statusCode).toBe(200);

    await sleep(5);
    await softDeleteAccount(user.id); // seconde suppression
    const res = await restore(app, oldToken);

    expect(res.statusCode).toBe(401);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.deletedAt).not.toBeNull();
  });

  // Casse : l'egalite stricte sur deletedAtMs disparait ; la cle Redis (TTL 16 min)
  // ne couvre alors plus que la premiere quart d'heure. On la supprime pour
  // isoler le controle de la date.
  it("un jeton portant la date d'une autre suppression est refuse en 410 meme sans cle de revocation", async () => {
    const app = await buildApp();
    const { user, deletedAt } = await pendingAccount(app, "datemismatch");
    const staleToken = signRestoreToken(app, user.id, new Date(deletedAt.getTime() - 60_000));
    await redis.del(`auth:revoked-before:${user.id}`);

    const res = await restore(app, staleToken);

    expect(res.statusCode).toBe(410);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.deletedAt).not.toBeNull();
  });

  // Casse : le controle de revocation disparait ; un reset de mot de passe (compte
  // pris par un tiers puis recupere) laisserait le jeton voler le compte.
  it("un jeton emis avant une reinitialisation du mot de passe est refuse", async () => {
    const app = await buildApp();
    const { user, deletedAt } = await pendingAccount(app, "afterreset");
    const token = signRestoreToken(app, user.id, deletedAt);
    await sleep(5);

    const resetToken = await issueToken(user.id, "password_reset", user.email);
    const reset = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      payload: { token: resetToken, password: "Nouveau5678!" },
    });
    expect(reset.statusCode).toBe(204);

    const res = await restore(app, token);
    expect(res.statusCode).toBe(401);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.deletedAt).not.toBeNull();
  });

  // Casse : un jeton sans deletedAtMs (ancien format) serait traite comme valide.
  it("un jeton sans date de suppression ni instant d'emission est refuse", async () => {
    const app = await buildApp();
    const { user } = await pendingAccount(app, "oldformat");
    const legacy = app.jwt.sign({ sub: user.id, purpose: RESTORE_TOKEN_PURPOSE }, { expiresIn: "15m" });

    expect((await restore(app, legacy)).statusCode).toBe(401);
  });
});

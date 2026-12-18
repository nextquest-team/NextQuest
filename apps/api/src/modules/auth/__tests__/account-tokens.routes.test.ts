import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { db, users, authProviders, sessions, verificationTokens } from "@nextquest/db";
import { eq, sql } from "drizzle-orm";
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { registerJwt } from "../../../plugins/jwt.js";
import { registerCookie } from "../../../plugins/cookie.js";
import { registerRateLimit } from "../../../plugins/rate-limit.js";
import { registerErrorHandler } from "../../../lib/error-handler.js";
import { registerSwagger } from "../../../plugins/swagger.js";
import { redis } from "../../../lib/redis.js";
import { drainBackgroundJobs } from "../../../lib/background.js";
import { setMailTransportForTests } from "../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../lib/mail/memory.transport.js";
import { authRoutes } from "../auth.routes.js";
import { issueToken } from "../account-tokens.service.js";
import {
  checkPasswordWithLockout,
  createSession,
  rotateRefreshToken,
} from "../auth.service.js";
import { softDeleteAccount } from "../../users/account-deletion.service.js";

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
type App = Awaited<ReturnType<typeof buildApp>>;

const PASSWORD = "Test1234!";
const NEW_PASSWORD = "Nouveau5678!";
const WEB = "https://app.example.test";

let mail: MemoryMailTransport;
let previousWebUrl: string | undefined;

async function cleanRedis() {
  const keys = [...(await redis.keys("rl:mail:*")), ...(await redis.keys("auth:revoked-before:*"))];
  if (keys.length > 0) await redis.del(...keys);
}

beforeEach(async () => {
  await db.delete(verificationTokens);
  await db.delete(sessions);
  await db.delete(authProviders);
  await db.delete(users);
  await cleanRedis();
  mail = new MemoryMailTransport();
  setMailTransportForTests(mail);
  previousWebUrl = process.env.WEB_APP_URL;
  process.env.WEB_APP_URL = WEB;
});

afterEach(async () => {
  await drainBackgroundJobs();
  setMailTransportForTests(null);
  if (previousWebUrl === undefined) delete process.env.WEB_APP_URL;
  else process.env.WEB_APP_URL = previousWebUrl;
});

async function register(app: App, email = "joueur@test.com") {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email, username: email.split("@")[0], password: PASSWORD },
  });
  expect(res.statusCode).toBe(201);
  await drainBackgroundJobs();
  const body = res.json();
  return { user: body.user as { id: string }, accessToken: body.accessToken as string, refreshToken: body.refreshToken as string };
}

function post(app: App, url: string, payload: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: "POST", url: `/api${url}`, payload: payload as object, headers });
}

function tokenOf(message: { text: string }): string {
  const match = /token=([^\s&]+)/.exec(message.text);
  if (!match) throw new Error("pas de jeton dans l'email");
  return match[1]!;
}

async function forgot(app: App, email: string, headers: Record<string, string> = {}) {
  const res = await post(app, "/auth/forgot-password", { email }, headers);
  await drainBackgroundJobs();
  return res;
}

// Demande un lien de reinitialisation et renvoie le jeton lu dans l'email recu.
async function resetTokenFor(app: App, email: string): Promise<string> {
  mail.clear();
  const limits = await redis.keys("rl:mail:*");
  if (limits.length > 0) await redis.del(...limits);
  await forgot(app, email);
  expect(mail.sent).toHaveLength(1);
  return tokenOf(mail.sent[0]!);
}

describe("inscription et validation de l'adresse", () => {
  // Casse : lien construit depuis autre chose que WEB_APP_URL, ou jeton stocke en clair.
  it("register envoie un lien sur WEB_APP_URL ; la base ne garde que le SHA-256 du jeton", async () => {
    const app = await buildApp();
    const res = await post(app, "/auth/register", {
      email: "nouveau@test.com",
      username: "nouveau",
      password: PASSWORD,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ emailVerified: false, hasPassword: true });
    await drainBackgroundJobs();

    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("nouveau@test.com");
    expect(mail.sent[0]!.text).toContain(`${WEB}/auth/verify-email?token=`);
    const token = tokenOf(mail.sent[0]!);
    const rows = await db.select().from(verificationTokens);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(rows[0]!.tokenHash).not.toContain(token);
  });

  // Casse : effet de verify oublie, ou drapeau non expose a /auth/me, ou jeton rejouable.
  it("verify-email valide l'adresse, l'expose sur /auth/me et ne sert qu'une fois", async () => {
    const app = await buildApp();
    const { accessToken } = await register(app);
    const token = tokenOf(mail.sent[0]!);

    const res = await post(app, "/auth/verify-email", { token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ emailVerified: true });
    expect(res.headers["cache-control"]).toBe("no-store");

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(me.json()).toMatchObject({ emailVerified: true, hasPassword: true });

    const again = await post(app, "/auth/verify-email", { token });
    expect(again.statusCode).toBe(400);
    expect(again.json()).toEqual({ error: "invalidOrExpiredToken" });
  });

  // Casse : un jeton de reinitialisation accepte comme preuve d'email (ou l'inverse).
  it("un jeton d'un type est refuse par la route de l'autre type", async () => {
    const app = await buildApp();
    await register(app);
    const verifyToken = tokenOf(mail.sent[0]!);
    const resetToken = await resetTokenFor(app, "joueur@test.com");

    const wrongVerify = await post(app, "/auth/verify-email", { token: resetToken });
    expect(wrongVerify.statusCode).toBe(400);
    const wrongReset = await post(app, "/auth/reset-password", { token: verifyToken, password: NEW_PASSWORD });
    expect(wrongReset.statusCode).toBe(400);

    const [row] = await db.select().from(users);
    expect(row!.emailVerified).toBe(false);
    // Le jeton de reinitialisation n'a pas ete consomme par l'erreur de route.
    const ok = await post(app, "/auth/reset-password", { token: resetToken, password: NEW_PASSWORD });
    expect(ok.statusCode).toBe(204);
  });

  // Casse : verification acceptee sur un compte en cours de suppression.
  it("la verification est refusee sur un compte en grace de suppression", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    const token = tokenOf(mail.sent[0]!);
    await softDeleteAccount(user.id);

    const res = await post(app, "/auth/verify-email", { token });
    expect(res.statusCode).toBe(400);
    const [row] = await db.select().from(users);
    expect(row!.emailVerified).toBe(false);
  });

  // Casse : expiration non controlee, ou adresse du jeton ignoree.
  it.each([
    ["expire", sql`expires_at = now() - interval '1 minute'`],
    ["envoye a une autre adresse que celle du compte", sql`email = 'ancienne@test.com'`],
  ])("un jeton de verification %s est refuse", async (_label, change) => {
    const app = await buildApp();
    await register(app);
    const token = tokenOf(mail.sent[0]!);
    await db.execute(sql`update verification_tokens set ${change}`);

    const res = await post(app, "/auth/verify-email", { token });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalidOrExpiredToken" });
  });

  // Casse : verify et un UPDATE de la ligne users dans un ordre de verrous qui provoque un 500 / deadlock.
  it("verify-email en parallele d'un UPDATE de la ligne users ne produit pas de 500", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    const token = tokenOf(mail.sent[0]!);

    const [res] = await Promise.all([
      post(app, "/auth/verify-email", { token }),
      db.update(users).set({ bio: "mise a jour concurrente" }).where(eq(users.id, user.id)),
    ]);
    expect(res.statusCode).toBe(200);
  });

  it("verify-email en parallele d'une suppression du compte se termine sans 500", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    const token = tokenOf(mail.sent[0]!);

    const [res] = await Promise.all([
      post(app, "/auth/verify-email", { token }),
      softDeleteAccount(user.id),
    ]);
    expect([200, 400]).toContain(res.statusCode);
  });
});

describe("demande de lien (anti-enumeration, limites)", () => {
  // Casse : reponse ou email qui distingue une adresse connue d'une inconnue.
  it.each(["/auth/forgot-password", "/auth/verify-email/resend"])(
    "%s : meme code et meme corps pour une adresse inconnue et connue ; un email seulement pour la connue",
    async (url) => {
      const app = await buildApp();
      await register(app);
      mail.clear();

      const unknown = await post(app, url, { email: "inconnu@test.com" });
      await drainBackgroundJobs();
      expect(mail.sent).toHaveLength(0);

      const known = await post(app, url, { email: "joueur@test.com" });
      await drainBackgroundJobs();
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0]!.to).toBe("joueur@test.com");

      expect(unknown.statusCode).toBe(202);
      expect(known.statusCode).toBe(202);
      expect(known.body).toBe(unknown.body);
    },
  );

  // Casse : compteur par adresse absent ou mal borne (3 emails par heure).
  it("la 4e demande dans l'heure pour la meme adresse repond 202 mais n'envoie rien", async () => {
    const app = await buildApp();
    await register(app);
    mail.clear();

    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      codes.push((await forgot(app, "joueur@test.com")).statusCode);
    }
    expect(codes).toEqual([202, 202, 202, 202]);
    expect(mail.sent).toHaveLength(3);
  });

  // Casse : la limite par adresse compte seulement les comptes existants (fuite d'existence).
  it("le compteur par adresse compte aussi une adresse inconnue", async () => {
    const app = await buildApp();
    for (let i = 0; i < 3; i++) await forgot(app, "fantome@test.com");
    const key = `rl:mail:reset:${createHash("sha256").update("fantome@test.com").digest("hex")}`;
    expect(await redis.get(key)).toBe("3");
  });

  // Casse : cle de limite tiree de X-Forwarded-For (contournable) au lieu de l'adresse de la socket.
  it("un X-Forwarded-For forge ne contourne pas la limite par IP", async () => {
    const app = await buildApp();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await post(app, "/auth/forgot-password", { email: `x${i}@test.com` }, { "x-forwarded-for": `10.0.0.${i + 1}` });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([202, 202, 202, 202, 202, 429]);
  });

  it("le login est vraiment limite par IP (10 par minute)", async () => {
    // Regression : la forme preHandler app.rateLimit() est ignoree quand le
    // plugin est enregistre en global ; le login n'avait alors aucune limite par IP.
    const app = await buildApp();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await post(app, "/auth/login", { email: `inconnu${i}@test.com`, password: "mauvais-mot-de-passe" });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe("reinitialisation du mot de passe", () => {
  // Casse : double consommation (pas de verrou ni de UPDATE conditionnel).
  it("deux reset-password simultanes avec le meme jeton : un 204 et un 400", async () => {
    const app = await buildApp();
    await register(app);
    const token = await resetTokenFor(app, "joueur@test.com");

    const results = await Promise.all([
      post(app, "/auth/reset-password", { token, password: "PremierGagnant1!" }),
      post(app, "/auth/reset-password", { token, password: "SecondGagnant2!" }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    const loser = results.find((r) => r.statusCode === 400)!;
    expect(loser.json()).toEqual({ error: "invalidOrExpiredToken" });
  });

  // Casse : expiration non appliquee.
  it("un jeton de reinitialisation expire est refuse et le mot de passe reste inchange", async () => {
    const app = await buildApp();
    await register(app);
    const token = await resetTokenFor(app, "joueur@test.com");
    await db.execute(sql`update verification_tokens set expires_at = now() - interval '1 second'`);

    const res = await post(app, "/auth/reset-password", { token, password: NEW_PASSWORD });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalidOrExpiredToken" });
    const login = await post(app, "/auth/login", { email: "joueur@test.com", password: PASSWORD });
    expect(login.statusCode).toBe(200);
  });

  // Casse : un nouveau lien n'invalide pas l'ancien (deux liens actifs).
  it("une deuxieme demande invalide le premier lien", async () => {
    const app = await buildApp();
    await register(app);
    const first = await resetTokenFor(app, "joueur@test.com");
    const second = await resetTokenFor(app, "joueur@test.com");
    expect(second).not.toBe(first);

    const old = await post(app, "/auth/reset-password", { token: first, password: NEW_PASSWORD });
    expect(old.statusCode).toBe(400);
    const fresh = await post(app, "/auth/reset-password", { token: second, password: NEW_PASSWORD });
    expect(fresh.statusCode).toBe(204);
  });

  // Casse : une des cinq consequences du reset oubliee (mot de passe, refresh, JWT d'acces, verrou, notification).
  it("apres reset : ancien mot de passe refuse, nouveau accepte, anciennes sessions et JWT coupes, compte deverrouille", async () => {
    const app = await buildApp();
    const { user, accessToken, refreshToken } = await register(app);
    await db
      .update(users)
      .set({ failedLoginAttempts: 5, lockedUntil: new Date(Date.now() + 10 * 60 * 1000) })
      .where(eq(users.id, user.id));
    const token = await resetTokenFor(app, "joueur@test.com");
    mail.clear();

    const res = await post(app, "/auth/reset-password", { token, password: NEW_PASSWORD });
    expect(res.statusCode).toBe(204);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["set-cookie"]).toBeUndefined();
    await drainBackgroundJobs();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("joueur@test.com");

    expect((await post(app, "/auth/login", { email: "joueur@test.com", password: PASSWORD })).statusCode).toBe(401);
    expect((await post(app, "/auth/login", { email: "joueur@test.com", password: NEW_PASSWORD })).statusCode).toBe(200);

    const refresh = await post(app, "/auth/refresh", { refreshToken });
    expect(refresh.statusCode).toBe(401);
    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(me.statusCode).toBe(401);

    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row).toMatchObject({ failedLoginAttempts: 0, lockedUntil: null, emailVerified: true });
  });

  // Casse : liens OAuth poses sans preuve d'adresse conserves apres un reset (pre-detournement).
  it("un reset sur un compte non verifie supprime ses liens OAuth ; sur un compte verifie il les garde", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    await db.insert(authProviders).values({ userId: user.id, provider: "google", providerId: "g-1" });
    const token = await resetTokenFor(app, "joueur@test.com");
    expect((await post(app, "/auth/reset-password", { token, password: NEW_PASSWORD })).statusCode).toBe(204);
    expect(await db.select().from(authProviders)).toHaveLength(0);

    await db.insert(authProviders).values({ userId: user.id, provider: "google", providerId: "g-1" });
    const second = await resetTokenFor(app, "joueur@test.com");
    expect((await post(app, "/auth/reset-password", { token: second, password: "Autre56789!" })).statusCode).toBe(204);
    expect(await db.select().from(authProviders)).toHaveLength(1);
  });

  // Casse : grace expiree acceptee (R15), ou grace en cours refusee (le joueur ne pourrait plus se restaurer).
  it("le reset est permis pendant la grace et refuse une fois la grace expiree", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    await softDeleteAccount(user.id);
    // L'email de demande de suppression part aussi : on ne garde que celui du reset.
    await drainBackgroundJobs();
    mail.clear();

    const duringGrace = await resetTokenFor(app, "joueur@test.com");
    expect((await post(app, "/auth/reset-password", { token: duringGrace, password: NEW_PASSWORD })).statusCode).toBe(204);

    const token = await issueToken(user.id, "password_reset", "joueur@test.com");
    await db.update(users).set({ deletedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) }).where(eq(users.id, user.id));
    const res = await post(app, "/auth/reset-password", { token, password: "Encore1234!!" });
    expect(res.statusCode).toBe(400);
  });

  // Casse : argon2 calcule pour un jeton faux (cout gratuit pour l'attaquant) ; ici on verifie le refus sans effet.
  it("un jeton inconnu est refuse en 400 et un mot de passe trop court en 400 de validation", async () => {
    const app = await buildApp();
    const unknown = await post(app, "/auth/reset-password", { token: "a".repeat(43), password: NEW_PASSWORD });
    expect(unknown.json()).toEqual({ error: "invalidOrExpiredToken" });
    const short = await post(app, "/auth/reset-password", { token: "a".repeat(43), password: "court" });
    expect(short.statusCode).toBe(400);
    expect(short.json().error).toBe("Validation Error");
  });
});

describe("sessions et verrous", () => {
  // Casse : logout-all ne coupe pas les JWT d'acces deja emis.
  it("logout-all revoque les sessions et le JWT d'acces courant", async () => {
    const app = await buildApp();
    const { accessToken, refreshToken } = await register(app);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/logout-all",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(204);
    expect((await post(app, "/auth/refresh", { refreshToken })).statusCode).toBe(401);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { authorization: `Bearer ${accessToken}` } });
    expect(me.statusCode).toBe(401);
  });

  // Casse : session creee apres un reset avec l'empreinte verifiee avant (login concurrent d'un reset).
  it("createSession refuse un mot de passe devenu obsolete et un compte supprime", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));

    await expect(createSession(user.id, undefined, undefined, undefined, { expectedPasswordHash: "autre" }))
      .rejects.toMatchObject({ statusCode: 401 });
    await expect(createSession(user.id, undefined, undefined, undefined, { expectedPasswordHash: row!.passwordHash! }))
      .resolves.toBeTruthy();

    await softDeleteAccount(user.id);
    await expect(createSession(user.id)).rejects.toMatchObject({ statusCode: 401 });
  });

  // Casse : rotation possible sur un compte supprime.
  it("la rotation du refresh token est refusee pour un compte en grace", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    const token = await createSession(user.id);
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, user.id));
    expect(await rotateRefreshToken(token)).toBeNull();
  });

  // Casse : le perdant d'une course de rotation revoque toute la famille (R10) ou deux gagnants.
  it("deux refresh simultanes : un seul gagne, le perdant ne revoque pas la famille", async () => {
    const app = await buildApp();
    const { refreshToken } = await register(app);

    const results = await Promise.all([
      post(app, "/auth/refresh", { refreshToken }),
      post(app, "/auth/refresh", { refreshToken }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    const winner = results.find((r) => r.statusCode === 200)!;
    const next = await post(app, "/auth/refresh", { refreshToken: winner.json().refreshToken });
    expect(next.statusCode).toBe(200);
  });

  // Casse : compteur lu puis reecrit (read-modify-write) : des essais paralleles se perdent des incrementations.
  it("cinq mauvais mots de passe simultanes verrouillent le compte (compteur atomique)", async () => {
    const app = await buildApp();
    const { user } = await register(app);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));

    const results = await Promise.all(
      Array.from({ length: 5 }, () => checkPasswordWithLockout(row!, "mauvais-mot-de-passe")),
    );
    expect(results).toEqual([false, false, false, false, false]);
    const [after] = await db.select().from(users).where(eq(users.id, user.id));
    expect(after!.failedLoginAttempts).toBe(5);
    expect(after!.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });
});

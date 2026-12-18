import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import { hash } from "argon2";
import { eq } from "drizzle-orm";
import { redis } from "../../../lib/redis.js";
import { drainBackgroundJobs } from "../../../lib/background.js";
import { setMailTransportForTests } from "../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../lib/mail/memory.transport.js";
import { signRestoreToken } from "../account-deletion.service.js";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { db, users, sessions, gdprRequests, verificationTokens } from "@nextquest/db";
import { registerJwt } from "../../../plugins/jwt.js";
import { registerErrorHandler } from "../../../lib/error-handler.js";
import { registerSwagger } from "../../../plugins/swagger.js";
import { accountDeletionRoutes } from "../account-deletion.routes.js";
import { signAccessToken } from "../../../lib/access-token.js";

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await app.register(accountDeletionRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

const PASSWORD = "Sup3r-Secret!";

async function createLocalUser(): Promise<typeof users.$inferSelect> {
  const [user] = await db
    .insert(users)
    .values({
      email: `delr-${Date.now()}-${Math.random()}@test.com`,
      username: `delr${Date.now()}${Math.floor(Math.random() * 1000)}`,
      passwordHash: await hash(PASSWORD),
    })
    .returning();
  return user;
}

async function createOauthUser() {
  const [user] = await db
    .insert(users)
    .values({
      email: `delo-${Date.now()}-${Math.random()}@test.com`,
      username: `delo${Date.now()}${Math.floor(Math.random() * 1000)}`,
      passwordHash: null,
    })
    .returning();
  return user;
}

function getToken(app: Awaited<ReturnType<typeof buildApp>>, userId: string) {
  return signAccessToken(app, { id: userId, role: "user" });
}

let mail: MemoryMailTransport;

beforeEach(async () => {
  const keys = await redis.keys("auth:revoked-before:*");
  if (keys.length > 0) await redis.del(...keys);
  mail = new MemoryMailTransport();
  setMailTransportForTests(mail);
  await db.delete(verificationTokens);
  await db.delete(gdprRequests);
  await db.delete(sessions);
  await db.delete(users);
});

afterEach(async () => {
  await drainBackgroundJobs();
  setMailTransportForTests(null);
});

const json = { "content-type": "application/json" };

function del(
  app: Awaited<ReturnType<typeof buildApp>>,
  token: string,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method: "DELETE",
    url: "/api/users/me",
    headers: { authorization: `Bearer ${token}`, ...(payload ? json : {}) },
    payload,
  });
}

async function userRow(id: string) {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  return row;
}

describe("DELETE /api/users/me", () => {
  it("401 sans token", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/users/me" });
    expect(res.statusCode).toBe(401);
  });

  // Casse : une confirmation absente ou fausse passe (jeton vole = compte efface).
  // Jamais 401 : le web le prendrait pour un jeton expire.
  it.each([
    ["sans corps", undefined],
    ["avec un mauvais mot de passe", { password: "faux-mdp" }],
    ["avec un pseudo a la place du mot de passe", { confirmUsername: "x" }],
  ])("403 invalidConfirmation : compte local %s", async (_nom, payload) => {
    const app = await buildApp();
    const user = await createLocalUser();
    const res = await del(app, getToken(app, user.id), payload);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "invalidConfirmation" });
    expect((await userRow(user.id)).deletedAt).toBeNull();
  });

  // Casse : le compteur d'echecs du login n'est plus alimente (brute force du mot de passe via DELETE).
  it("un mauvais mot de passe incremente le compteur d'echecs et le 5e verrouille, meme avec le bon mot de passe ensuite", async () => {
    const app = await buildApp();
    const user = await createLocalUser();
    const token = getToken(app, user.id);

    await del(app, token, { password: "faux-mdp" });
    expect((await userRow(user.id)).failedLoginAttempts).toBe(1);

    for (let i = 0; i < 4; i++) await del(app, token, { password: "faux-mdp" });
    expect((await userRow(user.id)).lockedUntil).not.toBeNull();

    const res = await del(app, token, { password: PASSWORD });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "invalidConfirmation" });
    expect((await userRow(user.id)).deletedAt).toBeNull();
  });

  it("200 : compte local avec bon mot de passe -> grace posee", async () => {
    const app = await buildApp();
    const user = await createLocalUser();
    const res = await del(app, getToken(app, user.id), { password: PASSWORD });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(new Date(body.purgeAfter).getTime()).toBeGreaterThan(new Date(body.deletedAt).getTime());
    expect((await userRow(user.id)).deletedAt).not.toBeNull();
  });

  // Casse : un compte sans mot de passe se supprime d'un simple appel (critere CPT-07).
  it("compte sans mot de passe : 403 sans le pseudo ou avec un autre, 200 avec le pseudo exact", async () => {
    const app = await buildApp();
    const user = await createOauthUser();
    const token = getToken(app, user.id);

    for (const payload of [undefined, { confirmUsername: "autre" }, { confirmUsername: user.username.toUpperCase() }]) {
      const res = await del(app, token, payload);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "invalidConfirmation" });
    }
    expect((await userRow(user.id)).deletedAt).toBeNull();

    const ok = await del(app, token, { confirmUsername: user.username });
    expect(ok.statusCode).toBe(200);
    expect((await userRow(user.id)).deletedAt).not.toBeNull();
  });

  // Casse : seules les sessions BDD tombent, le JWT d'acces reste valable 15 min (defaut B).
  it("le JWT d'acces emis avant la suppression est refuse en 401 ensuite", async () => {
    const app = await buildApp();
    const user = await createOauthUser();
    const token = getToken(app, user.id);

    expect((await del(app, token, { confirmUsername: user.username })).statusCode).toBe(200);

    const res = await del(app, token, { confirmUsername: user.username });
    expect(res.statusCode).toBe(401);
  });

  // Casse : requireAuth accepte tout JWT signe (defaut A) : le restore token servirait de jeton d'acces.
  it("un restore token presente comme jeton d'acces est refuse en 401", async () => {
    const app = await buildApp();
    const user = await createOauthUser();
    const restoreToken = signRestoreToken(app, user.id, new Date());

    const res = await del(app, restoreToken, { confirmUsername: user.username });

    expect(res.statusCode).toBe(401);
    expect((await userRow(user.id)).deletedAt).toBeNull();
  });

  // Casse : sessions ou liens de validation survivent a la suppression.
  it("revoque les sessions et invalide les liens de validation d'email", async () => {
    const app = await buildApp();
    const user = await createOauthUser();
    await db.insert(sessions).values({
      userId: user.id,
      refreshTokenHash: `h-${user.id}`,
      familyId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 86400000),
    });
    await db.insert(verificationTokens).values({
      userId: user.id,
      type: "email_verification",
      tokenHash: `t-${user.id}`,
      email: user.email,
      expiresAt: new Date(Date.now() + 86400000),
    });

    await del(app, getToken(app, user.id), { confirmUsername: user.username });

    const [session] = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(session.revokedAt).not.toBeNull();
    const [vt] = await db.select().from(verificationTokens).where(eq(verificationTokens.userId, user.id));
    expect(vt.usedAt).not.toBeNull();
  });

  // Casse : pas d'email de demande, ou pseudo saisi par l'utilisateur injecte dans le mail (R13), ou renvoi a chaque appel idempotent.
  it("envoie UN email de demande a l'adresse du compte, sans le pseudo, et pas de second sur un re-DELETE", async () => {
    const app = await buildApp();
    const user = await createLocalUser();
    await db.update(users).set({ username: "Zorglub42" }).where(eq(users.id, user.id));
    const token = getToken(app, user.id);

    await del(app, token, { password: PASSWORD });
    await drainBackgroundJobs();

    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(user.email);
    expect(mail.sent[0].text).not.toContain("Zorglub42");
    expect(mail.sent[0].text).toContain("/auth/login");

    await del(app, token, { password: PASSWORD }); // jeton revoque : 401, rien ne part
    await drainBackgroundJobs();
    expect(mail.sent).toHaveLength(1);
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import { hash } from "argon2";
import { eq, and, isNull } from "drizzle-orm";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { db, users, sessions, gdprRequests, verificationTokens } from "@nextquest/db";
import { registerJwt } from "../../../plugins/jwt.js";
import { registerCookie } from "../../../plugins/cookie.js";
import { registerErrorHandler } from "../../../lib/error-handler.js";
import { registerSwagger } from "../../../plugins/swagger.js";
import { drainBackgroundJobs } from "../../../lib/background.js";
import { setMailTransportForTests } from "../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../lib/mail/memory.transport.js";
import { authRoutes } from "../../auth/auth.routes.js";
import { accountDeletionRoutes } from "../account-deletion.routes.js";
import { softDeleteAccount } from "../account-deletion.service.js";
import { signAccessToken } from "../../../lib/access-token.js";

const PASSWORD = "Sup3r-Secret!";

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await registerCookie(app);
  await app.register(authRoutes, { prefix: "/api" });
  await app.register(accountDeletionRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

async function createUser() {
  const n = `${Date.now()}${Math.floor(Math.random() * 100000)}`;
  const [user] = await db
    .insert(users)
    .values({ email: `conc-${n}@test.com`, username: `conc${n}`, passwordHash: await hash(PASSWORD) })
    .returning();
  return user;
}

beforeEach(async () => {
  setMailTransportForTests(new MemoryMailTransport());
  await db.delete(verificationTokens);
  await db.delete(gdprRequests);
  await db.delete(sessions);
  await db.delete(users);
});

afterEach(async () => {
  await drainBackgroundJobs();
  setMailTransportForTests(null);
});

async function liveSessions(userId: string) {
  return db
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

describe("suppression de compte et sessions concurrentes", () => {
  // Casse : la suppression revoque AVANT de poser deleted_at (ou ne revoque pas) :
  // une session creee pendant qu'elle attend le verrou survit au compte supprime (defaut C).
  it("une session creee par un login en cours pendant la suppression est revoquee par celle-ci", async () => {
    const user = await createUser();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedSession = new Promise<void>((resolve) => (inserted = resolve));

    // Login "en vol" : il tient la ligne users en lecture partagee (comme createSession)
    // et n'a pas encore insere sa session quand la suppression demarre.
    const inFlightLogin = db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("share");
      await gate;
      await tx.insert(sessions).values({
        userId: user.id,
        refreshTokenHash: `inflight-${user.id}`,
        familyId: crypto.randomUUID(),
        expiresAt: new Date(Date.now() + 86400000),
      });
      inserted();
    });

    const deletion = softDeleteAccount(user.id); // bloquee par le FOR SHARE du login
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();
    await insertedSession;
    await inFlightLogin;
    await deletion;

    expect(await liveSessions(user.id)).toHaveLength(0);
  });

  // Casse : createSession ne recontrole pas deleted_at sous verrou (login apres la suppression).
  it("DELETE et login simultanes : aucune session active ne survit, quel que soit l'ordre", async () => {
    const app = await buildApp();
    for (let i = 0; i < 4; i++) {
      const user = await createUser();
      const token = signAccessToken(app, { id: user.id, role: "user" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await Promise.all([
        app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { email: user.email, password: PASSWORD },
        }),
        app.inject({
          method: "DELETE",
          url: "/api/users/me",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          payload: { password: PASSWORD },
        }),
      ]);
      expect((await userRowDeleted(user.id)) !== null).toBe(true);
      expect(await liveSessions(user.id)).toHaveLength(0);
    }
  });
});

async function userRowDeleted(id: string) {
  const [row] = await db.select({ d: users.deletedAt }).from(users).where(eq(users.id, id));
  return row?.d ?? null;
}

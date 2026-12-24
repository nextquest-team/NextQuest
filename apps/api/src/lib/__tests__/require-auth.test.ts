import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { registerJwt } from "../../plugins/jwt.js";
import { requireAuth } from "../guards.js";
import { signAccessToken } from "../access-token.js";
import { getRedis } from "../redis.js";
import { revokeAccessTokensBefore, revokedBeforeKey } from "../session-revocation.js";
import { RESTORE_TOKEN_PURPOSE } from "../../modules/auth/auth.schemas.js";

const USER_ID = "require-auth-test-user";

async function buildApp() {
  const app = Fastify();
  await registerJwt(app);
  app.get("/protected", { onRequest: [requireAuth] }, async () => ({ ok: true }));
  await app.ready();
  return app;
}

type App = Awaited<ReturnType<typeof buildApp>>;

function call(app: App, token: string) {
  return app.inject({
    method: "GET",
    url: "/protected",
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("requireAuth", () => {
  beforeEach(async () => {
    await getRedis().del(revokedBeforeKey(USER_ID));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await getRedis().del(revokedBeforeKey(USER_ID));
  });

  it("accepte un jeton d'acces valide", async () => {
    const app = await buildApp();
    const res = await call(app, signAccessToken(app, { id: USER_ID, role: "user" }));
    expect(res.statusCode).toBe(200);
  });

  // Casse attrapee : requireAuth qui accepterait tout jeton signe avec la cle (liste noire au lieu de liste blanche).
  it("refuse un jeton de restauration de compte", async () => {
    const app = await buildApp();
    const restore = app.jwt.sign({ sub: USER_ID, purpose: RESTORE_TOKEN_PURPOSE }, { expiresIn: "15m" });
    const res = await call(app, restore);
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe("Jeton invalide");
  });

  it("refuse un state Steam", async () => {
    const app = await buildApp();
    const state = app.jwt.sign({ sub: USER_ID, scope: "steam_link" }, { expiresIn: "10m" });
    const res = await call(app, state);
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe("Jeton invalide");
  });

  it("refuse un jeton sans typ", async () => {
    const app = await buildApp();
    const legacy = app.jwt.sign({ sub: USER_ID, role: "user", iatMs: Date.now() }, { expiresIn: "15m" });
    const res = await call(app, legacy);
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe("Jeton invalide");
  });

  it("refuse un jeton sans iatMs", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({ sub: USER_ID, role: "user", typ: "access" }, { expiresIn: "15m" });
    const res = await call(app, token);
    expect(res.statusCode).toBe(401);
  });

  // Casse attrapee : comparaison `<` au lieu de `<=`, ou en secondes au lieu de millisecondes.
  it("refuse un jeton emis avant ou a l'instant de la revocation, accepte un jeton posterieur", async () => {
    const app = await buildApp();
    const before = signAccessToken(app, { id: USER_ID, role: "user" });
    const revokedAt = Date.now() + 5;
    await revokeAccessTokensBefore(USER_ID, revokedAt);

    const refused = await call(app, before);
    expect(refused.statusCode).toBe(401);
    expect(refused.json().message).toBe("Session revoquee");

    vi.spyOn(Date, "now").mockReturnValue(revokedAt);
    const sameInstant = signAccessToken(app, { id: USER_ID, role: "user" });
    vi.mocked(Date.now).mockReturnValue(revokedAt + 1);
    const after = signAccessToken(app, { id: USER_ID, role: "user" });
    vi.restoreAllMocks();

    expect((await call(app, sameInstant)).statusCode).toBe(401);
    expect((await call(app, after)).statusCode).toBe(200);
  });

  it("la revocation d'un utilisateur ne touche pas un autre", async () => {
    const app = await buildApp();
    await revokeAccessTokensBefore(USER_ID, Date.now() + 60_000);
    const other = signAccessToken(app, { id: "require-auth-other-user", role: "user" });
    expect((await call(app, other)).statusCode).toBe(200);
  });

  // Casse attrapee : lecture Redis non bornee, qui bloquerait toute l'API quand Redis rame.
  it("accepte la requete en moins de 300 ms quand Redis ne repond pas", async () => {
    const app = await buildApp();
    const token = signAccessToken(app, { id: USER_ID, role: "user" });
    vi.spyOn(getRedis(), "get").mockImplementation((() => new Promise(() => undefined)) as never);

    const start = Date.now();
    const res = await call(app, token);
    expect(res.statusCode).toBe(200);
    expect(Date.now() - start).toBeLessThan(300);
  });

  it("accepte la requete quand Redis est en erreur", async () => {
    const app = await buildApp();
    const token = signAccessToken(app, { id: USER_ID, role: "user" });
    vi.spyOn(getRedis(), "get").mockRejectedValue(new Error("connexion perdue"));
    expect((await call(app, token)).statusCode).toBe(200);
  });
});

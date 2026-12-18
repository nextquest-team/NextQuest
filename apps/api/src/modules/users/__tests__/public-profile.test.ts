import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { eq } from "drizzle-orm";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { db, users, friendships } from "@nextquest/db";
import { registerJwt } from "../../../plugins/jwt.js";
import { registerErrorHandler } from "../../../lib/error-handler.js";
import { registerSwagger } from "../../../plugins/swagger.js";
import { publicProfileRoutes } from "../public-profile.routes.js";
import { canViewProfile, type ProfileRelation } from "../public-profile.service.js";
import { signAccessToken } from "../../../lib/access-token.js";

// PRO-01 : la visibilite choisie par le joueur s'applique quand un autre joueur
// lit son profil. Profil non visible = 404, comme un compte inexistant.

async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  await registerSwagger(app);
  await registerJwt(app);
  await app.register(publicProfileRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

let seq = 0;
async function createUser(visibility: "public" | "friends_only" | "private" = "public") {
  seq += 1;
  const [u] = await db
    .insert(users)
    .values({
      email: `profil${seq}@test.com`,
      username: `profil${seq}`,
      passwordHash: "x",
      visibility,
      bio: "Joueur de RPG",
      birthdate: "1990-05-04",
    })
    .returning({ id: users.id });
  return u.id;
}

async function read(app: Awaited<ReturnType<typeof buildApp>>, viewerId: string, ownerId: string) {
  return app.inject({
    method: "GET",
    url: `/api/users/${ownerId}`,
    headers: { authorization: `Bearer ${signAccessToken(app, { id: viewerId, role: "user" })}` },
  });
}

beforeEach(async () => {
  await db.delete(friendships);
  await db.delete(users);
});

describe("canViewProfile", () => {
  // Casses attrapees : une branche de la regle inversee ou oubliee.
  it.each<[string, "public" | "friends_only" | "private", ProfileRelation, boolean]>([
    ["public, inconnu", "public", "none", true],
    ["public, demande en attente", "public", "pending", true],
    ["public, bloque", "public", "blocked", false],
    ["amis, inconnu", "friends_only", "none", false],
    ["amis, demande en attente", "friends_only", "pending", false],
    ["amis, ami accepte", "friends_only", "accepted", true],
    ["prive, ami accepte", "private", "accepted", false],
  ])("%s -> %s", (_cas, visibility, relation, attendu) => {
    expect(canViewProfile({ viewerId: "a", ownerId: "b", visibility, relation })).toBe(attendu);
  });

  it("le proprietaire voit toujours son profil, meme prive", () => {
    expect(
      canViewProfile({ viewerId: "a", ownerId: "a", visibility: "private", relation: "none" }),
    ).toBe(true);
  });
});

describe("GET /api/users/:userId", () => {
  // Casses attrapees : fuite de l'email ou de la date de naissance, reponse
  // mise en cache alors qu'elle depend du lecteur.
  it("un profil public se lit sans donnee privee ni cache partage", async () => {
    const app = await buildApp();
    const owner = await createUser("public");
    const viewer = await createUser();
    const res = await read(app, viewer, owner);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const body = res.json();
    expect(body).toMatchObject({ id: owner, username: expect.any(String), bio: "Joueur de RPG" });
    expect(Object.keys(body).sort()).toEqual([
      "avatarUrl",
      "bio",
      "country",
      "displayName",
      "favoritePlatform",
      "id",
      "socialLinks",
      "username",
    ]);
  });

  // Casse attrapee : la visibilite ignoree, ou un 403 qui revele que le compte existe.
  it("un profil prive repond 404 aux autres, comme un compte inexistant", async () => {
    const app = await buildApp();
    const owner = await createUser("private");
    const viewer = await createUser();
    const prive = await read(app, viewer, owner);
    const inexistant = await read(app, viewer, "00000000-0000-4000-8000-000000000000");
    expect(prive.statusCode).toBe(404);
    expect(prive.body).toBe(inexistant.body);
    expect((await read(app, owner, owner)).statusCode).toBe(200);
  });

  // Casses attrapees : relation lue dans un seul sens, ou demande en attente
  // traitee comme une amitie.
  it("un profil amis s'ouvre a un ami accepte, dans un sens ou dans l'autre", async () => {
    const app = await buildApp();
    const owner = await createUser("friends_only");
    const ami = await createUser();
    const enAttente = await createUser();
    await db.insert(friendships).values([
      { userId: ami, friendId: owner, status: "accepted" },
      { userId: owner, friendId: enAttente, status: "pending" },
    ]);
    expect((await read(app, ami, owner)).statusCode).toBe(200);
    expect((await read(app, enAttente, owner)).statusCode).toBe(404);
  });

  // Casse attrapee : le blocage perd face a une amitie acceptee dans l'autre sens.
  it("un blocage ferme meme un profil public, et l'emporte sur une amitie", async () => {
    const app = await buildApp();
    const owner = await createUser("public");
    const bloque = await createUser();
    await db.insert(friendships).values([
      { userId: owner, friendId: bloque, status: "blocked" },
      { userId: bloque, friendId: owner, status: "accepted" },
    ]);
    expect((await read(app, bloque, owner)).statusCode).toBe(404);
  });

  // Casses attrapees : compte en cours de suppression encore expose, lecteur
  // supprime qui lit encore avec son jeton encore valide.
  it("404 pour un compte supprime, et pour un lecteur dont le compte est supprime", async () => {
    const app = await buildApp();
    const owner = await createUser("public");
    const viewer = await createUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, viewer));
    expect((await read(app, viewer, owner)).statusCode).toBe(404);
    const autre = await createUser();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, owner));
    expect((await read(app, autre, owner)).statusCode).toBe(404);
  });

  // Casse attrapee : un 404 sur un compte verrouille trahirait une attaque en cours.
  it("un compte verrouille apres des echecs de connexion reste visible", async () => {
    const app = await buildApp();
    const owner = await createUser("public");
    const viewer = await createUser();
    await db
      .update(users)
      .set({ lockedUntil: new Date(Date.now() + 3600_000) })
      .where(eq(users.id, owner));
    expect((await read(app, viewer, owner)).statusCode).toBe(200);
  });

  it("400 si l'identifiant n'est pas un uuid", async () => {
    const app = await buildApp();
    const viewer = await createUser();
    expect((await read(app, viewer, "pas-un-uuid")).statusCode).toBe(400);
  });
});

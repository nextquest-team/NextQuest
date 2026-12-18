import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { db, users, authProviders, sessions } from "@nextquest/db";
import { redis } from "../../../../lib/redis.js";
import { drainBackgroundJobs } from "../../../../lib/background.js";
import { setMailTransportForTests } from "../../../../lib/mail/mailer.js";
import { MemoryMailTransport } from "../../../../lib/mail/memory.transport.js";
import { eq } from "drizzle-orm";
import {
  findOrCreateUserFromOAuth,
  linkProviderToUser,
  unlinkProviderFromUser,
} from "../oauth.service.js";
import { softDeleteAccount } from "../../../users/account-deletion.service.js";

async function cleanup() {
  await db.delete(sessions);
  await db.delete(authProviders);
  await db.delete(users);
}

async function createTestUser(
  overrides: Partial<typeof users.$inferInsert> = {},
) {
  const [user] = await db
    .insert(users)
    .values({
      email: "test@example.com",
      username: "testuser",
      passwordHash: "$argon2id$placeholder",
      ...overrides,
    })
    .returning();
  return user!;
}

describe("findOrCreateUserFromOAuth", () => {
  beforeEach(cleanup);

  it("creates a new user when no match exists", async () => {
    const result = await findOrCreateUserFromOAuth({
      provider: "google",
      providerId: "google-123",
      email: "new@example.com",
      displayName: "New User",
      avatarUrl: "https://example.com/avatar.jpg",
      emailVerified: true,
    });

    expect(result.user.email).toBe("new@example.com");
    expect(result.user.username).toBeTruthy();
    expect(result.isNewUser).toBe(true);

    const [ap] = await db
      .select()
      .from(authProviders)
      .where(eq(authProviders.userId, result.user.id));
    expect(ap.provider).toBe("google");
    expect(ap.providerId).toBe("google-123");
  });

  it("logs in existing user when provider already linked", async () => {
    const user = await createTestUser({
      email: "existing@example.com",
      username: "existing",
    });
    await db.insert(authProviders).values({
      userId: user.id,
      provider: "google",
      providerId: "google-456",
      email: "existing@example.com",
    });

    const result = await findOrCreateUserFromOAuth({
      provider: "google",
      providerId: "google-456",
      email: "existing@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: true,
    });

    expect(result.user.id).toBe(user.id);
    expect(result.isNewUser).toBe(false);
  });

  it("links provider to existing user with same email", async () => {
    const user = await createTestUser({
      email: "same@example.com",
      username: "sameuser",
      emailVerified: true,
    });

    const result = await findOrCreateUserFromOAuth({
      provider: "google",
      providerId: "google-789",
      email: "same@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: true,
    });

    expect(result.user.id).toBe(user.id);
    expect(result.isNewUser).toBe(false);

    const [ap] = await db
      .select()
      .from(authProviders)
      .where(eq(authProviders.userId, user.id));
    expect(ap.provider).toBe("google");
  });

  it("signale un compte en grace quand le provider est deja lie", async () => {
    const user = await createTestUser({
      email: "linked-pending@example.com",
      username: "linkedpending",
    });
    await db.insert(authProviders).values({
      userId: user.id,
      provider: "google",
      providerId: "google-pending-1",
      email: "linked-pending@example.com",
    });
    await softDeleteAccount(user.id);

    const result = await findOrCreateUserFromOAuth({
      provider: "google",
      providerId: "google-pending-1",
      email: "linked-pending@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: true,
    });

    expect("pendingDeletion" in result).toBe(true);
    if ("pendingDeletion" in result) {
      expect(result.pendingDeletion.userId).toBe(user.id);
      expect(result.pendingDeletion.deletedAt).toBeInstanceOf(Date);
    }
  });

  it("signale un compte en grace via l'email meme sans provider lie (pas d'insert)", async () => {
    const user = await createTestUser({
      email: "email-pending@example.com",
      username: "emailpending",
      emailVerified: true,
    });
    await softDeleteAccount(user.id);

    const result = await findOrCreateUserFromOAuth({
      provider: "google",
      providerId: "google-pending-2",
      email: "email-pending@example.com",
      displayName: null,
      avatarUrl: null,
      emailVerified: true,
    });

    expect("pendingDeletion" in result).toBe(true);
    if ("pendingDeletion" in result) {
      expect(result.pendingDeletion.userId).toBe(user.id);
    }

    // Ni lien de provider, ni nouveau compte : la ligne existante reste seule.
    const providers = await db
      .select()
      .from(authProviders)
      .where(eq(authProviders.userId, user.id));
    expect(providers).toHaveLength(0);
    const matchingUsers = await db
      .select()
      .from(users)
      .where(eq(users.email, "email-pending@example.com"));
    expect(matchingUsers).toHaveLength(1);
  });

  it("grace expiree mais ligne pas encore purgee : cas limite accepte, l'INSERT collisionne en 23505", async () => {
    // Ni le lookup provider ni l'email ne matchent plus (les finders filtrent
    // sur la grace) : le flux tente de creer un nouveau compte, qui entre en
    // collision avec la ligne soft-deleted tant que le job de purge n'est pas
    // passe. Fenetre 0-30 jours documentee et acceptee -- voir oauth.routes.ts
    // (le callback attrape l'erreur et redirige oauth_failed).
    const user = await createTestUser({
      email: "expired-pending@example.com",
      username: "expiredpending",
    });
    await softDeleteAccount(user.id);
    await db
      .update(users)
      .set({ deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) })
      .where(eq(users.id, user.id));

    await expect(
      findOrCreateUserFromOAuth({
        provider: "google",
        providerId: "google-expired-1",
        email: "expired-pending@example.com",
        displayName: null,
        avatarUrl: null,
        emailVerified: true,
      }),
    ).rejects.toThrow();
  });

  it("un lien provider vers un compte hors grace ne reconnecte JAMAIS (symetrie avec le login mdp)", async () => {
    // Le lien auth_providers existe encore, mais le compte est soft-deleted
    // et la grace est expiree : le lookup provider ne doit pas rendre de
    // session. Le flux retombe sur le chemin email -> collision 23505, comme
    // le cas precedent. Sans le filtre isNull(deleted_at), ce test rendrait
    // un user connecte.
    const user = await createTestUser({
      email: "expired-linked@example.com",
      username: "expiredlinked",
    });
    await db.insert(authProviders).values({
      userId: user.id,
      provider: "google",
      providerId: "google-expired-linked-1",
    });
    await softDeleteAccount(user.id);
    await db
      .update(users)
      .set({ deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) })
      .where(eq(users.id, user.id));

    await expect(
      findOrCreateUserFromOAuth({
        provider: "google",
        providerId: "google-expired-linked-1",
        email: "expired-linked@example.com",
        displayName: null,
        avatarUrl: null,
        emailVerified: true,
      }),
    ).rejects.toThrow();
  });
});

// Profil de base des tests de verification : Google verifie, Microsoft jamais.
function profileOf(
  provider: "google" | "microsoft",
  email: string,
  providerId: string,
) {
  return {
    provider,
    providerId,
    email,
    displayName: null,
    avatarUrl: null,
    emailVerified: provider === "google",
  };
}

describe("findOrCreateUserFromOAuth : verification de l'email", () => {
  beforeEach(async () => {
    setMailTransportForTests(new MemoryMailTransport());
    await cleanup();
  });
  afterEach(async () => {
    await drainBackgroundJobs();
    setMailTransportForTests(null);
    const keys = await redis.keys("auth:revoked-before:*");
    if (keys.length > 0) await redis.del(...keys);
  });

  async function providersOf(userId: string) {
    return db.select().from(authProviders).where(eq(authProviders.userId, userId));
  }

  // Casse attrapee : liaison par email sans preuve cote fournisseur (nOAuth).
  it("Microsoft n'est jamais lie par email, meme si le compte local est verifie", async () => {
    const user = await createTestUser({ email: "ms@example.com", username: "msuser", emailVerified: true });

    const result = await findOrCreateUserFromOAuth(profileOf("microsoft", "ms@example.com", "ms-1"));

    expect(result).toEqual({ accountExists: true });
    expect(await providersOf(user.id)).toHaveLength(0);
  });

  // Casse attrapee : pre-detournement, un tiers inscrit l'email d'autrui sans le prouver.
  it("Google verifie n'est pas lie a un compte local NON verifie", async () => {
    const user = await createTestUser({ email: "unv@example.com", username: "unv", emailVerified: false });

    const result = await findOrCreateUserFromOAuth(profileOf("google", "unv@example.com", "g-unv"));

    expect(result).toEqual({ accountExists: true });
    expect(await providersOf(user.id)).toHaveLength(0);
  });

  it("Google verifie est lie a un compte local verifie", async () => {
    const user = await createTestUser({ email: "ok@example.com", username: "okuser", emailVerified: true });

    const result = await findOrCreateUserFromOAuth(profileOf("google", "ok@example.com", "g-ok"));

    expect("user" in result && result.user.id).toBe(user.id);
    expect(await providersOf(user.id)).toHaveLength(1);
  });

  // Casse attrapee (R1) : restore token remis a qui ne prouve pas l'email.
  it("Microsoft sur l'email d'un compte en grace verifie : accountExists, pas de pendingDeletion", async () => {
    const user = await createTestUser({ email: "gms@example.com", username: "gms", emailVerified: true });
    await softDeleteAccount(user.id);

    const result = await findOrCreateUserFromOAuth(profileOf("microsoft", "gms@example.com", "ms-g"));

    expect(result).toEqual({ accountExists: true });
  });

  it("Google verifie sur un compte en grace NON verifie : accountExists", async () => {
    const user = await createTestUser({ email: "gunv@example.com", username: "gunv", emailVerified: false });
    await softDeleteAccount(user.id);

    const result = await findOrCreateUserFromOAuth(profileOf("google", "gunv@example.com", "g-gunv"));

    expect(result).toEqual({ accountExists: true });
  });

  it("Google verifie sur un compte en grace verifie : pendingDeletion", async () => {
    const user = await createTestUser({ email: "gok@example.com", username: "gok", emailVerified: true });
    await softDeleteAccount(user.id);

    const result = await findOrCreateUserFromOAuth(profileOf("google", "gok@example.com", "g-gok"));

    expect("pendingDeletion" in result && result.pendingDeletion.userId).toBe(user.id);
  });

  it("un nouveau compte Microsoft est cree non verifie", async () => {
    const result = await findOrCreateUserFromOAuth(profileOf("microsoft", "newms@example.com", "ms-new"));

    expect("isNewUser" in result && result.isNewUser).toBe(true);
    const [row] = await db.select().from(users).where(eq(users.email, "newms@example.com"));
    expect(row!.emailVerified).toBe(false);
    expect(row!.emailVerifiedAt).toBeNull();
  });

  it("un nouveau compte Google verifie est cree verifie, avec sa date", async () => {
    await findOrCreateUserFromOAuth(profileOf("google", "newg@example.com", "g-new"));

    const [row] = await db.select().from(users).where(eq(users.email, "newg@example.com"));
    expect(row!.emailVerified).toBe(true);
    expect(row!.emailVerifiedAt).toBeInstanceOf(Date);
  });
});

describe("linkProviderToUser", () => {
  beforeEach(cleanup);

  it("links a new provider to an existing user", async () => {
    const user = await createTestUser();

    await linkProviderToUser(user.id, {
      provider: "microsoft",
      providerId: "ms-123",
      email: "test@outlook.com",
      avatarUrl: null,
    });

    const [ap] = await db
      .select()
      .from(authProviders)
      .where(eq(authProviders.userId, user.id));
    expect(ap.provider).toBe("microsoft");
  });

  it("throws if provider already linked to another user", async () => {
    const user1 = await createTestUser({
      email: "u1@test.com",
      username: "user1",
    });
    const user2 = await createTestUser({
      email: "u2@test.com",
      username: "user2",
    });

    await linkProviderToUser(user1.id, {
      provider: "google",
      providerId: "g-shared",
      email: "u1@test.com",
      avatarUrl: null,
    });

    await expect(
      linkProviderToUser(user2.id, {
        provider: "google",
        providerId: "g-shared",
        email: "u2@test.com",
        avatarUrl: null,
      }),
    ).rejects.toThrow("already linked");
  });
});

describe("unlinkProviderFromUser", () => {
  beforeEach(cleanup);

  it("unlinks a provider when user has a password", async () => {
    const user = await createTestUser();
    await db.insert(authProviders).values({
      userId: user.id,
      provider: "google",
      providerId: "g-111",
      email: "test@example.com",
    });

    await unlinkProviderFromUser(user.id, "google");

    const providers = await db
      .select()
      .from(authProviders)
      .where(eq(authProviders.userId, user.id));
    expect(providers).toHaveLength(0);
  });

  it("refuses to unlink if it is the only login method", async () => {
    const user = await createTestUser({ passwordHash: null });
    await db.insert(authProviders).values({
      userId: user.id,
      provider: "google",
      providerId: "g-222",
      email: "test@example.com",
    });

    await expect(unlinkProviderFromUser(user.id, "google")).rejects.toThrow(
      "only login method",
    );
  });

  it("allows unlink if user has another provider", async () => {
    const user = await createTestUser({ passwordHash: null });
    await db.insert(authProviders).values([
      {
        userId: user.id,
        provider: "google",
        providerId: "g-333",
        email: "t@test.com",
      },
      {
        userId: user.id,
        provider: "microsoft",
        providerId: "ms-333",
        email: "t@test.com",
      },
    ]);

    await unlinkProviderFromUser(user.id, "google");

    const providers = await db
      .select()
      .from(authProviders)
      .where(eq(authProviders.userId, user.id));
    expect(providers).toHaveLength(1);
    expect(providers[0].provider).toBe("microsoft");
  });
});

import { randomUUID } from "node:crypto";
import { db, users, authProviders } from "@nextquest/db";
import { eq, and, ne, isNull } from "drizzle-orm";
import type { OAuthUserProfile } from "./providers/types.js";
import {
  findPendingDeletionById,
  findPendingDeletionByEmail,
} from "../../users/account-deletion.service.js";

interface OAuthResult {
  user: {
    id: string;
    email: string;
    username: string;
    displayName: string | null;
    locale: string;
    role: string;
  };
  isNewUser: boolean;
}

// Resultat discriminant : un compte en grace de suppression ne doit jamais
// aboutir a une session (ni reconnexion silencieuse, ni creation en doublon).
// Le callback OAuth teste la presence de "pendingDeletion" pour rediriger
// vers le flux de restauration au lieu de connecter l'utilisateur.
interface OAuthPendingDeletionResult {
  pendingDeletion: { userId: string; deletedAt: Date };
}

// Un compte existe deja avec cet email mais on ne peut pas prouver que le
// profil OAuth en est le proprietaire (email non verifie d'un cote ou de
// l'autre) : ni liaison, ni restauration, ni session. Le web invite a se
// connecter par mot de passe ou a le reinitialiser.
interface OAuthAccountExistsResult {
  accountExists: true;
}

export type OAuthFindOrCreateResult =
  | OAuthResult
  | OAuthPendingDeletionResult
  | OAuthAccountExistsResult;

// Generates a unique username from email or displayName
function generateUsername(email: string, displayName: string | null): string {
  // Cas observe : Microsoft renvoie un displayName non-null mais qui ne contient
  // que des caracteres non-alphanumeriques (ex: ideogrammes, ponctuation seule).
  // Apres sanitization, ca donne une chaine vide -> fallback sur l'email.
  const fromDisplayName = displayName
    ?.toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const fromEmail = email.split("@")[0].replace(/[^a-z0-9]/g, "");
  const base = fromDisplayName || fromEmail;
  const truncated = base.slice(0, 24) || "user";
  const suffix = randomUUID().slice(0, 5);
  return `${truncated}_${suffix}`;
}

const USER_SELECT = {
  id: users.id,
  email: users.email,
  username: users.username,
  displayName: users.displayName,
  locale: users.locale,
  role: users.role,
};

// Meme selection + l'etat de verification, pour decider d'une liaison par email.
const USER_SELECT_WITH_VERIFIED = { ...USER_SELECT, emailVerified: users.emailVerified };

export async function findOrCreateUserFromOAuth(
  profile: OAuthUserProfile & { provider: string },
): Promise<OAuthFindOrCreateResult> {
  // 1. Is provider already linked?
  const [existingProvider] = await db
    .select({ userId: authProviders.userId })
    .from(authProviders)
    .where(
      and(
        eq(authProviders.provider, profile.provider),
        eq(authProviders.providerId, profile.providerId),
      ),
    )
    .limit(1);

  if (existingProvider) {
    // Le compte lie peut etre en grace de suppression (soft delete puis
    // tentative de reconnexion) : pas de session, on signale pour rediriger
    // vers la restauration.
    const pending = await findPendingDeletionById(existingProvider.userId);
    if (pending) {
      return { pendingDeletion: { userId: pending.id, deletedAt: pending.deletedAt! } };
    }

    // Un compte soft-deleted n'obtient JAMAIS de session, meme via un lien
    // provider encore present (grace expiree, purge pas encore passee) --
    // symetrie avec verifyCredentials qui repond 401. On laisse alors le flux
    // retomber sur le chemin email : collision 23505 -> oauth_failed, et
    // apres la purge le meme callback recreera un compte neuf.
    const [user] = await db
      .select(USER_SELECT)
      .from(users)
      .where(and(eq(users.id, existingProvider.userId), isNull(users.deletedAt)))
      .limit(1);
    if (user) {
      return { user, isNewUser: false };
    }
  }

  // 2. Does an active (non soft-deleted) account already exist with this email?
  const [existingUser] = await db
    .select(USER_SELECT_WITH_VERIFIED)
    .from(users)
    .where(and(eq(users.email, profile.email), isNull(users.deletedAt)))
    .limit(1);

  if (existingUser) {
    // Liaison automatique seulement si l'email est prouve des DEUX cotes :
    // sinon un tiers qui inscrit l'email d'autrui (ou un fournisseur qui
    // affirme un email non prouve) prendrait le compte au premier login OAuth.
    if (!(profile.emailVerified && existingUser.emailVerified)) {
      return { accountExists: true };
    }
    const user = {
      id: existingUser.id,
      email: existingUser.email,
      username: existingUser.username,
      displayName: existingUser.displayName,
      locale: existingUser.locale,
      role: existingUser.role,
    };
    await db.insert(authProviders).values({
      userId: existingUser.id,
      provider: profile.provider,
      providerId: profile.providerId,
      email: profile.email,
      avatarUrl: profile.avatarUrl,
    });
    return { user, isNewUser: false };
  }

  // 2bis. Pas de compte actif, mais l'email peut appartenir a un compte en
  // grace SANS provider lie (ex: inscription email/password puis suppression,
  // puis tentative OAuth avec le meme email). Sans ce check, l'etape 3
  // tenterait un INSERT qui entre en collision (23505) avec la ligne
  // soft-deleted -- on le detecte avant pour rediriger vers la restauration.
  const pendingByEmail = await findPendingDeletionByEmail(profile.email);
  if (pendingByEmail) {
    // Meme regle que la liaison : le jeton de restauration redonne la main sur
    // le compte, il n'est donc remis qu'a quelqu'un qui prouve l'email.
    const [pendingRow] = await db
      .select({ emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.id, pendingByEmail.id))
      .limit(1);
    if (!(profile.emailVerified && pendingRow?.emailVerified)) {
      return { accountExists: true };
    }
    return {
      pendingDeletion: { userId: pendingByEmail.id, deletedAt: pendingByEmail.deletedAt! },
    };
  }

  // 3. Create a new user
  const username = generateUsername(profile.email, profile.displayName);

  const [newUser] = await db
    .insert(users)
    .values({
      email: profile.email,
      username,
      passwordHash: null,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      // Verifie seulement si le fournisseur le garantit ; sinon le compte
      // valide son adresse par le lien envoye par email.
      emailVerified: profile.emailVerified,
      emailVerifiedAt: profile.emailVerified ? new Date() : null,
    })
    .returning(USER_SELECT);

  await db.insert(authProviders).values({
    userId: newUser!.id,
    provider: profile.provider,
    providerId: profile.providerId,
    email: profile.email,
    avatarUrl: profile.avatarUrl,
  });

  return { user: newUser!, isNewUser: true };
}

export async function linkProviderToUser(
  userId: string,
  profile: {
    provider: string;
    providerId: string;
    email: string;
    avatarUrl: string | null;
  },
): Promise<void> {
  const [existing] = await db
    .select({ userId: authProviders.userId })
    .from(authProviders)
    .where(
      and(
        eq(authProviders.provider, profile.provider),
        eq(authProviders.providerId, profile.providerId),
      ),
    )
    .limit(1);

  if (existing) {
    throw new Error(`This ${profile.provider} account is already linked to another user`);
  }

  try {
    await db.insert(authProviders).values({
      userId,
      provider: profile.provider,
      providerId: profile.providerId,
      email: profile.email,
      avatarUrl: profile.avatarUrl,
    });
  } catch (err: any) {
    const pgCode = err.code ?? err.cause?.code;
    if (pgCode === "23505") {
      throw new Error(`Provider ${profile.provider} is already linked to this account`);
    }
    throw err;
  }
}

export async function unlinkProviderFromUser(
  userId: string,
  provider: string,
): Promise<void> {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const otherProviders = await db
    .select({ id: authProviders.id })
    .from(authProviders)
    .where(and(eq(authProviders.userId, userId), ne(authProviders.provider, provider)));

  const hasPassword = user?.passwordHash !== null;
  const hasOtherProviders = otherProviders.length > 0;

  if (!hasPassword && !hasOtherProviders) {
    throw new Error("Cannot unlink: this is your only login method");
  }

  await db
    .delete(authProviders)
    .where(and(eq(authProviders.userId, userId), eq(authProviders.provider, provider)));
}

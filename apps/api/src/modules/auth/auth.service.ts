import { hash, verify } from "argon2";
import { randomUUID, createHash } from "node:crypto";
import { db, users, sessions } from "@nextquest/db";
import { eq, and, isNull, gt, sql } from "drizzle-orm";
import type { RegisterInput } from "./auth.schemas.js";
import { toUserDTO } from "../users/users.dto.js";

// Config Argon2id recommandee par OWASP
// memoryCost en KiB (64 Mo), timeCost = iterations, parallelism = threads
const ARGON2_OPTIONS = {
  type: 2 as const, // argon2id combine les resistances d'argon2i (side-channel) et argon2d (GPU)
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

// On stocke le hash SHA-256 des tokens, jamais le token brut
// Comme ca meme si la BDD fuite, les tokens sont inutilisables
function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Forme "legere" renvoyee a l'authentification (voir authUserSchema).
export interface AuthUser {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  locale: string;
  role: "user" | "admin";
  emailVerified: boolean;
  hasPassword: boolean;
}

type AuthUserRow = Pick<
  typeof users.$inferSelect,
  "id" | "email" | "username" | "displayName" | "locale" | "role" | "emailVerified" | "passwordHash"
>;

export function toAuthUser(row: AuthUserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.displayName,
    locale: row.locale,
    role: row.role,
    emailVerified: row.emailVerified,
    hasPassword: row.passwordHash !== null,
  };
}

export async function createUser(input: RegisterInput) {
  const passwordHash = await hash(input.password, ARGON2_OPTIONS);

  const [user] = await db
    .insert(users)
    .values({
      email: input.email,
      username: input.username,
      passwordHash,
      displayName: input.displayName ?? null,
      locale: input.locale ?? "fr",
    })
    .returning();

  return toAuthUser(user);
}

const MAX_FAILED_ATTEMPTS = 5;

// Verifie un mot de passe avec la mecanique anti-brute-force commune (login,
// confirmation de suppression) : refus si le compte est verrouille, compteur
// d'echecs incremente EN BASE (un seul UPDATE atomique : des essais paralleles
// ne peuvent pas se perdre un incrementation et contourner le verrou), verrou de
// 15 min au 5e echec, compteur remis a zero au succes.
export async function checkPasswordWithLockout(
  user: { id: string; passwordHash: string | null; lockedUntil: Date | null },
  password: string,
): Promise<boolean> {
  if (!user.passwordHash) return false;
  if (user.lockedUntil && user.lockedUntil > new Date()) return false;

  const valid = await verify(user.passwordHash, password);

  if (!valid) {
    await db
      .update(users)
      .set({
        failedLoginAttempts: sql`${users.failedLoginAttempts} + 1`,
        lockedUntil: sql`case when ${users.failedLoginAttempts} + 1 >= ${MAX_FAILED_ATTEMPTS}
          then now() + interval '15 minutes' else ${users.lockedUntil} end`,
      })
      .where(eq(users.id, user.id));
    return false;
  }

  await db
    .update(users)
    .set({ failedLoginAttempts: 0, lockedUntil: null })
    .where(and(eq(users.id, user.id), gt(users.failedLoginAttempts, 0)));
  return true;
}

// Renvoie aussi l'empreinte verifiee : createSession la recontrole sous verrou,
// pour qu'un mot de passe change entre-temps (reinitialisation) ne donne pas de session.
export async function verifyCredentials(
  email: string,
  password: string,
): Promise<(AuthUser & { passwordHash: string }) | null> {
  // On filtre les comptes supprimes (soft delete RGPD)
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.email, email), isNull(users.deletedAt)))
    .limit(1);

  if (!user || !user.passwordHash) return null;
  if (!(await checkPasswordWithLockout(user, password))) return null;

  return { ...toAuthUser(user), passwordHash: user.passwordHash };
}

function sessionRefused(): Error & { statusCode: number } {
  return Object.assign(new Error("Session refusee"), { statusCode: 401 });
}

// Cree une session en BDD avec le hash du refresh token
// Le familyId relie les tokens d'une meme chaine de rotation.
// La ligne users est lue FOR SHARE : une reinitialisation ou une suppression
// concurrente (UPDATE sur users) la fait attendre, puis on recontrole l'etat
// apres son commit. Sans ca, une session pourrait naitre d'un mot de passe ou
// d'un compte que l'autre transaction vient d'invalider.
export async function createSession(
  userId: string,
  deviceName?: string,
  ipAddress?: string,
  userAgent?: string,
  options: { expectedPasswordHash?: string } = {},
) {
  // Double UUID pour un token suffisamment long et imprevisible
  const refreshToken = randomUUID() + "-" + randomUUID();
  const refreshTokenHash = hashToken(refreshToken);
  const familyId = randomUUID();

  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ passwordHash: users.passwordHash, deletedAt: users.deletedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for("share");
    if (!owner || owner.deletedAt) throw sessionRefused();
    if (
      options.expectedPasswordHash !== undefined &&
      owner.passwordHash !== options.expectedPasswordHash
    ) {
      throw sessionRefused();
    }

    await tx.insert(sessions).values({
      userId,
      refreshTokenHash,
      familyId,
      generation: 1,
      deviceName,
      ipAddress,
      userAgent,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
  });

  // On renvoie le token brut au client, jamais le hash
  return refreshToken;
}

// Rotation : l'ancien refresh token est revoque, un nouveau est cree.
// Ordre des verrous : users (FOR SHARE) puis sessions, comme partout.
export async function rotateRefreshToken(oldRefreshToken: string) {
  const oldHash = hashToken(oldRefreshToken);

  return db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.refreshTokenHash, oldHash))
      .limit(1);

    if (!session) return null;

    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.id, session.userId))
      .for("share");
    // Compte supprime (ou en grace) : plus de rotation possible.
    if (!user || user.deletedAt) return null;

    if (session.revokedAt || session.expiresAt < new Date()) {
      // Jeton expire jamais revoque : on ferme la famille. (Le rejeu d'un jeton
      // deja revoque ne revoque rien : defaut connu, traite hors de ce chantier.)
      if (!session.revokedAt) {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(eq(sessions.familyId, session.familyId));
      }
      return null;
    }

    // Prise du jeton par UPDATE conditionnel : de deux refresh simultanes un
    // seul gagne. Le perdant recoit un simple refus, sans revoquer la famille
    // (une course legitime entre onglets ne doit pas deconnecter l'utilisateur).
    const claimed = await tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.id, session.id),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .returning({ id: sessions.id });
    if (claimed.length === 0) return null;

    // Nouveau token dans la meme famille, generation incrementee
    const newRefreshToken = randomUUID() + "-" + randomUUID();
    await tx.insert(sessions).values({
      userId: session.userId,
      refreshTokenHash: hashToken(newRefreshToken),
      familyId: session.familyId,
      generation: session.generation + 1,
      deviceName: session.deviceName,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });

    return { user: toAuthUser(user), refreshToken: newRefreshToken };
  });
}

export async function revokeSession(refreshToken: string) {
  const tokenHash = hashToken(refreshToken);
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(eq(sessions.refreshTokenHash, tokenHash));
}

type Executor = Pick<typeof db, "update">;

// Revoque les sessions encore actives d'un utilisateur. A appeler dans la
// transaction qui vient de modifier (ou de verrouiller) sa ligne users : c'est
// ce verrou qui fait attendre les creations et rotations concurrentes.
export async function revokeAllUserSessions(tx: Executor, userId: string) {
  await tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

// Recupere le profil complet pour un utilisateur authentifie sous forme de DTO public.
// Filtrage des champs sensibles centralise dans toUserDTO -- voir users.dto.ts.
export async function getUserById(userId: string) {
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);

  if (!user) return null;
  return toUserDTO(user);
}

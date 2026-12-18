import { hash } from "argon2";
import { createHash } from "node:crypto";
import { db, users, verificationTokens, authProviders } from "@nextquest/db";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { generateToken, hashToken } from "../../lib/tokens.js";
import { webLink } from "../../lib/web-links.js";
import { sendTemplate } from "../../lib/mail/mailer.js";
import { runInBackground } from "../../lib/background.js";
import { redis } from "../../lib/redis.js";
import { revokeAccessTokensBefore } from "../../lib/session-revocation.js";
import { accountPurgeGraceDays } from "../users/account-deletion.service.js";
import { revokeAllUserSessions } from "./auth.service.js";

// Jetons a usage unique envoyes par email : verification d'adresse et
// reinitialisation de mot de passe. Seule l'empreinte SHA-256 est stockee.
// Ordre des verrous, partout dans l'API : users -> verification_tokens -> sessions.

export type AccountTokenType = "email_verification" | "password_reset";

export const TOKEN_TTL_MS: Record<AccountTokenType, number> = {
  email_verification: 24 * 60 * 60 * 1000,
  password_reset: 30 * 60 * 1000,
};

// Memes parametres que l'inscription (OWASP, argon2id).
const ARGON2_OPTIONS = { type: 2 as const, memoryCost: 65536, timeCost: 3, parallelism: 4 };

// Au-dela de ce nombre de demandes par adresse et par heure, on n'envoie plus rien (en silence).
export const MAIL_REQUESTS_PER_HOUR = 3;

interface WarnLogger {
  warn(obj: unknown, msg?: string): void;
}

// Emet un jeton pour (utilisateur, type) en REMPLACANT le jeton actif s'il y en
// a un : un INSERT ... ON CONFLICT sur l'index unique partiel (used_at is null).
// L'ancien lien meurt sans verrou applicatif, meme si deux demandes arrivent en meme temps.
export async function issueToken(
  userId: string,
  type: AccountTokenType,
  email: string,
): Promise<string> {
  const token = generateToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS[type]);

  await db
    .insert(verificationTokens)
    .values({ userId, type, tokenHash, email, expiresAt })
    .onConflictDoUpdate({
      target: [verificationTokens.userId, verificationTokens.type],
      targetWhere: sql`${verificationTokens.usedAt} is null`,
      set: {
        tokenHash: sql`excluded.token_hash`,
        expiresAt: sql`excluded.expires_at`,
        email: sql`excluded.email`,
        createdAt: sql`now()`,
      },
    });

  return token;
}

// Compteur de demandes par adresse (tous types d'email confondus par `kind`).
// Cle sans email en clair. MULTI : INCR + EXPIRE NX, la fenetre court a partir
// de la premiere demande. Redis en panne : on laisse envoyer (et on journalise).
export async function mailRequestAllowed(
  kind: "verify" | "reset",
  email: string,
  log?: WarnLogger,
): Promise<boolean> {
  const key = `rl:mail:${kind}:${createHash("sha256").update(email.trim().toLowerCase()).digest("hex")}`;
  try {
    const results = await redis.multi().incr(key).expire(key, 3600, "NX").exec();
    const count = Number(results?.[0]?.[1]);
    if (!Number.isFinite(count)) return true;
    return count <= MAIL_REQUESTS_PER_HOUR;
  } catch (err) {
    log?.warn({ err }, "compteur de demandes d'email indisponible, envoi autorise");
    return true;
  }
}

// Emet et envoie le lien de verification. Pas de limite par adresse ici :
// appele a l'inscription, ou apres controle par requestEmailVerification.
export async function sendVerificationEmail(user: {
  id: string;
  email: string;
  locale: string;
}): Promise<void> {
  const token = await issueToken(user.id, "email_verification", user.email);
  await sendTemplate(
    "auth.verify-email",
    { to: user.email, locale: user.locale },
    { link: webLink("/auth/verify-email", { token }) },
  );
}

// Travail d'arriere-plan de POST /auth/verify-email/resend. Le handler ne fait
// aucune requete : rien dans le temps de reponse ne distingue une adresse connue.
export async function requestEmailVerification(email: string, log?: WarnLogger): Promise<void> {
  if (!(await mailRequestAllowed("verify", email, log))) return;
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      locale: users.locale,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(and(eq(users.email, email), isNull(users.deletedAt)))
    .limit(1);
  if (!user || user.emailVerified) return;
  await sendVerificationEmail(user);
}

// Une grace expiree (purge en retard) ne rouvre rien : meme horloge que la purge, celle de Postgres.
export const graceCutoffSql = () => sql`now() - make_interval(days => ${accountPurgeGraceDays()})`;

// Travail d'arriere-plan de POST /auth/forgot-password. Un compte en grace peut
// reinitialiser son mot de passe (sinon il ne pourrait plus se connecter pour se restaurer).
export async function requestPasswordReset(email: string, log?: WarnLogger): Promise<void> {
  if (!(await mailRequestAllowed("reset", email, log))) return;
  const [user] = await db
    .select({ id: users.id, email: users.email, locale: users.locale })
    .from(users)
    .where(
      and(
        eq(users.email, email),
        sql`(${users.deletedAt} is null or ${users.deletedAt} > ${graceCutoffSql()})`,
      ),
    )
    .limit(1);
  if (!user) return;
  const token = await issueToken(user.id, "password_reset", user.email);
  await sendTemplate(
    "auth.password-reset",
    { to: user.email, locale: user.locale },
    {
      link: webLink("/auth/reset-password", { token }),
      ttlMinutes: TOKEN_TTL_MS.password_reset / 60000,
    },
  );
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Etape (a) de la consommation : le jeton existe-t-il et est-il encore utilisable ?
// Sans verrou. Sert a ne payer argon2 (reset) que pour un jeton valide, et a
// connaitre l'utilisateur AVANT de verrouiller sa ligne (ordre users d'abord).
async function findUsableTokenOwner(hash: string, type: AccountTokenType): Promise<string | null> {
  const [row] = await db
    .select({ userId: verificationTokens.userId })
    .from(verificationTokens)
    .where(
      and(
        eq(verificationTokens.tokenHash, hash),
        eq(verificationTokens.type, type),
        isNull(verificationTokens.usedAt),
        gt(verificationTokens.expiresAt, sql`now()`),
      ),
    )
    .limit(1);
  return row?.userId ?? null;
}

interface Consumed {
  userId: string;
  email: string;
  emailVerified: boolean;
  locale: string;
}

// Etapes (b) et (c) : verrouille la ligne users, puis marque le jeton utilise par
// un UPDATE conditionnel. Deux consommations simultanees : la seconde attend le
// verrou users, voit used_at pose et ne trouve rien. Rien trouve = jeton invalide.
// L'effet suit dans la meme transaction : s'il echoue, le jeton reste valable.
async function consumeToken(
  tx: Tx,
  userId: string,
  hash: string,
  type: AccountTokenType,
): Promise<Consumed | null> {
  const [user] = await tx
    .select({
      email: users.email,
      emailVerified: users.emailVerified,
      locale: users.locale,
      // Verification : compte actif seulement. Reset : actif ou en grace non expiree.
      allowed:
        type === "email_verification"
          ? sql<boolean>`${users.deletedAt} is null`
          : sql<boolean>`(${users.deletedAt} is null or ${users.deletedAt} > ${graceCutoffSql()})`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  if (!user || !user.allowed) return null;

  const used = await tx
    .update(verificationTokens)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(verificationTokens.tokenHash, hash),
        eq(verificationTokens.type, type),
        eq(verificationTokens.userId, userId),
        isNull(verificationTokens.usedAt),
        gt(verificationTokens.expiresAt, sql`now()`),
        // Le lien doit avoir ete envoye a l'adresse actuelle du compte.
        eq(verificationTokens.email, user.email),
      ),
    )
    .returning({ id: verificationTokens.id });
  if (used.length === 0) return null;

  return { userId, email: user.email, emailVerified: user.emailVerified, locale: user.locale };
}

export async function invalidateActiveTokens(tx: Tx, userId: string, types: AccountTokenType[]) {
  for (const type of types) {
    await tx
      .update(verificationTokens)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(verificationTokens.userId, userId),
          eq(verificationTokens.type, type),
          isNull(verificationTokens.usedAt),
        ),
      );
  }
}

// POST /auth/verify-email : true si l'adresse est (ou vient d'etre) validee.
export async function verifyEmailWithToken(token: string): Promise<boolean> {
  const hash = hashToken(token);
  const userId = await findUsableTokenOwner(hash, "email_verification");
  if (!userId) return false;

  return db.transaction(async (tx) => {
    const consumed = await consumeToken(tx, userId, hash, "email_verification");
    if (!consumed) return false;
    await tx
      .update(users)
      .set({
        emailVerified: true,
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));
    await invalidateActiveTokens(tx, userId, ["email_verification"]);
    return true;
  });
}

// POST /auth/reset-password : true si le mot de passe a ete change.
export async function resetPasswordWithToken(
  token: string,
  newPassword: string,
  log?: WarnLogger,
): Promise<boolean> {
  const hashed = hashToken(token);
  // Jeton inconnu, expire ou utilise : on s'arrete avant argon2 (cout CPU
  // gratuit pour un attaquant sinon).
  const userId = await findUsableTokenOwner(hashed, "password_reset");
  if (!userId) return false;

  // Calcule avant la transaction : pas de verrou tenu pendant ~100 ms.
  const passwordHash = await hash(newPassword, ARGON2_OPTIONS);

  const consumed = await db.transaction(async (tx) => {
    const c = await consumeToken(tx, userId, hashed, "password_reset");
    if (!c) return null;

    await tx
      .update(users)
      .set({
        passwordHash,
        failedLoginAttempts: 0,
        lockedUntil: null,
        // Recevoir le lien prouve la possession de la boite.
        emailVerified: true,
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    // Compte jamais verifie : les liens OAuth ont pu etre poses sans preuve de
    // l'adresse (pre-detournement). Le proprietaire se relie au prochain login.
    if (!c.emailVerified) {
      await tx.delete(authProviders).where(eq(authProviders.userId, userId));
    }

    await invalidateActiveTokens(tx, userId, ["password_reset", "email_verification"]);
    await revokeAllUserSessions(tx, userId);
    return c;
  });
  if (!consumed) return false;

  // Apres le commit seulement : revoquer avant pourrait couper des jetons si la transaction echouait.
  await revokeAccessTokensBefore(userId, Date.now(), log);

  // Previent le proprietaire : si ce n'etait pas lui, le lien l'envoie reinitialiser.
  runInBackground("auth.password-changed", () =>
    sendTemplate(
      "auth.password-changed",
      { to: consumed.email, locale: consumed.locale },
      { resetLink: webLink("/auth/forgot-password") },
    ),
  );
  return true;
}

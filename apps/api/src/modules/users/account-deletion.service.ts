import { db, users, gdprRequests } from "@nextquest/db";
import { and, eq, gt, isNotNull, isNull, inArray, sql } from "drizzle-orm";
import { runInBackground } from "../../lib/background.js";
import { sendTemplate } from "../../lib/mail/mailer.js";
import { revokeAccessTokensBefore } from "../../lib/session-revocation.js";
import { webLink } from "../../lib/web-links.js";
import { checkPasswordWithLockout, revokeAllUserSessions } from "../auth/auth.service.js";
import { graceCutoffSql, invalidateActiveTokens } from "../auth/account-tokens.service.js";
import { RESTORE_TOKEN_PURPOSE } from "../auth/auth.schemas.js";

// Grace lue a l'appel (pas a l'import) : les tests la font varier, et un
// changement d'env ne doit pas exiger un redemarrage pour la purge.
export function accountPurgeGraceDays(): number {
  // Chaine vide traitee comme absente : Number("") vaudrait 0 et raccourcirait
  // silencieusement la grace a zero jour.
  const rawStr = process.env.ACCOUNT_PURGE_GRACE_DAYS;
  if (!rawStr) return 30;
  const raw = Number(rawStr);
  return Number.isInteger(raw) && raw >= 0 ? raw : 30;
}

export function purgeAfterOf(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + accountPurgeGraceDays() * 24 * 60 * 60 * 1000);
}

interface WarnLogger {
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

// Jeton de restauration : 15 min, porte la date EXACTE de la suppression qu'il
// annule (deletedAtMs) et son instant d'emission (iatMs, compare a la cle de
// revocation). Un jeton emis pendant une grace ne peut ainsi pas annuler une
// suppression ulterieure, ni survivre a une reinitialisation de mot de passe.
export function signRestoreToken(
  app: { jwt: { sign(payload: object, options?: { expiresIn?: string }): string } },
  userId: string,
  deletedAt: Date,
): string {
  return app.jwt.sign(
    {
      sub: userId,
      purpose: RESTORE_TOKEN_PURPOSE,
      deletedAtMs: deletedAt.getTime(),
      iatMs: Date.now(),
    },
    { expiresIn: "15m" },
  );
}

// Soft delete transactionnel : le compte devient invisible (guards deleted_at
// existants), toutes les sessions et les liens de validation d'email tombent,
// la demande RGPD trace l'evenement. Ordre des verrous : users d'abord (l'UPDATE
// conditionnel), puis verification_tokens, puis sessions. Apres le commit : les
// jetons d'acces deja emis sont coupes (cle Redis) et l'email de demande part en
// arriere-plan. Idempotent : re-supprimer un compte deja en grace renvoie le
// meme purgeAfter sans dupliquer la demande gdpr ni renvoyer d'email.
export async function softDeleteAccount(
  userId: string,
  log?: WarnLogger,
): Promise<{ deletedAt: Date; purgeAfter: Date }> {
  const outcome = await db.transaction(async (tx) => {
    const deletedAt = new Date();
    // UPDATE conditionnel atomique (meme pattern que restoreAccount) : sous
    // READ COMMITTED, deux appels concurrents ne peuvent pas tous deux passer
    // le WHERE deleted_at IS NULL : un seul insere la demande gdpr, l'autre
    // relit l'etat pose et renvoie le meme purgeAfter.
    const [claimed] = await tx
      .update(users)
      .set({ deletedAt, updatedAt: deletedAt })
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .returning({ id: users.id, email: users.email, locale: users.locale });

    if (!claimed) {
      const [existing] = await tx
        .select({ deletedAt: users.deletedAt })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!existing?.deletedAt) throw new Error(`User ${userId} introuvable`);
      return { fresh: false as const, deletedAt: existing.deletedAt };
    }

    // Un lien de validation d'email ne doit pas survivre a la suppression.
    await invalidateActiveTokens(tx, userId, ["email_verification"]);
    await revokeAllUserSessions(tx, userId);
    const purgeAfter = purgeAfterOf(deletedAt);
    await tx.insert(gdprRequests).values({
      userId,
      type: "erasure",
      status: "pending",
      notes: `Suppression self-service, purge prevue apres ${purgeAfter.toISOString()}`,
    });
    return { fresh: true as const, deletedAt, email: claimed.email, locale: claimed.locale };
  });

  const purgeAfter = purgeAfterOf(outcome.deletedAt);
  if (outcome.fresh) {
    // Apres le commit seulement : si la transaction echoue, rien n'est coupe.
    await revokeAccessTokensBefore(userId, Date.now(), log);
    const { email, locale } = outcome;
    runInBackground(
      "account.deletion-requested",
      () =>
        sendTemplate(
          "account.deletion-requested",
          { to: email, locale },
          { purgeAfter, loginLink: webLink("/auth/login") },
        ),
      log,
    );
  }
  return { deletedAt: outcome.deletedAt, purgeAfter };
}

// Compte soft-deleted dont la grace court encore, par email. Sert au login
// pour proposer la restauration (jamais expose sans mot de passe valide).
// Le seuil est calcule par Postgres : une seule horloge pour la purge, la
// restauration et ces lectures.
export async function findPendingDeletionByEmail(email: string) {
  const [user] = await db
    .select({
      id: users.id,
      passwordHash: users.passwordHash,
      deletedAt: users.deletedAt,
      failedLoginAttempts: users.failedLoginAttempts,
      lockedUntil: users.lockedUntil,
    })
    .from(users)
    .where(
      and(eq(users.email, email), isNotNull(users.deletedAt), gt(users.deletedAt, graceCutoffSql())),
    )
    .limit(1);
  return user ?? null;
}

// Verifie les credentials d'un compte en grace avec la MEME mecanique
// anti-brute-force que le login (checkPasswordWithLockout) : un compte en grace
// permet la prise de controle via la restauration, il ne doit pas etre moins
// protege qu'un compte actif.
export async function verifyPendingDeletionCredentials(
  email: string,
  password: string,
): Promise<{ id: string; deletedAt: Date } | null> {
  const pending = await findPendingDeletionByEmail(email);
  if (!pending?.passwordHash || !pending.deletedAt) return null;
  if (!(await checkPasswordWithLockout(pending, password))) return null;
  return { id: pending.id, deletedAt: pending.deletedAt };
}

// Variante par id (parcours OAuth : on connait deja le user).
export async function findPendingDeletionById(userId: string) {
  const [user] = await db
    .select({ id: users.id, deletedAt: users.deletedAt })
    .from(users)
    .where(
      and(eq(users.id, userId), isNotNull(users.deletedAt), gt(users.deletedAt, graceCutoffSql())),
    )
    .limit(1);
  return user ?? null;
}

// Annule le soft delete pendant la grace. "gone" couvre les cas fermes : compte
// actif (deja restaure), grace expiree, compte purge, ou suppression differente
// de celle que le jeton annulait (deletedAtMs ne correspond pas a la ligne).
// Le UPDATE attend le verrou de ligne d'une purge concurrente, puis ne trouve
// plus rien : exactement un gagnant.
export async function restoreAccount(
  userId: string,
  deletedAtMs: number,
): Promise<"restored" | "gone"> {
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(users.id, userId),
          isNotNull(users.deletedAt),
          gt(users.deletedAt, graceCutoffSql()),
          // Egalite stricte a la milliseconde, calculee en numerique exact.
          sql`(extract(epoch from ${users.deletedAt}) * 1000)::bigint = ${deletedAtMs}`,
        ),
      )
      .returning({ id: users.id });
    if (!updated) return "gone";

    const open = await tx
      .select({ id: gdprRequests.id })
      .from(gdprRequests)
      .where(
        and(
          eq(gdprRequests.userId, userId),
          eq(gdprRequests.type, "erasure"),
          inArray(gdprRequests.status, ["pending", "processing"]),
        ),
      );
    if (open.length) {
      await tx
        .update(gdprRequests)
        .set({
          status: "rejected",
          notes: "Restaure par l'utilisateur pendant la grace",
          processedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(inArray(gdprRequests.id, open.map((r) => r.id)));
    }
    return "restored";
  });
}

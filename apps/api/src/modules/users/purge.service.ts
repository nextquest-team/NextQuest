import type { FastifyBaseLogger } from "fastify";
import { db, users, gdprRequests, games, auditLogs } from "@nextquest/db";
import { and, eq, isNotNull, inArray, sql } from "drizzle-orm";
import { purgeUserStorage } from "../../lib/storage.js";
import { runInBackground } from "../../lib/background.js";
import { sendTemplate } from "../../lib/mail/mailer.js";
import { graceCutoffSql } from "../auth/account-tokens.service.js";

export type PurgeSummary = { purged: number; skipped: number };

type PurgeOutcome = "purged" | "skipped" | "ignored";

// Hard delete RGPD d'UN compte, dans une seule transaction. La ligne users est
// verrouillee FOR UPDATE avec le seuil de grace recalcule par Postgres : une
// restauration concurrente (meme verrou de ligne) gagne ou perd franchement. Si
// elle gagne, le WHERE ne trouve plus la ligne et on passe ("ignored") ; si la
// purge gagne, la restauration attend puis recoit 410. Ordre impose : le bucket
// d'abord (la cascade Postgres ne l'atteint pas ; un echec annule tout et le
// compte sera retente), la trace gdpr ensuite (le DELETE la passerait en user_id
// null avant qu'on la retrouve), les jeux custom (donnee personnelle, leur
// createur passerait sinon a NULL), les traces reseau de l'audit, puis
// DELETE FROM users : les cascades BDD font le reste.
async function purgeOneAccount(
  id: string,
  log?: FastifyBaseLogger,
): Promise<{ outcome: PurgeOutcome; email?: string; locale?: string }> {
  try {
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(
          and(
            eq(users.id, id),
            isNotNull(users.deletedAt),
            sql`${users.deletedAt} < ${graceCutoffSql()}`,
          ),
        )
        .for("update");
      if (!row) return null;

      await purgeUserStorage(id);
      await tx
        .update(gdprRequests)
        .set({ status: "completed", processedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(gdprRequests.userId, id),
            eq(gdprRequests.type, "erasure"),
            inArray(gdprRequests.status, ["pending", "processing"]),
          ),
        );
      await tx.delete(games).where(and(eq(games.isCustom, true), eq(games.createdBy, id)));
      // Table inutilisee aujourd'hui : garde-fou pour qu'une future trace d'audit
      // ne garde pas d'adresse IP apres l'effacement (le user_id passe a NULL).
      await tx
        .update(auditLogs)
        .set({ ipAddress: null, userAgent: null })
        .where(eq(auditLogs.userId, id));
      await tx.delete(users).where(eq(users.id, id));
      return row;
    });
    if (!result) return { outcome: "ignored" };
    return { outcome: "purged", email: result.email, locale: result.locale };
  } catch (err) {
    // Storage injoignable (ou autre echec) : rollback, on ne purge PAS la BDD
    // sans le bucket. Le compte reste en grace prolongee et sera retente au
    // prochain run quotidien.
    log?.warn({ err, userId: id }, "purge comptes : echec, compte saute");
    return { outcome: "skipped" };
  }
}

export async function purgeExpiredAccounts(log?: FastifyBaseLogger): Promise<PurgeSummary> {
  const expired = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.deletedAt), sql`${users.deletedAt} < ${graceCutoffSql()}`));

  let purged = 0;
  let skipped = 0;
  for (const { id } of expired) {
    const { outcome, email, locale } = await purgeOneAccount(id, log);
    if (outcome === "skipped") skipped++;
    if (outcome !== "purged" || !email) continue;
    purged++;
    // Apres le commit : un echec d'envoi est journalise et ne remet rien en cause.
    runInBackground(
      "account.deleted",
      () => sendTemplate("account.deleted", { to: email, locale }, {}),
      log,
    );
  }
  return { purged, skipped };
}

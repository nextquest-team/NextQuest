import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { db, users } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { softDeleteAccount } from "./account-deletion.service.js";
import {
  deleteAccountSchema,
  deletionResultSchema,
  invalidConfirmationSchema,
} from "../auth/auth.schemas.js";
import { checkPasswordWithLockout } from "../auth/auth.service.js";
import { requireAuth, userIdOf } from "../../lib/guards.js";
import { errorResponses } from "../../lib/openapi.js";

export async function accountDeletionRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.delete(
    "/users/me",
    {
      onRequest: [requireAuth],
      // Action rare et sensible : limite serree, le filet global ne suffit pas.
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        tags: ["Users"],
        operationId: "deleteMyAccount",
        summary: "Suppression du compte (grace de 30 jours)",
        description:
          "Place le compte en attente de suppression : sessions et jetons d'acces revoques, compte invisible, email de confirmation, purge definitive apres la grace (ACCOUNT_PURGE_GRACE_DAYS). Compte avec mot de passe : `password` requis (meme compteur d'echecs et meme verrou de 15 min que le login). Compte sans mot de passe : `confirmUsername` doit egaler le pseudo. Toute confirmation refusee renvoie 403 invalidConfirmation. Restauration possible via le login puis POST /auth/restore. Idempotent.",
        security: [{ bearerAuth: [] }],
        body: deleteAccountSchema,
        response: {
          200: deletionResultSchema,
          403: invalidConfirmationSchema,
          ...errorResponses(400, 401, 429),
        },
      },
    },
    async (request, reply) => {
      const userId = userIdOf(request);
      const [user] = await db
        .select({
          id: users.id,
          username: users.username,
          passwordHash: users.passwordHash,
          lockedUntil: users.lockedUntil,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!user) {
        return reply.code(401).send({ error: "Utilisateur introuvable" });
      }

      // Re-confirmation : un jeton vole ne suffit pas. Compte local : mot de
      // passe, avec le compteur d'echecs du login. Compte sans mot de passe :
      // le pseudo recopie. Ce n'est pas une re-authentification (limite assumee) ;
      // la securite vient de l'email de demande et de la grace.
      const body = request.body;
      const confirmed = user.passwordHash
        ? typeof body?.password === "string" && (await checkPasswordWithLockout(user, body.password))
        : typeof body?.confirmUsername === "string" && body.confirmUsername === user.username;
      if (!confirmed) {
        return reply.code(403).send({ error: "invalidConfirmation" as const });
      }

      const result = await softDeleteAccount(userId, request.log);
      return reply.send({
        deletedAt: result.deletedAt.toISOString(),
        purgeAfter: result.purgeAfter.toISOString(),
      });
    },
  );
}

import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { db, services, connectedServices, userGames, externalAchievements } from "@nextquest/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { requireAuth, userIdOf } from "../../../lib/guards.js";
import { errorResponses } from "../../../lib/openapi.js";
import { enqueuePlatformSync } from "../../../lib/jobs/queues.js";
import {
  platformServicesListSchema,
  platformCodeParamsSchema,
  syncQueuedSchema,
  userGameIdParamsSchema,
  gameAchievementsSchema,
} from "./platforms.schemas.js";

export async function platformServicesRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // GET /platforms existe deja (referentiel des plateformes de jeu) : la liste
  // des services de bibliotheque vit donc sous /platforms/services.
  r.get(
    "/platforms/services",
    {
      onRequest: [requireAuth],
      schema: {
        tags: ["Platforms"],
        operationId: "listPlatformServices",
        summary: "Lister les services de plateformes et leur etat de liaison",
        description:
          "Renvoie chaque service (Steam, PSN...) avec, pour l'utilisateur connecte, s'il y est lie, son pseudo et la date de derniere synchronisation.",
        security: [{ bearerAuth: [] }],
        response: {
          200: platformServicesListSchema,
          ...errorResponses(401),
        },
      },
    },
    async (request) => {
      const userId = userIdOf(request);
      const rows = await db
        .select({
          code: services.code,
          name: services.name,
          apiAvailable: services.apiAvailable,
          connectionId: connectedServices.id,
          externalUsername: connectedServices.externalUsername,
          lastSyncedAt: connectedServices.lastSyncedAt,
          lastSyncStatus: connectedServices.lastSyncStatus,
          lastSyncError: connectedServices.lastSyncError,
          lastSyncAttemptAt: connectedServices.lastSyncAttemptAt,
        })
        .from(services)
        .leftJoin(
          connectedServices,
          and(
            eq(connectedServices.serviceId, services.id),
            eq(connectedServices.userId, userId),
          ),
        )
        .orderBy(asc(services.name));

      return {
        items: rows.map((row) => ({
          code: row.code,
          name: row.name,
          apiAvailable: row.apiAvailable,
          linked: row.connectionId !== null,
          externalUsername: row.externalUsername,
          lastSyncedAt: row.lastSyncedAt,
          lastSyncStatus: row.lastSyncStatus,
          lastSyncError: row.lastSyncError,
          lastSyncAttemptAt: row.lastSyncAttemptAt,
        })),
      };
    },
  );

  // Synchronisation a la demande : mise en file, le resultat se lit ensuite dans
  // GET /platforms/services (statut, date, message d'echec).
  r.post(
    "/platforms/:code/sync",
    {
      onRequest: [requireAuth],
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: {
        tags: ["Platforms"],
        operationId: "syncPlatform",
        summary: "Lancer la synchronisation d'une plateforme liee",
        description:
          "Met en file la synchronisation de la bibliotheque (et des succes) du compte lie. Repond 202 tout de suite ; l'etat se lit dans la liste des services.",
        security: [{ bearerAuth: [] }],
        params: platformCodeParamsSchema,
        response: {
          202: syncQueuedSchema,
          ...errorResponses(401, 404, 409, 429, 503),
        },
      },
    },
    async (request, reply) => {
      const userId = userIdOf(request);
      const [service] = await db
        .select({ id: services.id })
        .from(services)
        .where(eq(services.code, request.params.code))
        .limit(1);
      if (!service) {
        return reply.code(404).send({ error: "Plateforme inconnue" });
      }
      const [conn] = await db
        .select({ id: connectedServices.id })
        .from(connectedServices)
        .where(
          and(
            eq(connectedServices.userId, userId),
            eq(connectedServices.serviceId, service.id),
          ),
        )
        .limit(1);
      if (!conn) {
        return reply.code(409).send({ error: "Aucun compte lie pour cette plateforme" });
      }
      try {
        await enqueuePlatformSync([conn.id]);
      } catch (err) {
        request.log.error({ err }, "Enfilement de la synchro echoue");
        return reply.code(503).send({ error: "File de taches indisponible, reessaie plus tard" });
      }
      return reply.code(202).send({ queued: true as const });
    },
  );

  // Succes d'un jeu de la collection. Declaree ici pour ne pas toucher au module
  // collection. Une ligne absente ou d'un autre utilisateur donne le meme 404.
  r.get(
    "/collection/:userGameId/achievements",
    {
      onRequest: [requireAuth],
      schema: {
        tags: ["Collection"],
        operationId: "getGameAchievements",
        summary: "Succes et trophees d'un jeu de la collection",
        description:
          "Renvoie les succes synchronises du jeu, debloques d'abord (date decroissante) puis verrouilles. `syncedAt` nul = succes pas encore synchronises ; `total` a 0 avec `syncedAt` = jeu sans succes.",
        security: [{ bearerAuth: [] }],
        params: userGameIdParamsSchema,
        response: {
          200: gameAchievementsSchema,
          ...errorResponses(400, 401, 404),
        },
      },
    },
    async (request, reply) => {
      const userId = userIdOf(request);
      const { userGameId } = request.params;
      const [game] = await db
        .select({ syncedAt: userGames.achievementsSyncedAt })
        .from(userGames)
        .where(and(eq(userGames.id, userGameId), eq(userGames.userId, userId)))
        .limit(1);
      if (!game) {
        return reply.code(404).send({ error: "Jeu introuvable dans ta collection" });
      }
      const rows = await db
        .select()
        .from(externalAchievements)
        .where(eq(externalAchievements.userGameId, userGameId))
        .orderBy(
          desc(externalAchievements.unlocked),
          sql`${externalAchievements.unlockedAt} DESC NULLS LAST`,
          asc(externalAchievements.name),
        );
      return {
        syncedAt: game.syncedAt,
        unlocked: rows.filter((a) => a.unlocked).length,
        total: rows.length,
        achievements: rows.map((a) => ({
          externalId: a.externalId,
          name: a.name,
          description: a.description,
          iconUrl: a.iconUrl,
          unlocked: a.unlocked,
          unlockedAt: a.unlockedAt,
          rarity: a.rarity === null ? null : Number(a.rarity),
        })),
      };
    },
  );
}

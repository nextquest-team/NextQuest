import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { db, services, connectedServices } from "@nextquest/db";
import { and, asc, eq } from "drizzle-orm";
import { requireAuth, userIdOf } from "../../../lib/guards.js";
import { errorResponses } from "../../../lib/openapi.js";
import { platformServicesListSchema } from "./platforms.schemas.js";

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
        })),
      };
    },
  );
}

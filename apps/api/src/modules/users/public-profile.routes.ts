import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { requireAuth, userIdOf } from "../../lib/guards.js";
import { errorResponses } from "../../lib/openapi.js";
import { publicProfileSchema, publicProfileParamsSchema } from "./public-profile.dto.js";
import { getPublicProfile } from "./public-profile.service.js";

export async function publicProfileRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // Profil d'un autre joueur, filtre par la visibilite qu'il a choisie (PRO-01).
  // /users/me (route statique) reste prioritaire sur ce parametre.
  r.get(
    "/users/:userId",
    {
      onRequest: [requireAuth],
      schema: {
        tags: ["Users"],
        operationId: "getPublicProfile",
        summary: "Profil d'un joueur, selon la visibilite qu'il a choisie",
        description:
          "Renvoie le profil d'un joueur (pseudo, nom affiche, avatar, bio, pays, plateforme favorite, liens), jamais son email ni sa date de naissance. Visibilite : public = tout joueur connecte ; friends_only = le proprietaire et ses amis acceptes ; private = le proprietaire seul. Un blocage dans un sens ou dans l'autre ferme le profil. Compte inexistant, supprime ou profil non visible : meme 404.",
        security: [{ bearerAuth: [] }],
        params: publicProfileParamsSchema,
        response: {
          200: publicProfileSchema,
          ...errorResponses(400, 401, 404),
        },
      },
    },
    async (request, reply) => {
      // La reponse depend du lecteur : aucun cache partage ne doit la garder.
      reply.header("Cache-Control", "private, no-store");
      const profile = await getPublicProfile(userIdOf(request), request.params.userId);
      if (!profile) return reply.code(404).send({ error: "Profil introuvable" });
      return profile;
    },
  );
}

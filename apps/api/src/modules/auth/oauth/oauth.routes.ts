import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  getProviderConfig,
  buildAuthorizationUrl,
  buildCallbackUrl,
} from "./oauth.config.js";
import { googleProvider } from "./providers/google.js";
import { microsoftProvider } from "./providers/microsoft.js";
import {
  findOrCreateUserFromOAuth,
  unlinkProviderFromUser,
} from "./oauth.service.js";
import { createSession } from "../auth.service.js";
import type { OAuthProvider } from "./providers/types.js";
import { oauthAuthorizationUrlSchema, oauthBadRequestSchema } from "./oauth.schemas.js";
import { db, users } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { signRestoreToken } from "../../users/account-deletion.service.js";
import { errorResponses, noContentSchema } from "../../../lib/openapi.js";
import { signAccessToken } from "../../../lib/access-token.js";
import { requireAuth } from "../../../lib/guards.js";
import { webAppUrl } from "../../../lib/web-links.js";


const STATE_COOKIE = "oauth_state";
const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/auth/oauth",
  maxAge: 300, // 5 minutes
};

const REFRESH_COOKIE = "refresh_token";
const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/api/auth",
  maxAge: 30 * 24 * 60 * 60,
};

const providers: Record<string, OAuthProvider> = {
  google: googleProvider,
  microsoft: microsoftProvider,
};

// Toutes les sorties du callback (succes comme erreur) atterrissent sur la meme
// page du web, qui relaie le resultat a la fenetre ouvrante. Jamais la racine :
// la page callback est la seule a savoir transmettre error et restore_token.
function callbackRedirect(params: Record<string, string>): string {
  const url = new URL(`${webAppUrl()}/auth/callback`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

const providerParamSchema = z.object({
  provider: z.enum(["google", "microsoft"]),
});

export async function oauthRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // Initiation : renvoie l'URL d'autorisation du provider
  r.get("/oauth/:provider", {
    // Anti-spam : un user legitime initie un flow OAuth rarement.
    // 30/min couvre les retries reseau et tabs multiples.
    // config.rateLimit et non preHandler: app.rateLimit() : avec le plugin
    // enregistre en global, la forme preHandler est ignoree.
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      tags: ["OAuth"],
      operationId: "startOAuth",
      summary: "Demarrer un flow OAuth",
      description:
        "Renvoie l'URL d'autorisation du provider (google, microsoft) que le front utilise pour rediriger l'utilisateur. Pose un cookie state pour la protection CSRF.",
      params: providerParamSchema,
      response: {
        200: oauthAuthorizationUrlSchema,
        400: oauthBadRequestSchema,
      },
    },
  }, async (request, reply) => {
    const { provider } = request.params;

    const config = getProviderConfig(provider);
    if (!config || !config.clientId) {
      return reply.code(400).send({ error: `Provider ${provider} is not configured` });
    }

    const state = randomUUID();
    reply.setCookie(STATE_COOKIE, state, STATE_COOKIE_OPTIONS);

    // Non-null : le config ci-dessus est deja verifie, buildAuthorizationUrl
    // ne renvoie null que si le config est introuvable.
    const url = buildAuthorizationUrl(provider, state)!;
    return reply.send({ url });
  });

  // Callback : le provider redirige ici apres authentification
  r.get("/oauth/:provider/callback", {
    // Le callback fait des appels HTTP couteux (echange code, profil),
    // donc plus restrictif que l'initiation. 20/min suffit largement.
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: {
      tags: ["OAuth"],
      operationId: "oauthCallback",
      summary: "Callback OAuth (appele par le provider)",
      description:
        "Verifie le state CSRF, echange le code contre les tokens du provider, recupere le profil, cree ou retrouve le user, cree une session NextQuest et redirige vers le front avec l'access token (302). En cas d'erreur, redirige (302) vers la page /auth/callback du front avec ?error=<code>, code parmi oauth_denied (le provider a refuse), missing_params, invalid_state, account_exists (un compte existe deja avec cet email et rien ne prouve que le profil en est le proprietaire : se connecter par mot de passe ou le reinitialiser), account_pending_deletion (compte en grace, fournit aussi &restore_token=<jwt>, 15 min, pour le flux de restauration) ou oauth_failed. Le succes redirige vers la meme page avec ?token=<access token>. Pas de schema de reponse : cette route ne renvoie jamais de JSON.",
      params: providerParamSchema,
    },
  }, async (request, reply) => {
    const { provider } = request.params;

    const query = request.query as { code?: string; state?: string; error?: string };

    // Le provider a refuse l'acces
    if (query.error) {
      return reply.redirect(callbackRedirect({ error: "oauth_denied" }));
    }

    if (!query.code || !query.state) {
      return reply.redirect(callbackRedirect({ error: "missing_params" }));
    }

    // Verification CSRF
    const savedState = request.cookies?.[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, { path: "/api/auth/oauth" });

    if (!savedState || savedState !== query.state) {
      return reply.redirect(callbackRedirect({ error: "invalid_state" }));
    }

    try {
      const providerImpl = providers[provider];
      const callbackUrl = buildCallbackUrl(provider);

      // Echange code -> access token provider
      const accessToken = await providerImpl.exchangeCode(query.code, callbackUrl);

      // Recup profil utilisateur
      const profile = await providerImpl.getUserProfile(accessToken);

      // Find or create user
      const result = await findOrCreateUserFromOAuth({
        provider,
        ...profile,
      });

      // Compte en grace de suppression (lie a ce provider ou au meme email) :
      // pas de session, on redirige vers la restauration avec un token dedie.
      if ("pendingDeletion" in result) {
        const restoreToken = signRestoreToken(
          app,
          result.pendingDeletion.userId,
          result.pendingDeletion.deletedAt,
        );
        return reply.redirect(
          callbackRedirect({
            error: "account_pending_deletion",
            restore_token: restoreToken,
          }),
        );
      }

      // Email deja pris et non prouvable : aucune session, aucun lien.
      if ("accountExists" in result) {
        return reply.redirect(callbackRedirect({ error: "account_exists" }));
      }

      // Creer session NextQuest
      const refreshToken = await createSession(
        result.user.id,
        undefined,
        (request as any).ip,
        request.headers["user-agent"],
      );

      const jwtToken = signAccessToken(app, { id: result.user.id, role: result.user.role });

      reply.setCookie(REFRESH_COOKIE, refreshToken, REFRESH_COOKIE_OPTIONS);

      // Redirige vers le front avec le token
      return reply.redirect(callbackRedirect({ token: jwtToken }));
    } catch (err) {
      app.log.error(err, "OAuth callback failed");
      return reply.redirect(callbackRedirect({ error: "oauth_failed" }));
    }
  });

  // Lier un provider OAuth a un compte existant (authentifie)
  r.post(
    "/oauth/:provider/link",
    {
      // 10/min par IP. Le rate limit global s'execute avant requireAuth
      // (hook onRequest du plugin), donc avant le cout de verification du token.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      onRequest: [requireAuth],
      schema: {
        tags: ["OAuth"],
        operationId: "linkOAuthProvider",
        summary: "Lier un provider OAuth au compte courant",
        description:
          "Demarre un flow OAuth pour ajouter un provider supplementaire au compte connecte (ex: deja inscrit en email/password, on ajoute Google). 403 accountPendingDeletion si le compte est en cours de suppression.",
        security: [{ bearerAuth: [] }],
        params: providerParamSchema,
        response: {
          200: oauthAuthorizationUrlSchema,
          400: oauthBadRequestSchema,
          ...errorResponses(401, 403),
        },
      },
    },
    async (request, reply) => {
      const { provider } = request.params;
      const userId = (request.user as any).sub;

      // #118 : un jeton d'acces emis juste avant la suppression ne doit pas
      // permettre d'ajouter un provider a un compte en grace. Le filtre porte sur
      // deleted_at seul (grace en cours ou expiree, purge pas encore passee).
      const [account] = await db
        .select({ deletedAt: users.deletedAt })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (account?.deletedAt) {
        return reply.code(403).send({ error: "accountPendingDeletion" });
      }

      const config = getProviderConfig(provider);
      if (!config || !config.clientId) {
        return reply.code(400).send({ error: `Provider ${provider} is not configured` });
      }

      const state = JSON.stringify({
        nonce: randomUUID(),
        action: "link",
        userId,
      });

      reply.setCookie(STATE_COOKIE, state, STATE_COOKIE_OPTIONS);

      // Non-null : le config ci-dessus est deja verifie, buildAuthorizationUrl
      // ne renvoie null que si le config est introuvable.
      const url = buildAuthorizationUrl(provider, state)!;
      return reply.send({ url });
    },
  );

  // Deliaison d'un provider (authentifie)
  r.delete(
    "/oauth/:provider/link",
    {
      onRequest: [requireAuth],
      schema: {
        tags: ["OAuth"],
        operationId: "unlinkOAuthProvider",
        summary: "Delier un provider OAuth",
        description:
          "Supprime la liaison d'un provider OAuth. Refuse si c'est la seule methode de connexion (l'utilisateur n'a ni mot de passe ni autre provider).",
        security: [{ bearerAuth: [] }],
        params: providerParamSchema,
        response: {
          204: noContentSchema,
          400: oauthBadRequestSchema,
          ...errorResponses(401),
        },
      },
    },
    async (request, reply) => {
      const { provider } = request.params;
      const userId = (request.user as any).sub;

      try {
        await unlinkProviderFromUser(userId, provider);
        return reply.code(204).send(null);
      } catch (err: any) {
        if (err.message.includes("only login method")) {
          return reply.code(400).send({ error: err.message });
        }
        throw err;
      }
    },
  );
}

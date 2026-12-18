import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { db, users } from "@nextquest/db";
import { eq } from "drizzle-orm";
import {
  registerSchema,
  loginSchema,
  restoreSchema,
  verifyEmailSchema,
  emailRequestSchema,
  resetPasswordSchema,
  emailVerifiedResultSchema,
  acceptedSchema,
  invalidTokenSchema,
  authTokensSchema,
  pendingDeletionSchema,
  RESTORE_TOKEN_PURPOSE,
} from "./auth.schemas.js";
import { signAccessToken } from "../../lib/access-token.js";
import { requireAuth } from "../../lib/guards.js";
import { getRevokedBefore } from "../../lib/session-revocation.js";
import { userDTOSchema } from "../users/users.dto.js";
import { errorResponses, noContentSchema, validationErrorSchema } from "../../lib/openapi.js";
import {
  createUser,
  verifyCredentials,
  createSession,
  rotateRefreshToken,
  revokeSession,
  revokeAllUserSessions,
  getUserById,
  toAuthUser,
} from "./auth.service.js";
import {
  sendVerificationEmail,
  requestEmailVerification,
  requestPasswordReset,
  verifyEmailWithToken,
  resetPasswordWithToken,
} from "./account-tokens.service.js";
import { runInBackground } from "../../lib/background.js";
import { revokeAccessTokensBefore } from "../../lib/session-revocation.js";
import {
  verifyPendingDeletionCredentials,
  purgeAfterOf,
  restoreAccount,
  signRestoreToken,
} from "../users/account-deletion.service.js";

// Cookie httpOnly + secure + sameSite strict = protection XSS + CSRF
const REFRESH_COOKIE = "refresh_token";
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/api/auth",
  maxAge: 30 * 24 * 60 * 60, // 30 jours en secondes
};

// Cherche le refresh token dans le cookie d'abord, puis dans le body (fallback mobile)
function getRefreshToken(request: any): string | undefined {
  return request.cookies?.[REFRESH_COOKIE] || request.body?.refreshToken;
}

export async function authRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // Inscription : cree le user + session, renvoie access token + refresh token
  r.post("/auth/register", {
    // Anti-abus : limite la creation de comptes a 5 par IP par 15 min
    config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    schema: {
      tags: ["Auth"],
      operationId: "register",
      summary: "Inscription email/mot de passe",
      description:
        "Cree un nouveau compte. Renvoie un access token JWT (15 min) et place le refresh token (30 jours) dans un cookie HttpOnly. Le refresh token est aussi renvoye dans le body pour le mobile.",
      body: registerSchema,
      response: {
        201: authTokensSchema,
        ...errorResponses(400, 409),
      },
    },
  }, async (request, reply) => {
    const input = request.body;

    let user;
    try {
      user = await createUser(input);
    } catch (err: any) {
      // Drizzle encapsule l'erreur postgres dans err.cause (ou directement sur err selon la version)
      const pgCode = err.code ?? err.cause?.code;
      if (pgCode === "23505") {
        return reply.code(409).send({ error: "Email ou username deja utilise" });
      }
      app.log.error(err);
      throw err;
    }
    // Email de verification apres la reponse : l'inscription ne depend pas du serveur SMTP.
    runInBackground("auth.verify-email", () => sendVerificationEmail(user), app.log);

    // device_name = surnom court (varchar 100), pas l'UA brut. On laisse vide
    // tant qu'on n'a pas d'UI pour que le user nomme son appareil. L'UA complet
    // est stocke dans user_agent (text, taille libre).
    const refreshToken = await createSession(
      user.id,
      undefined,
      request.ip,
      request.headers["user-agent"],
    );

    const accessToken = signAccessToken(app, { id: user.id, role: user.role });

    reply.setCookie(REFRESH_COOKIE, refreshToken, COOKIE_OPTIONS);

    return reply.code(201).send({
      user,
      accessToken,
      refreshToken,
    });
  });

  // Login : verifie les credentials, cree une nouvelle session
  r.post("/auth/login", {
    // Anti brute-force IP-based, en complement du verrouillage compte
    // (5 echecs / 15 min) gere dans verifyCredentials. 10 / min par IP.
    // config.rateLimit et non preHandler: app.rateLimit() : avec le plugin
    // enregistre en global, la forme preHandler est ignoree et ne limitait rien.
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: {
      tags: ["Auth"],
      operationId: "login",
      summary: "Connexion email/mot de passe",
      description:
        "Verifie les credentials, cree une session et renvoie access + refresh token. Apres 5 echecs, le compte est verrouille 15 minutes. Si le compte est en grace de suppression et le mot de passe correct, renvoie 403 avec un token de restauration.",
      body: loginSchema,
      response: {
        200: authTokensSchema,
        403: pendingDeletionSchema,
        ...errorResponses(400, 401),
      },
    },
  }, async (request, reply) => {
    const input = request.body;

    const verified = await verifyCredentials(input.email, input.password);
    if (!verified) {
      // Compte en grace de suppression ? On ne le revele QUE si le mot de
      // passe est correct (sinon reponse identique a un compte inexistant).
      // La verification porte la meme mecanique anti-brute-force que les
      // comptes actifs (compteur + verrou 15 min) -- voir le service.
      const pending = await verifyPendingDeletionCredentials(input.email, input.password);
      if (pending) {
        const restoreToken = signRestoreToken(app, pending.id, pending.deletedAt);
        return reply.code(403).send({
          error: "accountPendingDeletion" as const,
          deletedAt: pending.deletedAt.toISOString(),
          purgeAfter: purgeAfterOf(pending.deletedAt).toISOString(),
          restoreToken,
        });
      }
      return reply.code(401).send({ error: "Email ou mot de passe incorrect" });
    }

    const { passwordHash, ...user } = verified;
    // Voir commentaire identique dans /auth/register sur le choix d'undefined
    // pour deviceName. L'empreinte verifiee est recontrolee sous verrou : un
    // mot de passe reinitialise entre-temps ne donne pas de session.
    const refreshToken = await createSession(
      user.id,
      undefined,
      request.ip,
      request.headers["user-agent"],
      { expectedPasswordHash: passwordHash },
    );

    const accessToken = signAccessToken(app, { id: user.id, role: user.role });

    reply.setCookie(REFRESH_COOKIE, refreshToken, COOKIE_OPTIONS);

    return reply.send({
      user,
      accessToken,
      refreshToken,
    });
  });

  // Restauration d'un compte en grace de suppression. Le restore token (JWT
  // 15 min, purpose dedie) vaut preuve d'identite : il n'est emis qu'apres un
  // login valide (mdp correct) ou un OAuth reussi. Reconnecte completement.
  r.post(
    "/auth/restore",
    {
      // Anti-bruteforce du token : action rare, limite serree.
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
      schema: {
        tags: ["Auth"],
        operationId: "restoreAccount",
        summary: "Annule la suppression du compte pendant la grace",
        description:
          "Verifie le restore token (emis par le login 403 accountPendingDeletion ou le callback OAuth), annule le soft delete et ouvre une session complete. 410 si la grace est expiree ou le compte deja restaure/purge.",
        body: restoreSchema,
        response: {
          200: authTokensSchema,
          ...errorResponses(400, 401, 410, 429),
        },
      },
    },
    async (request, reply) => {
      let claims: { sub?: string; purpose?: string; deletedAtMs?: unknown; iatMs?: unknown };
      try {
        claims = app.jwt.verify(request.body.restoreToken);
      } catch {
        return reply.code(401).send({ error: "Restore token invalide ou expire" });
      }
      if (
        claims.purpose !== RESTORE_TOKEN_PURPOSE ||
        !claims.sub ||
        typeof claims.deletedAtMs !== "number" ||
        typeof claims.iatMs !== "number"
      ) {
        return reply.code(401).send({ error: "Restore token invalide ou expire" });
      }

      // Un jeton emis avant la derniere revocation du compte (reinitialisation
      // du mot de passe, nouvelle suppression) ne vaut plus rien.
      const revokedBefore = await getRevokedBefore(claims.sub, request.log);
      if (revokedBefore !== null && claims.iatMs <= revokedBefore) {
        return reply.code(401).send({ error: "Restore token invalide ou expire" });
      }

      const outcome = await restoreAccount(claims.sub, claims.deletedAtMs);
      if (outcome === "gone") {
        return reply.code(410).send({ error: "Grace expiree ou compte deja restaure" });
      }

      // Meme forme que le login (authUserSchema) : sous-ensemble du profil,
      // pas le UserDTO complet renvoye par getUserById. On requete les memes
      // colonnes que rotateRefreshToken pour ne pas dupliquer un mapping.
      const [row] = await db.select().from(users).where(eq(users.id, claims.sub)).limit(1);
      const user = row ? toAuthUser(row) : undefined;
      if (!user) {
        return reply.code(410).send({ error: "Grace expiree ou compte deja restaure" });
      }

      const refreshToken = await createSession(
        claims.sub,
        undefined,
        request.ip,
        request.headers["user-agent"],
      );
      const accessToken = signAccessToken(app, { id: claims.sub, role: user.role });
      reply.setCookie(REFRESH_COOKIE, refreshToken, COOKIE_OPTIONS);
      return reply.send({ user, accessToken, refreshToken });
    },
  );

  // Rotation du refresh token : l'ancien est invalide, un nouveau est emis
  app.post("/auth/refresh", {
    // Refresh legitime = 1 fois toutes les 15 min. 30 / min couvre les onglets
    // multiples sans laisser de marge pour le bruteforce.
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      tags: ["Auth"],
      operationId: "refreshToken",
      summary: "Renouveler l'access token",
      description:
        "Echange le refresh token (cookie ou body) contre un nouveau access token et un nouveau refresh token. Si un ancien refresh token deja revoque est reutilise, toute la famille est revoquee (detection de vol).",
      security: [{ cookieAuth: [] }],
      response: {
        200: authTokensSchema,
        ...errorResponses(401),
      },
    },
  }, async (request, reply) => {
    const oldToken = getRefreshToken(request);
    if (!oldToken) {
      return reply.code(401).send({ error: "Refresh token manquant" });
    }

    const result = await rotateRefreshToken(oldToken);
    if (!result) {
      reply.clearCookie(REFRESH_COOKIE, { path: "/api/auth" });
      return reply.code(401).send({ error: "Session invalide ou expiree" });
    }

    const accessToken = signAccessToken(app, { id: result.user.id, role: result.user.role });

    reply.setCookie(REFRESH_COOKIE, result.refreshToken, COOKIE_OPTIONS);

    return reply.send({
      user: result.user,
      accessToken,
      refreshToken: result.refreshToken,
    });
  });

  // Logout : revoque la session courante uniquement
  app.post("/auth/logout", {
    schema: {
      tags: ["Auth"],
      operationId: "logout",
      summary: "Deconnexion (session courante)",
      description:
        "Revoque le refresh token utilise et supprime le cookie. Les autres sessions restent actives.",
      security: [{ cookieAuth: [] }],
      response: {
        204: noContentSchema,
      },
    },
  }, async (request, reply) => {
    const token = getRefreshToken(request);
    if (token) {
      await revokeSession(token);
    }

    reply.clearCookie(REFRESH_COOKIE, { path: "/api/auth" });
    return reply.code(204).send();
  });

  // Logout global : revoque TOUTES les sessions (utile si compte compromis)
  // Necessite un access token valide (contrairement au logout simple)
  app.post(
    "/auth/logout-all",
    {
      onRequest: [requireAuth],
      schema: {
        tags: ["Auth"],
        operationId: "logoutAll",
        summary: "Deconnexion globale (toutes sessions)",
        description:
          "Revoque toutes les sessions de l'utilisateur. Utile en cas de compte compromis.",
        security: [{ bearerAuth: [] }],
        response: {
          204: noContentSchema,
          ...errorResponses(401),
        },
      },
    },
    async (request, reply) => {
      const userId = (request.user as any).sub;
      // users FOR UPDATE d'abord (ordre des verrous), pour que les creations de
      // session concurrentes attendent la fin de la revocation.
      await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
        await revokeAllUserSessions(tx, userId);
      });
      await revokeAccessTokensBefore(userId, Date.now(), request.log);

      reply.clearCookie(REFRESH_COOKIE, { path: "/api/auth" });
      return reply.code(204).send();
    },
  );

  // Profil du user connecte. Le front l'appelle apres OAuth ou apres refresh
  // de page pour afficher l'utilisateur (header, menu, etc.).
  app.get(
    "/auth/me",
    {
      onRequest: [requireAuth],
      schema: {
        tags: ["Auth"],
        operationId: "getCurrentUser",
        summary: "Profil de l'utilisateur connecte",
        description:
          "Renvoie le profil public du user. A appeler apres OAuth ou apres un refresh de page.",
        security: [{ bearerAuth: [] }],
        response: {
          200: userDTOSchema,
          ...errorResponses(401, 404),
        },
      },
    },
    async (request, reply) => {
      const userId = (request.user as any).sub;
      const user = await getUserById(userId);

      if (!user) {
        // Le JWT est valide mais le user a ete supprime entre-temps : on revoque
        return reply.code(404).send({ error: "Utilisateur introuvable" });
      }

      return reply.send(user);
    },
  );

  // Limites par IP en config.rateLimit et non en preHandler app.rateLimit : le
  // plugin est enregistre en mode global, et un hook de route est alors ignore
  // quand le hook global est deja passe (rateLimitRan). Le preHandler de
  // /auth/login n'impose donc, en pratique, que la limite globale.
  const NEUTRAL_MESSAGE = {
    message: "Si cette adresse correspond a un compte, un email vient d'etre envoye.",
  };

  // Validation de l'adresse par le lien recu a l'inscription. Le web n'appelle
  // cette route qu'apres un clic sur un bouton : un simple GET du lien (scanner
  // de liens, apercu) ne consomme rien.
  r.post("/auth/verify-email", {
    config: { rateLimit: { max: 20, timeWindow: "15 minutes" } },
    schema: {
      tags: ["Auth"],
      operationId: "verifyEmail",
      summary: "Valider son adresse email",
      description:
        "Consomme le jeton recu par email (usage unique, valable 24 h) et marque l'adresse comme validee. Jeton inconnu, expire, deja utilise, d'un autre type ou compte en suppression : meme reponse 400.",
      body: verifyEmailSchema,
      response: {
        200: emailVerifiedResultSchema,
        400: invalidTokenSchema,
        ...errorResponses(429),
      },
    },
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const ok = await verifyEmailWithToken(request.body.token);
    if (!ok) return reply.code(400).send({ error: "invalidOrExpiredToken" as const });
    return reply.send({ emailVerified: true as const });
  });

  // Public : un lien expire s'ouvre souvent deconnecte. Reponse 202 identique
  // dans tous les cas (anti-enumeration) ; le travail part en arriere-plan.
  r.post("/auth/verify-email/resend", {
    config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    schema: {
      tags: ["Auth"],
      operationId: "resendVerificationEmail",
      summary: "Renvoyer l'email de validation",
      description:
        "Repond toujours 202 avec le meme message, que l'adresse existe ou non, soit deja validee ou non. Au plus 3 emails par adresse et par heure (au-dela, rien n'est envoye, sans changer la reponse). Un nouvel email invalide le precedent lien.",
      body: emailRequestSchema,
      response: {
        202: acceptedSchema,
        ...errorResponses(400, 429),
      },
    },
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { email } = request.body;
    runInBackground("auth.verify-email.resend", () => requestEmailVerification(email, app.log), app.log);
    return reply.code(202).send(NEUTRAL_MESSAGE);
  });

  r.post("/auth/forgot-password", {
    config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    schema: {
      tags: ["Auth"],
      operationId: "forgotPassword",
      summary: "Demander la reinitialisation du mot de passe",
      description:
        "Repond toujours 202 avec le meme message, que l'adresse existe ou non. Au plus 3 emails par adresse et par heure (au-dela, rien n'est envoye, sans changer la reponse). Le lien est valable 30 minutes, a usage unique ; une nouvelle demande invalide le lien precedent.",
      body: emailRequestSchema,
      response: {
        202: acceptedSchema,
        ...errorResponses(400, 429),
      },
    },
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { email } = request.body;
    runInBackground("auth.forgot-password", () => requestPasswordReset(email, app.log), app.log);
    return reply.code(202).send(NEUTRAL_MESSAGE);
  });

  r.post("/auth/reset-password", {
    config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    schema: {
      tags: ["Auth"],
      operationId: "resetPassword",
      summary: "Choisir un nouveau mot de passe",
      description:
        "Consomme le jeton recu par email et remplace le mot de passe. Toutes les sessions et tous les jetons d'acces existants sont revoques, le verrouillage du compte est leve, aucune connexion n'est ouverte. Un compte OAuth sans mot de passe en cree un ainsi. Jeton inconnu, expire ou deja utilise : 400 invalidOrExpiredToken.",
      body: resetPasswordSchema,
      response: {
        204: noContentSchema,
        400: z.union([invalidTokenSchema, validationErrorSchema]),
        ...errorResponses(429),
      },
    },
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const ok = await resetPasswordWithToken(request.body.token, request.body.password, request.log);
    if (!ok) return reply.code(400).send({ error: "invalidOrExpiredToken" as const });
    return reply.code(204).send(null);
  });
}

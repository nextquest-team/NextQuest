import { config } from "dotenv";
config({ path: "../../.env" });
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { registerCors } from "./plugins/cors.js";
import { registerHelmet } from "./plugins/helmet.js";
import { registerSwagger } from "./plugins/swagger.js";
import { registerJwt } from "./plugins/jwt.js";
import { registerCookie } from "./plugins/cookie.js";
import { registerRateLimit } from "./plugins/rate-limit.js";
import { registerErrorHandler } from "./lib/error-handler.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { oauthRoutes } from "./modules/auth/oauth/oauth.routes.js";
import { usersRoutes } from "./modules/users/users.routes.js";
import { avatarRoutes } from "./modules/users/avatar.routes.js";
import { accountDeletionRoutes } from "./modules/users/account-deletion.routes.js";
import { publicProfileRoutes } from "./modules/users/public-profile.routes.js";
import { isStorageConfigured, ensureBucket } from "./lib/storage.js";
import { platformServicesRoutes } from "./modules/platforms/core/platforms.routes.js";
import { steamRoutes } from "./modules/platforms/steam/steam.routes.js";
import { collectionRoutes } from "./modules/collection/collection.routes.js";
import { recommendationsRoutes } from "./modules/recommendations/recommendations.routes.js";
import { igdbRoutes } from "./modules/games/igdb/igdb.routes.js";
import { followRoutes } from "./modules/games/follow/follow.routes.js";
import { gamesRoutes } from "./modules/games/games.routes.js";
import { platformsRoutes } from "./modules/referentials/platforms.routes.js";
import { genresRoutes } from "./modules/referentials/genres.routes.js";
import { closeIgdbEnrichQueue } from "./lib/jobs/igdb-enrich.queue.js";
import { startWorkers, type WorkerHandle } from "./lib/jobs/workers.js";
import { scheduleReleaseRefresh } from "./modules/games/refresh/release-refresh.scheduler.js";
import { parseTrustProxy } from "./lib/trust-proxy.js";
import { assertProductionMailConfig } from "./lib/mail/config.js";
import { drainBackgroundJobs } from "./lib/background.js";
import { scheduleAccountPurge } from "./modules/users/purge.scheduler.js";

const app = Fastify({
  logger: {
    transport: {
      target: "pino-pretty",
    },
  },
  // TRUST_PROXY = nombre de reverse proxies devant l'API (entier). Absent ou vide :
  // on ne fait confiance a aucun en-tete X-Forwarded-For, request.ip est l'adresse
  // de la socket. Avec `true`, n'importe quel client pourrait forger son IP et
  // contourner la limitation de debit par IP.
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
});

app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

registerErrorHandler(app);

// Worker dans le processus de l'API (defaut). Avec un worker a part, mettre
// JOBS_INLINE_WORKER=false, sinon deux workers se partagent la limite IGDB.
let inlineWorker: WorkerHandle | null = null;

// A l'arret, on laisse finir les envois d'email et les jobs en cours avant de fermer.
app.addHook("onClose", async () => {
  await drainBackgroundJobs();
  await inlineWorker?.close();
  await closeIgdbEnrichQueue();
});

async function start() {
  assertProductionMailConfig();

  // L'ordre d'enregistrement compte : CORS, en-tetes de securite et Swagger
  // d'abord (infra), puis JWT et Cookie (securite), puis les routes (fonctionnel)
  await registerCors(app);
  await registerHelmet(app);
  await registerSwagger(app);
  await registerJwt(app);
  await registerCookie(app);
  await registerRateLimit(app);

  await app.register(healthRoutes, { prefix: "/api" });
  await app.register(authRoutes, { prefix: "/api" });
  await app.register(usersRoutes, { prefix: "/api" });
  await app.register(avatarRoutes, { prefix: "/api" });
  await app.register(accountDeletionRoutes, { prefix: "/api" });
  await app.register(publicProfileRoutes, { prefix: "/api" });
  await app.register(steamRoutes, { prefix: "/api" });
  await app.register(platformServicesRoutes, { prefix: "/api" });
  await app.register(collectionRoutes, { prefix: "/api" });
  await app.register(recommendationsRoutes, { prefix: "/api" });
  await app.register(igdbRoutes, { prefix: "/api" });
  await app.register(followRoutes, { prefix: "/api" });
  await app.register(gamesRoutes, { prefix: "/api" });
  await app.register(platformsRoutes, { prefix: "/api" });
  await app.register(genresRoutes, { prefix: "/api" });
  await app.register(oauthRoutes, { prefix: "/api/auth" });

  const port = Number(process.env.PORT) || 3000;

  // Stockage objet : best effort au boot. L'API doit demarrer meme si MinIO
  // est down (les routes avatar repondent 503 en attendant), et ensureBucket
  // se re-tente au premier upload.
  if (isStorageConfigured()) {
    ensureBucket().catch((err) => app.log.warn({ err }, "bucket avatars indisponible au boot"));
  } else {
    app.log.warn("Stockage objet non configure (S3_*) : upload d'avatar desactive");
  }

  await app.listen({ port, host: "0.0.0.0" });
  console.log(`API running on http://localhost:${port}`);
  console.log(`Docs on http://localhost:${port}/docs`);

  // Par defaut le worker tourne dans l'API : sans lui, aucun job ne serait
  // consomme. Un deploiement qui lance `start:worker` a part met la variable a false.
  if (process.env.JOBS_INLINE_WORKER !== "false") {
    inlineWorker = startWorkers(app.log);
    app.log.info("worker de jobs demarre dans le processus de l'API");
  }

  scheduleReleaseRefresh(app.log);
  scheduleAccountPurge(app.log);
}

start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});

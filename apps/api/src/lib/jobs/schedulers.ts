import type { Job, Queue } from "bullmq";
import { db, connectedServices, services } from "@nextquest/db";
import { and, eq, or, isNull, ne } from "drizzle-orm";
import { enqueuePlatformSync } from "./queues.js";
import { enqueueIgdbEnrich } from "./igdb-enrich.queue.js";
import type { JobLogger } from "./igdb-enrich.processor.js";
import {
  releaseRefreshSchedule,
  runReleaseRefreshWithLock,
} from "../../modules/games/refresh/release-refresh.scheduler.js";

export const SCHEDULER_TZ = "Europe/Paris";

export const SCHEDULER_NAMES = {
  platformResync: "platform-resync",
  metadataRefresh: "metadata-refresh",
  releaseRefresh: "release-refresh",
} as const;

// Surface de Queue utilisee pour poser les planifications.
export type SchedulerQueue = Pick<Queue, "upsertJobScheduler" | "removeJobScheduler">;

// Pose les planifications au demarrage du worker (idempotent : upsert) et retire
// celles que l'environnement coupe, pour qu'une variable passee a false arrete
// vraiment la planification deja enregistree dans Redis.
export async function setupSchedulers(
  queue: SchedulerQueue,
  env: NodeJS.ProcessEnv,
  log: JobLogger,
): Promise<void> {
  const apply = async (name: string, pattern: string | null) => {
    if (pattern === null) {
      await queue.removeJobScheduler(name);
      return;
    }
    await queue.upsertJobScheduler(
      name,
      { pattern, tz: SCHEDULER_TZ },
      { name, data: {} },
    );
  };

  // Re-sync des bibliotheques : tous les jours a 4 h.
  await apply(
    SCHEDULER_NAMES.platformResync,
    env.PLATFORM_RESYNC_ENABLED === "false" ? null : "0 4 * * *",
  );
  // Fiches IGDB perimees (#70) : le lundi a 5 h.
  await apply(SCHEDULER_NAMES.metadataRefresh, "0 5 * * 1");
  // Sorties : RELEASE_REFRESH_ENABLED=true et heure valide, sinon retire.
  const release = releaseRefreshSchedule(env);
  if (release.invalid) {
    log.error(
      { rawHour: env.RELEASE_REFRESH_HOUR },
      "refresh sorties : RELEASE_REFRESH_HOUR invalide, planification retiree",
    );
  }
  await apply(SCHEDULER_NAMES.releaseRefresh, release.pattern);
}

// Connexions a re-synchroniser : service avec API, et pas en attente d'une
// reliaison (inutile de retenter avec un jeton mort).
export async function selectConnectionsToResync(): Promise<string[]> {
  const rows = await db
    .select({ id: connectedServices.id })
    .from(connectedServices)
    .innerJoin(services, eq(services.id, connectedServices.serviceId))
    .where(
      and(
        eq(services.apiAvailable, true),
        or(
          isNull(connectedServices.lastSyncStatus),
          ne(connectedServices.lastSyncStatus, "reauth_required"),
        ),
      ),
    );
  return rows.map((r) => r.id);
}

export type SchedulerProcessorDeps = {
  selectConnections: () => Promise<string[]>;
  enqueueSync: (ids: string[]) => Promise<void>;
  enqueueEnrich: () => Promise<void>;
  runReleaseRefresh: (log: JobLogger) => Promise<unknown>;
};

const defaultDeps: SchedulerProcessorDeps = {
  selectConnections: selectConnectionsToResync,
  enqueueSync: (ids) => enqueuePlatformSync(ids),
  enqueueEnrich: () => enqueueIgdbEnrich(null, { thenRecommend: false }),
  runReleaseRefresh: (log) => runReleaseRefreshWithLock(log),
};

export async function processSchedulerJob(
  job: Pick<Job, "name">,
  log: JobLogger,
  deps: SchedulerProcessorDeps = defaultDeps,
): Promise<void> {
  switch (job.name) {
    case SCHEDULER_NAMES.platformResync: {
      const ids = await deps.selectConnections();
      await deps.enqueueSync(ids);
      log.info({ connections: ids.length }, "re-sync planifiee : synchros enfilees");
      return;
    }
    case SCHEDULER_NAMES.metadataRefresh:
      await deps.enqueueEnrich();
      return;
    case SCHEDULER_NAMES.releaseRefresh:
      await deps.runReleaseRefresh(log);
      return;
    default:
      log.error({ name: job.name }, "job planifie inconnu");
  }
}

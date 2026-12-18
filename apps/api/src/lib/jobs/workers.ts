import { Queue, Worker } from "bullmq";
import { workerConnection } from "./connection.js";
import { IGDB_ENRICH_QUEUE, type IgdbEnrichJob } from "./igdb-enrich.queue.js";
import { processIgdbEnrich, type JobLogger } from "./igdb-enrich.processor.js";
import {
  ACHIEVEMENTS_SYNC_QUEUE,
  PLATFORM_SYNC_QUEUE,
  SCHEDULER_QUEUE,
  type AchievementsSyncJob,
  type PlatformSyncJob,
} from "./queues.js";
import {
  handlePlatformSyncFailed,
  processPlatformSync,
} from "./platform-sync.processor.js";
import { processAchievementsSync } from "./achievements-sync.processor.js";
import { processSchedulerJob, setupSchedulers } from "./schedulers.js";

export type WorkerHandle = { close(): Promise<void> };

export const CLOSE_TIMEOUT_MS = 10_000;

// Ferme un worker en attendant le job en cours, mais pas plus de `timeoutMs` :
// passe ce delai, le job sera repris comme « stalled » par le prochain worker.
export async function closeWorker(
  worker: { close(): Promise<void> },
  timeoutMs: number = CLOSE_TIMEOUT_MS,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      worker.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function startIgdbEnrichWorker(
  log: JobLogger,
  opts: { prefix?: string } = {},
): Worker<IgdbEnrichJob> {
  // concurrency 1 : la limite IGDB (4 req/s) est globale au compte Twitch,
  // deux enrichissements en parallele la depasseraient.
  const worker = new Worker<IgdbEnrichJob>(
    IGDB_ENRICH_QUEUE,
    (job) => processIgdbEnrich(job, log),
    {
      connection: workerConnection(),
      concurrency: 1,
      ...(opts.prefix ? { prefix: opts.prefix } : {}),
    },
  );
  worker.on("failed", (job, err) =>
    log.error({ err, jobId: job?.id, attemptsMade: job?.attemptsMade }, "job igdb-enrich en echec"),
  );
  worker.on("error", (err) => log.error({ err }, "erreur du worker igdb-enrich"));
  return worker;
}

export function startPlatformSyncWorker(
  log: JobLogger,
  opts: { prefix?: string } = {},
): Worker<PlatformSyncJob> {
  const worker = new Worker<PlatformSyncJob>(
    PLATFORM_SYNC_QUEUE,
    (job) => processPlatformSync(job, log),
    {
      connection: workerConnection(),
      concurrency: 2,
      ...(opts.prefix ? { prefix: opts.prefix } : {}),
    },
  );
  worker.on("failed", (job, err) => {
    log.error({ err, jobId: job?.id, attemptsMade: job?.attemptsMade }, "job platform-sync en echec");
    handlePlatformSyncFailed(job, err).catch((e) =>
      log.error({ err: e }, "statut de synchro non ecrit"),
    );
  });
  worker.on("error", (err) => log.error({ err }, "erreur du worker platform-sync"));
  return worker;
}

export function startAchievementsSyncWorker(
  log: JobLogger,
  opts: { prefix?: string } = {},
): Worker<AchievementsSyncJob> {
  const worker = new Worker<AchievementsSyncJob>(
    ACHIEVEMENTS_SYNC_QUEUE,
    (job) => processAchievementsSync(job, log),
    {
      connection: workerConnection(),
      concurrency: 4,
      // Limite globale de la file (valable avec plusieurs workers) : trois appels
      // Steam par jeu, la limite quotidienne de l'API reste tres loin.
      limiter: { max: 4, duration: 1000 },
      ...(opts.prefix ? { prefix: opts.prefix } : {}),
    },
  );
  worker.on("failed", (job, err) =>
    log.error({ err, jobId: job?.id, attemptsMade: job?.attemptsMade }, "job achievements-sync en echec"),
  );
  worker.on("error", (err) => log.error({ err }, "erreur du worker achievements-sync"));
  return worker;
}

export function startSchedulerWorker(
  log: JobLogger,
  opts: { prefix?: string } = {},
): Worker {
  const worker = new Worker(SCHEDULER_QUEUE, (job) => processSchedulerJob(job, log), {
    connection: workerConnection(),
    concurrency: 1,
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
  worker.on("failed", (job, err) =>
    log.error({ err, jobId: job?.id, name: job?.name }, "job planifie en echec"),
  );
  worker.on("error", (err) => log.error({ err }, "erreur du worker scheduler"));
  return worker;
}

// Point d'entree unique pour demarrer tous les workers (worker.ts et mode inline).
export function startWorkers(log: JobLogger): WorkerHandle {
  const workers = [
    startIgdbEnrichWorker(log),
    startPlatformSyncWorker(log),
    startAchievementsSyncWorker(log),
    startSchedulerWorker(log),
  ];
  // Planifications posees au demarrage (idempotent). Un echec ne doit pas
  // empecher les workers de tourner : il est journalise.
  const schedulerQueue = new Queue(SCHEDULER_QUEUE, { connection: workerConnection() });
  schedulerQueue.on("error", () => {});
  setupSchedulers(schedulerQueue, process.env, log)
    .catch((err) => log.error({ err }, "planifications non posees"))
    .finally(() => schedulerQueue.close().catch(() => {}));
  return {
    close: async () => {
      await Promise.all(workers.map((w) => closeWorker(w)));
    },
  };
}

import { Worker } from "bullmq";
import { workerConnection } from "./connection.js";
import { IGDB_ENRICH_QUEUE, type IgdbEnrichJob } from "./igdb-enrich.queue.js";
import { processIgdbEnrich, type JobLogger } from "./igdb-enrich.processor.js";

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

// Point d'entree unique pour demarrer tous les workers (worker.ts et mode inline).
export function startWorkers(log: JobLogger): WorkerHandle {
  const workers = [startIgdbEnrichWorker(log)];
  return {
    close: async () => {
      await Promise.all(workers.map((w) => closeWorker(w)));
    },
  };
}

import { UnrecoverableError, type Job } from "bullmq";
import {
  markSyncFailure,
  readableSyncError,
  runPlatformSync,
} from "../../modules/platforms/core/platform-sync.service.js";
import {
  PlatformAccessError,
  ReauthRequiredError,
} from "../../modules/platforms/core/platform-errors.js";
import "../../modules/platforms/adapters.js";
import type { JobLogger } from "./igdb-enrich.processor.js";
import type { PlatformSyncJob } from "./queues.js";

// Erreur que rejouer ne changerait pas : BullMQ n'essaie pas de nouveau. Porte le
// statut a ecrire (`error` ou `reauth_required`) et le message lisible du joueur.
export class UnrecoverableSyncError extends UnrecoverableError {
  constructor(
    message: string,
    public readonly status: "error" | "reauth_required",
  ) {
    super(message);
    this.name = "UnrecoverableSyncError";
  }
}

export type PlatformSyncProcessorDeps = { run: typeof runPlatformSync };
const defaultDeps: PlatformSyncProcessorDeps = { run: runPlatformSync };

// Debut du traitement de CET essai : sert de date d'essai pour la garde du statut
// (le meme repere est relu dans le gestionnaire d'echec).
function attemptOf(job: Pick<Job, "processedOn">): Date | undefined {
  return job.processedOn ? new Date(job.processedOn) : undefined;
}

export async function processPlatformSync(
  job: Pick<Job<PlatformSyncJob>, "data" | "processedOn">,
  log: JobLogger,
  deps: PlatformSyncProcessorDeps = defaultDeps,
): Promise<void> {
  try {
    const outcome = await deps.run(job.data.connectionId, {
      attemptAt: attemptOf(job),
      failOnEmpty: true,
      // Appels enveloppes : les methodes d'un logger pino perdent leur `this`
      // une fois detachees, et la journalisation planterait le job.
      log: {
        warn: (obj, msg) => log.info(obj, msg),
        error: (obj, msg) => log.error(obj, msg),
      },
    });
    if (outcome.kind === "gone") {
      log.info({ connectionId: job.data.connectionId }, "synchro : compte delie, rien a faire");
    }
  } catch (err) {
    if (err instanceof ReauthRequiredError) {
      throw new UnrecoverableSyncError(err.message, "reauth_required");
    }
    if (err instanceof PlatformAccessError) {
      throw new UnrecoverableSyncError(err.message, "error");
    }
    throw err;
  }
}

// Ecrit le statut visible par le joueur depuis l'evenement `failed` du worker (couvre
// aussi un job « stalled » qui echoue hors du processeur) : seulement si l'echec est
// definitif, sinon l'ecran clignoterait en erreur pendant les nouveaux essais.
export async function handlePlatformSyncFailed(
  job:
    | Pick<Job<PlatformSyncJob>, "data" | "attemptsMade" | "opts" | "processedOn">
    | undefined,
  err: Error,
  mark: typeof markSyncFailure = markSyncFailure,
): Promise<void> {
  if (!job) return;
  const attempts = job.opts?.attempts ?? 1;
  const final = err instanceof UnrecoverableError || job.attemptsMade >= attempts;
  if (!final) return;
  const known = err instanceof UnrecoverableSyncError;
  await mark(
    job.data.connectionId,
    known ? err.status : "error",
    known ? err.message : readableSyncError(err),
    attemptOf(job),
  );
}

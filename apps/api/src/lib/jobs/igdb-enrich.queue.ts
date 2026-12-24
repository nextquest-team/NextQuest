import { Queue } from "bullmq";
import { producerConnection } from "./connection.js";

export const IGDB_ENRICH_QUEUE = "igdb-enrich";

// userId null = tout le catalogue (route admin).
export type IgdbEnrichJob = { userId: string | null; thenRecommend: boolean };

// Surface minimale de Queue utilisee par le producteur : permet d'injecter un faux en test.
export type IgdbEnrichQueue = Pick<Queue<IgdbEnrichJob>, "add" | "close">;

let _queue: Queue<IgdbEnrichJob> | null = null;

// Creation paresseuse (meme motif que lib/redis.ts) : aucun test unitaire n'ouvre Redis.
export function createIgdbEnrichQueue(
  opts: { prefix?: string } = {},
): Queue<IgdbEnrichJob> {
  return new Queue<IgdbEnrichJob>(IGDB_ENRICH_QUEUE, {
    connection: producerConnection(),
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  });
}

function getQueue(): Queue<IgdbEnrichJob> {
  if (!_queue) {
    _queue = createIgdbEnrichQueue();
    // Sans ecouteur, une erreur de connexion ferait tomber le process.
    _queue.on("error", () => {});
  }
  return _queue;
}

export type EnqueueDeps = {
  queue?: IgdbEnrichQueue;
  // Delai max d'un ajout (ms). Au demarrage a froid, enableOfflineQueue false ne
  // protege pas tant que la connexion n'est pas etablie : on borne l'attente.
  timeoutMs?: number;
  // Appele quand l'ajout echoue ; par defaut on remet le singleton a zero.
  onFailure?: () => void;
};

function resetQueue(): void {
  const stale = _queue;
  _queue = null;
  void stale?.close().catch(() => {});
}

// Enfile un enrichissement IGDB. Deduplication simple : tant qu'un job attend,
// les ajouts du meme utilisateur se fondent en un seul ; le processeur retire la cle
// des qu'il demarre, donc un ajout pendant l'execution cree un nouveau job.
// Rejette si Redis ne repond pas : l'appelant journalise, il ne doit pas faire
// echouer sa requete.
export async function enqueueIgdbEnrich(
  userId: string | null,
  opts: { thenRecommend: boolean },
  deps: EnqueueDeps = {},
): Promise<void> {
  const timeoutMs = deps.timeoutMs ?? 1000;
  let timer: NodeJS.Timeout | undefined;
  try {
    const queue = deps.queue ?? getQueue();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Redis ne repond pas (ajout du job IGDB)")),
        timeoutMs,
      );
    });
    await Promise.race([
      queue.add(
        "enrich",
        { userId, thenRecommend: opts.thenRecommend },
        {
          deduplication: { id: `enrich:${userId ?? "all"}:${opts.thenRecommend}` },
          attempts: 3,
          backoff: { type: "exponential", delay: 30_000 },
          removeOnComplete: { age: 86_400, count: 1000 },
          removeOnFail: { age: 604_800 },
        },
      ),
      timeout,
    ]);
  } catch (err) {
    (deps.onFailure ?? resetQueue)();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function closeIgdbEnrichQueue(): Promise<void> {
  const q = _queue;
  _queue = null;
  await q?.close();
}

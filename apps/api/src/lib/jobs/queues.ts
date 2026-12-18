import { Queue } from "bullmq";
import { producerConnection } from "./connection.js";

export const PLATFORM_SYNC_QUEUE = "platform-sync";
export const ACHIEVEMENTS_SYNC_QUEUE = "achievements-sync";
export const SCHEDULER_QUEUE = "scheduler";

export type PlatformSyncJob = { connectionId: string };

// progressMarker : valeur de progression lue a l'import, ecrite avec les succes
// pour que le jeu ne soit pas redemande tant que le joueur n'a pas progresse.
export type AchievementsSyncJob = {
  userGameId: string;
  connectionId: string;
  externalId: string;
  platformCode: string;
  progressMarker: string | null;
};

// Surface minimale d'une Queue utilisee par les producteurs (faux injectable en test).
export type BulkQueue<T> = Pick<Queue<T>, "addBulk" | "close">;

export type EnqueueDeps<T> = { queue?: BulkQueue<T>; timeoutMs?: number };

const singletons = new Map<string, Queue>();

export function createQueue<T>(name: string, opts: { prefix?: string } = {}): Queue<T> {
  return new Queue<T>(name, {
    connection: producerConnection(),
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  }) as Queue<T>;
}

// Creation paresseuse (meme motif que la file igdb-enrich) : aucun test
// unitaire n'ouvre Redis.
function getQueue<T>(name: string): Queue<T> {
  let q = singletons.get(name);
  if (!q) {
    q = createQueue(name);
    // Sans ecouteur, une erreur de connexion ferait tomber le process.
    q.on("error", () => {});
    singletons.set(name, q);
  }
  return q as Queue<T>;
}

// Un ajout est borne : au demarrage a froid, enableOfflineQueue false ne protege
// pas tant que la connexion n'est pas etablie. En cas d'echec le singleton est
// remis a zero pour que le prochain appel rouvre une connexion saine.
async function addBulkBounded<T>(
  name: string,
  jobs: { name: string; data: T; opts: Record<string, unknown> }[],
  deps: EnqueueDeps<T>,
): Promise<void> {
  if (jobs.length === 0) return;
  const timeoutMs = deps.timeoutMs ?? 1000;
  let timer: NodeJS.Timeout | undefined;
  try {
    const queue = deps.queue ?? getQueue<T>(name);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Redis ne repond pas (ajout de jobs ${name})`)),
        timeoutMs,
      );
    });
    await Promise.race([
      (queue as Queue<T>).addBulk(
        jobs as unknown as Parameters<Queue<T>["addBulk"]>[0],
      ),
      timeout,
    ]);
  } catch (err) {
    if (!deps.queue) {
      const stale = singletons.get(name);
      singletons.delete(name);
      void stale?.close().catch(() => {});
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Une synchro par connexion. Cle de deduplication gardee jusqu'a la fin du job :
// une demande pendant une synchro en cours est sans objet.
export async function enqueuePlatformSync(
  connectionIds: string[],
  deps: EnqueueDeps<PlatformSyncJob> = {},
): Promise<void> {
  await addBulkBounded(
    PLATFORM_SYNC_QUEUE,
    connectionIds.map((connectionId) => ({
      name: "sync",
      data: { connectionId },
      opts: {
        deduplication: { id: `sync:${connectionId}` },
        attempts: 3,
        backoff: { type: "exponential", delay: 60_000 },
        removeOnComplete: { age: 86_400, count: 1000 },
        removeOnFail: { age: 604_800 },
      },
    })),
    deps,
  );
}

// Un job par jeu : l'echec d'un jeu n'annule pas les autres.
export async function enqueueAchievementsSync(
  jobs: AchievementsSyncJob[],
  deps: EnqueueDeps<AchievementsSyncJob> = {},
): Promise<void> {
  await addBulkBounded(
    ACHIEVEMENTS_SYNC_QUEUE,
    jobs.map((data) => ({
      name: "achievements",
      data,
      opts: {
        deduplication: { id: `ach:${data.userGameId}` },
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: { age: 86_400, count: 5000 },
        removeOnFail: { age: 604_800 },
      },
    })),
    deps,
  );
}

export async function closeQueues(): Promise<void> {
  const all = [...singletons.values()];
  singletons.clear();
  await Promise.all(all.map((q) => q.close()));
}

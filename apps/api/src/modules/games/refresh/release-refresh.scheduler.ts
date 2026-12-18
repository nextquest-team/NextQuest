// Rafraichissement quotidien des sorties, declenche par la planification BullMQ
// (lib/jobs/schedulers.ts). Le verrou Redis reste : il garantit un seul run meme
// si un job est rejoue ; TTL largement superieur a la duree max d'un run pour
// eviter tout deadlock apres un crash.
import { redis } from "../../../lib/redis.js";
import { refreshUpcomingReleases, type RefreshSummary } from "./release-refresh.service.js";

export const RELEASE_REFRESH_LOCK_KEY = "locks:release-refresh";
const LOCK_TTL_SECONDS = 3600;

export async function runReleaseRefreshWithLock(
  log: { info: (obj: object, msg?: string) => void },
  run: () => Promise<RefreshSummary> = () => refreshUpcomingReleases(),
): Promise<RefreshSummary | null> {
  const acquired = await redis.set(RELEASE_REFRESH_LOCK_KEY, "1", "EX", LOCK_TTL_SECONDS, "NX");
  if (acquired !== "OK") {
    log.info({}, "refresh sorties : verrou deja pris, run saute");
    return null;
  }
  try {
    const summary = await run();
    log.info(summary, "refresh sorties termine");
    return summary;
  } finally {
    await redis.del(RELEASE_REFRESH_LOCK_KEY);
  }
}

// Planification du refresh : cron quotidien a RELEASE_REFRESH_HOUR (defaut 6), ou
// null si RELEASE_REFRESH_ENABLED n'est pas "true". Une heure invalide ("6h")
// coupe aussi la planification (invalid: true) plutot que de lancer un cron faux.
export function releaseRefreshSchedule(env: NodeJS.ProcessEnv): {
  pattern: string | null;
  invalid: boolean;
} {
  if (env.RELEASE_REFRESH_ENABLED !== "true") return { pattern: null, invalid: false };
  const hour = Number(env.RELEASE_REFRESH_HOUR ?? "6");
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return { pattern: null, invalid: true };
  }
  return { pattern: `0 ${hour} * * *`, invalid: false };
}

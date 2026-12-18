import { UnrecoverableError, type Job } from "bullmq";
import { db, connectedServices, services } from "@nextquest/db";
import { eq } from "drizzle-orm";
import { getAdapter } from "../../modules/platforms/core/platform-registry.js";
import { saveAchievements } from "../../modules/platforms/core/achievements.service.js";
import { PlatformAccessError } from "../../modules/platforms/core/platform-errors.js";
import type { ExternalAchievement } from "../../modules/platforms/core/platform-adapter.js";
import "../../modules/platforms/adapters.js";
import type { JobLogger } from "./igdb-enrich.processor.js";
import type { AchievementsSyncJob } from "./queues.js";

export type AchievementsProcessorDeps = {
  save: (
    userGameId: string,
    marker: string | null,
    achievements: ExternalAchievement[] | null,
  ) => Promise<void>;
};
const defaultDeps: AchievementsProcessorDeps = { save: saveAchievements };

// Un job = les succes d'un jeu pour un joueur.
export async function processAchievementsSync(
  job: Pick<Job<AchievementsSyncJob>, "data" | "removeDeduplicationKey">,
  log: JobLogger,
  deps: AchievementsProcessorDeps = defaultDeps,
): Promise<void> {
  // Des le debut : une demande arrivee pendant ce job doit en creer un second,
  // le joueur a peut-etre debloque un succes entre-temps.
  await job.removeDeduplicationKey();

  const { userGameId, connectionId, externalId, platformCode, progressMarker } = job.data;

  const [conn] = await db
    .select({
      userId: connectedServices.userId,
      externalUserId: connectedServices.externalUserId,
      serviceCode: services.code,
    })
    .from(connectedServices)
    .innerJoin(services, eq(services.id, connectedServices.serviceId))
    .where(eq(connectedServices.id, connectionId))
    .limit(1);
  if (!conn) {
    log.info({ connectionId }, "succes : compte delie, rien a faire");
    return;
  }

  const adapter = getAdapter(conn.serviceCode);
  if (!adapter.fetchAchievements) return;

  let achievements: ExternalAchievement[] | null;
  try {
    achievements = await adapter.fetchAchievements(
      {
        userId: conn.userId,
        connectionId,
        externalUserId: conn.externalUserId,
      },
      // Seuls l'identifiant et la plateforme servent a l'adaptateur.
      { externalId, name: "", platformCode, playtimeMinutes: null, progressMarker },
    );
  } catch (err) {
    // Profil prive ou acces refuse : reessayer ne change rien.
    if (err instanceof PlatformAccessError) throw new UnrecoverableError(err.message);
    throw err;
  }
  await deps.save(userGameId, progressMarker, achievements);
}

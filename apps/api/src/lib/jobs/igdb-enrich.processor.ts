import type { Job } from "bullmq";
import { enrichGames } from "../../modules/games/igdb/igdb.service.js";
import { generateRecommendations } from "../../modules/recommendations/generate.js";
import type { IgdbEnrichJob } from "./igdb-enrich.queue.js";

export type JobLogger = {
  info: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
};

export type EnrichProcessorDeps = {
  enrichGames: typeof enrichGames;
  generateRecommendations: typeof generateRecommendations;
};

const defaultDeps: EnrichProcessorDeps = { enrichGames, generateRecommendations };

export async function processIgdbEnrich(
  job: Pick<Job<IgdbEnrichJob>, "data" | "removeDeduplicationKey">,
  log: JobLogger,
  deps: EnrichProcessorDeps = defaultDeps,
): Promise<void> {
  // Avant tout : des que le job demarre, les nouveaux ajouts doivent creer un
  // second job, sinon un jeu ajoute pendant ce run ne serait jamais enrichi.
  await job.removeDeduplicationKey();

  const { userId, thenRecommend } = job.data;
  const summary = await deps.enrichGames(userId ? { userId } : {});
  log.info({ userId, summary }, "enrichissement IGDB termine");

  if (thenRecommend && userId) {
    await deps.generateRecommendations(userId, log);
  }
}

import { db, connectedServices, services } from "@nextquest/db";
import { and, eq } from "drizzle-orm";
import type { LinkedAccount, PlatformAdapter } from "./platform-adapter.js";
import { getAdapter } from "./platform-registry.js";
import { importLibrary, type ImportResult } from "./library-import.service.js";
import { selectGamesNeedingAchievements } from "./achievements.service.js";
import { PlatformAccessError, ReauthRequiredError } from "./platform-errors.js";
import {
  enqueueAchievementsSync,
  type AchievementsSyncJob,
} from "../../../lib/jobs/queues.js";
import { enqueueIgdbEnrich } from "../../../lib/jobs/igdb-enrich.queue.js";

export const SYNC_ERROR_MAX_LENGTH = 500;
const GENERIC_SYNC_ERROR =
  "La synchronisation a echoue, elle sera retentee plus tard.";

type SyncLog = {
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

// Frontieres : la file de jobs (Redis). Injectables pour les tests.
export type SyncDeps = {
  enqueueAchievements: (jobs: AchievementsSyncJob[]) => Promise<void>;
  enqueueEnrich: (userId: string) => Promise<void>;
};

const defaultDeps: SyncDeps = {
  enqueueAchievements: (jobs) => enqueueAchievementsSync(jobs),
  enqueueEnrich: (userId) => enqueueIgdbEnrich(userId, { thenRecommend: true }),
};

export type SyncOutcome =
  // Connexion absente (compte delie) : rien a faire, pas une erreur.
  | { kind: "gone" }
  | { kind: "done"; userId: string; result: ImportResult; achievementsQueued: number };

// Message montre au joueur : jamais de trace ni de jeton, tronque a 500.
export function readableSyncError(err: unknown): string {
  const message =
    err instanceof PlatformAccessError || err instanceof ReauthRequiredError
      ? err.message
      : GENERIC_SYNC_ERROR;
  return message.slice(0, SYNC_ERROR_MAX_LENGTH);
}

// Synchronise la bibliotheque d'une connexion : lecture chez la plateforme,
// import, puis enfilement des succes a rafraichir et de l'enrichissement IGDB.
// Partage par le job `platform-sync` et par la route d'import Steam.
//
// - `last_sync_attempt_at` est ecrit au debut ; le statut final n'est ecrit que si
//   cette date est toujours la mienne, pour qu'un job perime n'ecrase pas un essai
//   plus recent.
// - Aucune suppression : un jeu absent de la nouvelle liste reste en collection.
// - Une erreur est relancee telle quelle ; l'appelant ecrit le statut `error`
//   (au dernier essai seulement, cf. markSyncFailure).
export async function runPlatformSync(
  connectionId: string,
  opts: {
    attemptAt?: Date;
    failOnEmpty?: boolean;
    adapter?: PlatformAdapter;
    deps?: Partial<SyncDeps>;
    log?: SyncLog;
  } = {},
): Promise<SyncOutcome> {
  const deps = { ...defaultDeps, ...opts.deps };
  const log = opts.log ?? console;
  const attemptAt = opts.attemptAt ?? new Date();

  const [row] = await db
    .select({
      userId: connectedServices.userId,
      serviceId: connectedServices.serviceId,
      externalUserId: connectedServices.externalUserId,
      serviceCode: services.code,
    })
    .from(connectedServices)
    .innerJoin(services, eq(services.id, connectedServices.serviceId))
    .where(eq(connectedServices.id, connectionId))
    .limit(1);
  if (!row) return { kind: "gone" };

  await db
    .update(connectedServices)
    .set({ lastSyncAttemptAt: attemptAt })
    .where(eq(connectedServices.id, connectionId));

  const adapter = opts.adapter ?? getAdapter(row.serviceCode);
  const account: LinkedAccount = {
    userId: row.userId,
    connectionId,
    externalUserId: row.externalUserId,
  };

  const games = await adapter.fetchLibrary(account, {
    failOnEmpty: opts.failOnEmpty ?? true,
  });
  const result = await importLibrary(row.userId, adapter, games, log);

  let achievementsQueued = 0;
  if (adapter.fetchAchievements) {
    const selected = await selectGamesNeedingAchievements(
      row.userId,
      row.serviceId,
      result.entries,
    );
    const jobs: AchievementsSyncJob[] = selected.map((e) => ({
      userGameId: e.userGameId,
      connectionId,
      externalId: e.externalId,
      platformCode: e.platformCode,
      progressMarker: e.progressMarker,
    }));
    try {
      await deps.enqueueAchievements(jobs);
      achievementsQueued = jobs.length;
    } catch (err) {
      // La bibliotheque est deja ecrite : un Redis en panne ne doit pas faire
      // echouer la synchro. Les marqueurs ne sont pas ecrits, la prochaine
      // synchro redemandera ces jeux.
      log.error({ err }, "Enfilement des succes echoue apres la synchro");
    }
  }

  // Enrichissement IGDB seulement si la synchro a cree des jeux : une re-sync de
  // nuit sans nouveaute ne regenere ni fiches ni recommandations.
  if (result.added > 0) {
    try {
      await deps.enqueueEnrich(row.userId);
    } catch (err) {
      log.error({ err }, "Enfilement de l'enrichissement post-synchro echoue");
    }
  }

  await db
    .update(connectedServices)
    .set({
      lastSyncStatus: "ok",
      lastSyncError: null,
      lastSyncedAt: new Date(),
    })
    .where(
      and(
        eq(connectedServices.id, connectionId),
        eq(connectedServices.lastSyncAttemptAt, attemptAt),
      ),
    );

  return { kind: "done", userId: row.userId, result, achievementsQueued };
}

// Ecrit un echec de synchro, garde par l'essai : sans `attemptAt` (job decroche
// avant d'avoir demarre) on ecrit sans garde.
export async function markSyncFailure(
  connectionId: string,
  status: "error" | "reauth_required",
  message: string,
  attemptAt?: Date,
): Promise<void> {
  await db
    .update(connectedServices)
    .set({
      lastSyncStatus: status,
      lastSyncError: message.slice(0, SYNC_ERROR_MAX_LENGTH),
    })
    .where(
      attemptAt
        ? and(
            eq(connectedServices.id, connectionId),
            eq(connectedServices.lastSyncAttemptAt, attemptAt),
          )
        : eq(connectedServices.id, connectionId),
    );
}

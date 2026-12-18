import { db, userGames, externalAchievements } from "@nextquest/db";
import { and, eq, sql } from "drizzle-orm";
import type { ExternalAchievement } from "./platform-adapter.js";

// Ecrit les succes d'un jeu et pose le marqueur de progression, en une transaction.
// - `achievements` null : le jeu n'a pas de succes sur la plateforme, on le marque
//   quand meme synchronise (0 ligne) pour ne pas le redemander.
// - Monotone : un succes debloque ne se reverrouille jamais (unlocked = ancien OR
//   nouveau, unlocked_at = COALESCE(ancien, nouveau)) et rien n'est supprime, meme
//   si la plateforme ne renvoie plus un succes.
// - La ligne user_games est verrouillee FOR KEY SHARE : sa suppression concurrente
//   attend la fin de la transaction, sinon l'insert echouerait sur la cle etrangere.
//   Ligne absente (jeu retire entre-temps) : sortie sans erreur.
export async function saveAchievements(
  userGameId: string,
  marker: string | null,
  achievements: ExternalAchievement[] | null,
): Promise<void> {
  await db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: userGames.id })
      .from(userGames)
      .where(eq(userGames.id, userGameId))
      .for("key share");
    if (locked.length === 0) return;

    if (achievements && achievements.length > 0) {
      await tx
        .insert(externalAchievements)
        .values(
          achievements.map((a) => ({
            userGameId,
            externalId: a.externalId,
            name: a.name,
            description: a.description,
            iconUrl: a.iconUrl,
            unlocked: a.unlocked,
            unlockedAt: a.unlockedAt,
            rarity: a.rarity === null ? null : String(a.rarity),
          })),
        )
        .onConflictDoUpdate({
          target: [externalAchievements.userGameId, externalAchievements.externalId],
          set: {
            name: sql`excluded.${sql.raw(externalAchievements.name.name)}`,
            description: sql`excluded.${sql.raw(externalAchievements.description.name)}`,
            iconUrl: sql`excluded.${sql.raw(externalAchievements.iconUrl.name)}`,
            rarity: sql`excluded.${sql.raw(externalAchievements.rarity.name)}`,
            unlocked: sql`${externalAchievements.unlocked} OR excluded.${sql.raw(externalAchievements.unlocked.name)}`,
            unlockedAt: sql`COALESCE(${externalAchievements.unlockedAt}, excluded.${sql.raw(externalAchievements.unlockedAt.name)})`,
          },
        });
    }

    await tx
      .update(userGames)
      .set({ achievementsSyncedAt: new Date(), achievementsSyncMarker: marker })
      .where(eq(userGames.id, userGameId));
  });
}

export interface AchievementCandidate {
  userGameId: string;
  externalId: string;
  platformCode: string;
  progressMarker: string | null;
}

// Parmi les jeux que l'import vient de toucher, ceux dont les succes sont a
// synchroniser : marqueur courant non nul ET different du marqueur stocke.
// On relit la base (et non l'entree) pour le marqueur stocke, et on filtre sur
// l'utilisateur et le service : un identifiant d'une autre ligne n'est jamais renvoye.
export async function selectGamesNeedingAchievements(
  userId: string,
  serviceId: string,
  candidates: AchievementCandidate[],
): Promise<AchievementCandidate[]> {
  const withMarker = candidates.filter((c) => c.progressMarker !== null);
  if (withMarker.length === 0) return [];
  const rows = await db
    .select({
      id: userGames.id,
      marker: userGames.achievementsSyncMarker,
    })
    .from(userGames)
    .where(and(eq(userGames.userId, userId), eq(userGames.serviceId, serviceId)));
  const stored = new Map(rows.map((r) => [r.id, r.marker]));
  return withMarker.filter(
    (c) => stored.has(c.userGameId) && stored.get(c.userGameId) !== c.progressMarker,
  );
}

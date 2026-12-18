import { games } from "@nextquest/db";
import { sql } from "drizzle-orm";
import {
  getOwnedGames,
  getSchemaForGame,
  getPlayerAchievements,
  getGlobalAchievementPercentages,
} from "./steam.client.js";
import { PlatformAccessError } from "../core/platform-errors.js";
import { mapSteamStatus } from "./steam.service.js";
import type {
  ExternalAchievement,
  ExternalGame,
  FetchLibraryOptions,
  LinkedAccount,
  PlatformAdapter,
  Tx,
} from "../core/platform-adapter.js";
import { registerAdapter } from "../core/platform-registry.js";

// Slug deterministe et unique : on suffixe l'appid (unique) pour eviter toute
// collision de slug entre deux jeux homonymes. IGDB pourra l'affiner plus tard.
function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "game";
}

export const steamAdapter: PlatformAdapter = {
  serviceCode: "steam",

  async fetchLibrary(
    account: LinkedAccount,
    options: FetchLibraryOptions = {},
  ): Promise<ExternalGame[]> {
    const owned = await getOwnedGames(
      account.externalUserId,
      process.env.STEAM_API_KEY ?? "",
    );
    // Steam renvoie une liste vide quand les details de jeu sont prives.
    if (owned.length === 0 && options.failOnEmpty) {
      throw new PlatformAccessError(
        "Aucun jeu recupere : rends les details de jeu de ton profil Steam publics.",
      );
    }
    return owned.map((g) => ({
      externalId: String(g.appid),
      name: g.name,
      platformCode: "pc",
      playtimeMinutes: g.playtimeMinutes,
      // Temps de jeu total : change des que le joueur joue. Null si jamais
      // lance (aucun succes debloque possible, pas d'appel a faire).
      progressMarker: g.playtimeMinutes > 0 ? String(g.playtimeMinutes) : null,
    }));
  },

  // Fusionne schema (noms, icones), succes du joueur et rarete globale.
  async fetchAchievements(
    account: LinkedAccount,
    game: ExternalGame,
  ): Promise<ExternalAchievement[] | null> {
    const apiKey = process.env.STEAM_API_KEY ?? "";
    const appid = Number(game.externalId);

    // Schema d'abord (en cache) : un jeu sans succes s'arrete ici, sans appel joueur.
    const schema = await getSchemaForGame(appid, apiKey);
    if (!schema) return null;
    const player = await getPlayerAchievements(
      account.externalUserId,
      appid,
      apiKey,
    );
    if (!player) return null;
    const rarity = await getGlobalAchievementPercentages(appid);

    const playerByName = new Map(player.map((p) => [p.apiname, p]));
    return schema.map((a) => {
      const mine = playerByName.get(a.name);
      return {
        externalId: a.name,
        name: a.displayName,
        description: a.description,
        iconUrl: a.icon,
        unlocked: mine?.achieved ?? false,
        unlockedAt:
          mine?.achieved && mine.unlockTime > 0
            ? new Date(mine.unlockTime * 1000)
            : null,
        rarity: rarity[a.name] ?? null,
      };
    });
  },

  // Upsert groupe des jeux par steam_appid. RETURNING renvoie aussi les lignes
  // mises a jour (ON CONFLICT DO UPDATE), donc on recupere l'id de chaque appid.
  async upsertGames(tx: Tx, items: ExternalGame[]) {
    const rows = await tx
      .insert(games)
      .values(
        items.map((g) => ({
          steamAppid: Number(g.externalId),
          title: g.name,
          slug: `${slugify(g.name)}-${g.externalId}`,
        })),
      )
      .onConflictDoUpdate({
        target: games.steamAppid,
        set: {
          title: sql.raw(`excluded.${games.title.name}`),
          updatedAt: new Date(),
        },
      })
      .returning({ id: games.id, steamAppid: games.steamAppid });

    const idByExternalId = new Map<string, string>();
    for (const row of rows) {
      if (row.steamAppid !== null) {
        idByExternalId.set(String(row.steamAppid), row.id);
      }
    }
    return idByExternalId;
  },

  // Statut base sur le temps de jeu TOTAL (voir mapSteamStatus).
  initialStatus(game: ExternalGame) {
    return mapSteamStatus(game.playtimeMinutes ?? 0);
  },
};

registerAdapter(steamAdapter);

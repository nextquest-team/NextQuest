import { games } from "@nextquest/db";
import { sql } from "drizzle-orm";
import { getOwnedGames } from "./steam.client.js";
import { mapSteamStatus } from "./steam.service.js";
import type {
  ExternalGame,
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

  async fetchLibrary(account: LinkedAccount): Promise<ExternalGame[]> {
    const owned = await getOwnedGames(
      account.externalUserId,
      process.env.STEAM_API_KEY ?? "",
    );
    return owned.map((g) => ({
      externalId: String(g.appid),
      name: g.name,
      platformCode: "pc",
      playtimeMinutes: g.playtimeMinutes,
    }));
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

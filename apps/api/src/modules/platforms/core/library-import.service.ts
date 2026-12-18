import { db, services, platforms, userGames } from "@nextquest/db";
import { eq, inArray, sql } from "drizzle-orm";
import type { ExternalGame, PlatformAdapter } from "./platform-adapter.js";

// Ligne user_games touchee par l'import, avec le marqueur de progression de la
// plateforme : sert a choisir les jeux dont les succes sont a synchroniser.
export interface ImportedEntry {
  userGameId: string;
  externalId: string;
  platformCode: string;
  progressMarker: string | null;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  // Lignes user_games reellement creees (un reimport ne compte pas).
  added: number;
  entries: ImportedEntry[];
}

type WarnLog = { warn: (obj: object, msg: string) => void };

// Upsert de la bibliotheque d'une plateforme dans games (via l'adaptateur) puis
// user_games (par user/game/platform). Idempotent : un reimport met a jour les
// heures jouees.
//
// Tout passe en requetes groupees (et non 2 par jeu) : une grosse biblio tient
// ainsi largement sous la contrainte de 3s, la ou des allers-retours en boucle
// l'auraient fait exploser.
export async function importLibrary(
  userId: string,
  adapter: PlatformAdapter,
  gamesToImport: ExternalGame[],
  log: WarnLog = console,
): Promise<ImportResult> {
  if (gamesToImport.length === 0) {
    return { imported: 0, skipped: 0, added: 0, entries: [] };
  }

  // Un meme jeu deux fois dans un INSERT ... ON CONFLICT leve une erreur
  // Postgres ("cannot affect row a second time"). On dedoublonne par
  // (externalId, plateforme), le dernier l'emporte : un meme jeu peut exister
  // sur deux plateformes d'un meme service.
  const unique = new Map<string, ExternalGame>();
  for (const g of gamesToImport) {
    unique.set(`${g.platformCode}:${g.externalId}`, g);
  }
  const items = [...unique.values()];

  const [service] = await db
    .select({ id: services.id })
    .from(services)
    .where(eq(services.code, adapter.serviceCode))
    .limit(1);
  if (!service) {
    throw new Error(
      `Service "${adapter.serviceCode}" introuvable (migration de reference manquante)`,
    );
  }

  // Un seul SELECT pour tous les codes de plateforme distincts.
  const codes = [...new Set(items.map((g) => g.platformCode))];
  const platformRows = await db
    .select({ id: platforms.id, code: platforms.code })
    .from(platforms)
    .where(inArray(platforms.code, codes));
  const platformIdByCode = new Map(platformRows.map((p) => [p.code, p.id]));

  // Une plateforme inconnue ne doit pas annuler l'import des autres : on ignore
  // ses jeux et on les compte.
  const known = items.filter((g) => platformIdByCode.has(g.platformCode));
  const skipped = items.length - known.length;
  if (skipped > 0) {
    log.warn(
      {
        service: adapter.serviceCode,
        skipped,
        platforms: codes.filter((c) => !platformIdByCode.has(c)),
      },
      "Jeux ignores a l'import : plateforme inconnue",
    );
  }
  if (known.length === 0) {
    return { imported: 0, skipped, added: 0, entries: [] };
  }

  // Transaction : un import est tout-ou-rien, jamais a moitie ecrit.
  const { added, entries } = await db.transaction(async (tx) => {
    // Un meme jeu possede sur deux plateformes (PS4 et PS5) n'est qu'une
    // ligne de games : on ne le passe qu'une fois a l'adaptateur, sinon
    // l'INSERT ... ON CONFLICT toucherait deux fois la meme ligne.
    const oneByExternalId = [
      ...new Map(known.map((g) => [g.externalId, g])).values(),
    ];
    const gameIdByExternalId = await adapter.upsertGames(tx, oneByExternalId);

    const rows = await tx
      .insert(userGames)
      .values(
        known.map((g) => ({
          userId,
          gameId: gameIdByExternalId.get(g.externalId)!,
          serviceId: service.id,
          platformId: platformIdByCode.get(g.platformCode)!,
          playtimeMinutes: g.playtimeMinutes,
          // Classification initiale sans friction : l'user n'ajuste que les
          // exceptions (termines / abandonnes).
          status: adapter.initialStatus(g),
        })),
      )
      .onConflictDoUpdate({
        target: [userGames.userId, userGames.gameId, userGames.platformId],
        set: {
          // status et excluded_at volontairement absents du set : un reimport
          // ne doit jamais reecrire le statut ajuste par l'user, ni reactiver
          // un jeu que l'user a explicitement ignore de sa collection.
          // COALESCE : une plateforme qui ne donne pas le temps de jeu (null)
          // ne doit pas effacer une valeur deja connue.
          playtimeMinutes: sql`COALESCE(excluded.${sql.raw(userGames.playtimeMinutes.name)}, ${userGames.playtimeMinutes})`,
          // Une ligne ajoutee a la main (service_id nul) est rattachee au service
          // a l'import ; une ligne deja rattachee garde son service.
          serviceId: sql`COALESCE(${userGames.serviceId}, excluded.${sql.raw(userGames.serviceId.name)})`,
          updatedAt: new Date(),
        },
      })
      // xmax = 0 : la ligne vient d'etre inseree (et non mise a jour par le conflit).
      .returning({
        id: userGames.id,
        gameId: userGames.gameId,
        platformId: userGames.platformId,
        inserted: sql<boolean>`(xmax = 0)`,
      });

    // RETURNING ne garantit pas l'ordre : on rattache par (jeu, plateforme).
    const sourceByKey = new Map(
      known.map((g) => [
        `${gameIdByExternalId.get(g.externalId)}:${platformIdByCode.get(g.platformCode)}`,
        g,
      ]),
    );
    const entries: ImportedEntry[] = [];
    for (const row of rows) {
      const g = sourceByKey.get(`${row.gameId}:${row.platformId}`);
      if (!g) continue;
      entries.push({
        userGameId: row.id,
        externalId: g.externalId,
        platformCode: g.platformCode,
        progressMarker: g.progressMarker ?? null,
      });
    }
    return { added: rows.filter((r) => r.inserted).length, entries };
  });

  return { imported: known.length, skipped, added, entries };
}

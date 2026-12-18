// Service de decouverte IGDB : proxy live + cache Redis (read-through).
// Sert le feed "a venir" et le detail d'un jeu sans persister en BDD (on hydrate
// le catalogue uniquement quand un user ajoute un jeu a sa collection).
// Deps injectables (token, client, cache, horloge) pour des tests sans Redis ni reseau.
import {
  fetchUpcoming,
  fetchGameDetail,
  fetchGamesByIds,
  fetchGamesByDeveloper,
  searchGamesByName,
  type UpcomingQuery,
  type IgdbGame,
  type IgdbSearchGame,
} from "./igdb.client.js";
import { getTwitchToken } from "./igdb.auth.js";
import { redis } from "../../../lib/redis.js";
import { db, userGames, games, platforms } from "@nextquest/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import {
  toUpcomingGameDTO,
  toGameDetailDTO,
  toSearchResultDTO,
  type UpcomingGameDTO,
  type GameDetailDTO,
  type IgdbSearchResult,
  type IgdbSearchResultBase,
  type LocalPlatformRef,
} from "./igdb.dto.js";
import type { UpcomingQueryInput } from "./igdb.schemas.js";
import { sharesGenreOrTheme, contentSimilarity, normalizeGameTitle, type GameForSimilarity } from "../../recommendations/similarity.js";

// TTL : la liste "a venir" bouge peu (1h) ; le detail d'un jeu encore moins (24h).
// La recherche par nom partage le TTL "a venir" : resultats stables sur l'heure,
// evite de re-frapper IGDB a chaque frappe similaire cote autocomplete front.
const UPCOMING_TTL = 3600;
const DETAIL_TTL = 86400;
const SEARCH_TTL = 3600;

// Taille de chacun des deux pools de candidats bruts recuperes aupres d'IGDB
// (cf. searchGamesByName -- fusion de deux requetes), avant filtrage par type
// et reclassement par pertinence/popularite (cf. rankAndFilterCandidates).
// La recherche IGDB brute est triee par pertinence texte pure : sans marge, des
// jeux connus se retrouvent noyes derriere des DLC/bundles/jeux obscurs.
const SEARCH_POOL_SIZE = 50;

// Game_type IGDB "jeu jouable" conserves dans les resultats de recherche :
// main_game=0, standalone_expansion=4, remake=8, remaster=9, expanded_game=10, port=11.
// Exclus : dlc=1, expansion=2, bundle=3, mod=5, episode=6, season=7, fork=12, pack=13, update=14.
// Note : le champ `category` d'IGDB est deprecie et renvoie toujours null en pratique
// sur /games -- c'est `game_type` qu'il faut filtrer (cf. igdb.client.ts).
const SEARCHABLE_GAME_TYPES = new Set([0, 4, 8, 9, 10, 11]);

// Popularite = somme total_rating_count + hypes : le seul signal fiable observe
// sur la recherche IGDB par nom (rating_count) plus les anticipations (hypes)
// pour les jeux pas encore sortis/notes. `follows` est toujours null sur cet
// endpoint en pratique, donc ecarte (cf. igdb.client.ts).
function popularityScore(g: IgdbSearchResultBase): number {
  return (g.totalRatingCount ?? 0) + (g.hypes ?? 0);
}

// Filtre les non-jeux (DLC/bundles/mods/...) et les editions (Deluxe/Ultimate/...
// via version_parent, qui remontent surtout par le pool A "search" -- le pool B
// les exclut deja cote IGDB), puis classe par PURE popularite decroissante et
// coupe au top `limit`. On ne booste PAS les matchs exacts du nom : en pratique
// le jeu recherche est aussi le plus populaire (Elden Ring, The Sims 4...), et
// booster l'exact enterrait le canonique sous un homonyme obscur ("Zelda" 1989
// devant Breath of the Wild, "Cyberpunk" 2019 devant Cyberpunk 2077). Un candidat
// sans game_type connu est garde par prudence. Tri stable : a score egal, l'ordre
// de pertinence IGDB d'origine est conserve.
function rankAndFilterCandidates(
  candidates: IgdbSearchResultBase[],
  limit: number,
): IgdbSearchResultBase[] {
  return candidates
    .filter(
      (g) =>
        (g.gameType == null || SEARCHABLE_GAME_TYPES.has(g.gameType)) && g.versionParent == null,
    )
    .map((g, index) => ({ g, index }))
    .sort((a, b) => {
      const scoreDiff = popularityScore(b.g) - popularityScore(a.g);
      if (scoreDiff !== 0) return scoreDiff;
      return a.index - b.index;
    })
    .slice(0, limit)
    .map(({ g }) => g);
}

export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", ttl: number): Promise<unknown>;
}

// Ligne brute renvoyee par la requete DB : garde igdbId pour construire la map
// de mapping cote appelant (LocalPlatformRef expose seulement id+name au front).
export type LocalPlatformWithIgdbId = LocalPlatformRef & { igdbId: number };

export interface DiscoveryDeps {
  getToken(): Promise<string>;
  fetchUpcoming: typeof fetchUpcoming;
  fetchGameDetail: typeof fetchGameDetail;
  fetchGamesByIds: typeof fetchGamesByIds;
  fetchGamesByDeveloper: typeof fetchGamesByDeveloper;
  // Signature reduite par rapport au client (pas de fetchImpl : ce param n'a de
  // sens que pour les tests unitaires du client lui-meme, pas pour cette
  // injection de dependances). `upcomingAfterEpoch` porte le scope=upcoming.
  searchGamesByName(
    query: string,
    limit: number,
    token: string,
    clientId: string,
    upcomingAfterEpoch?: number | null,
  ): Promise<IgdbSearchGame[]>;
  findOwnedIgdbIds(userId: string, igdbIds: number[]): Promise<Set<number>>;
  findPlatformsByIgdbIds(igdbIds: number[]): Promise<LocalPlatformWithIgdbId[]>;
  cache: CacheStore;
  now(): Date;
}

// Croise user_games <-> games.igdbId pour ce user, limite aux candidats de la
// recherche en cours. Source de verite "deja en collection" = user_games (pas un
// flag stocke sur `games`, qui est un catalogue partage entre users).
async function findOwnedIgdbIds(
  userId: string,
  igdbIds: number[],
): Promise<Set<number>> {
  if (igdbIds.length === 0) return new Set();
  const rows = await db
    .select({ igdbId: games.igdbId })
    .from(userGames)
    .innerJoin(games, eq(userGames.gameId, games.id))
    .where(and(eq(userGames.userId, userId), inArray(games.igdbId, igdbIds)));
  return new Set(
    rows.map((r) => r.igdbId).filter((id): id is number => id != null),
  );
}

// Mappe des ids de plateformes IGDB vers nos plateformes locales (une seule
// requete pour tous les resultats de la recherche en cours). Les plateformes
// sans igdb_id renseigne (ex: Steam Deck) ne peuvent jamais matcher, ce qui est
// le comportement voulu : on ne propose que ce qu'IGDB confirme pour ce jeu.
async function findPlatformsByIgdbIds(igdbIds: number[]): Promise<LocalPlatformWithIgdbId[]> {
  if (igdbIds.length === 0) return [];
  const rows = await db
    .select({ id: platforms.id, name: platforms.name, igdbId: platforms.igdbId })
    .from(platforms)
    .where(and(isNotNull(platforms.igdbId), inArray(platforms.igdbId, igdbIds)));
  return rows.filter((r): r is LocalPlatformWithIgdbId => r.igdbId != null);
}

export function defaultDiscoveryDeps(): DiscoveryDeps {
  // Forme reduite de l'interface ioredis, suffisante ici et testable (mocks en test).
  const redisStore = redis as unknown as CacheStore & {
    get(k: string): Promise<string | null>;
    set(k: string, v: string, m: "EX", t: number): Promise<unknown>;
  };
  return {
    getToken: () =>
      getTwitchToken(
        process.env.TWITCH_CLIENT_ID ?? "",
        process.env.TWITCH_CLIENT_SECRET ?? "",
        redisStore,
      ),
    fetchUpcoming,
    fetchGameDetail,
    fetchGamesByIds,
    fetchGamesByDeveloper,
    searchGamesByName: (query, limit, token, clientId, upcomingAfterEpoch) =>
      searchGamesByName(query, limit, token, clientId, undefined, upcomingAfterEpoch),
    findOwnedIgdbIds,
    findPlatformsByIgdbIds,
    cache: redisStore,
    now: () => new Date(),
  };
}

const DAY_SECONDS = 86400;

// Jour YYYY-MM-DD -> secondes Unix a minuit UTC.
function dayToEpoch(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / 1000;
}

// Morceau de cle de cache pour un filtre d'ids : trie pour que ?genre=31&genre=12
// et ?genre=12&genre=31 partagent la meme entree.
function idsKey(ids: number[] | undefined): string {
  return ids && ids.length > 0 ? [...ids].sort((a, b) => a - b).join(",") : "";
}

export async function getUpcomingGames(
  opts: UpcomingQueryInput,
  clientId: string = process.env.TWITCH_CLIENT_ID ?? "",
  deps: DiscoveryDeps = defaultDiscoveryDeps(),
): Promise<UpcomingGameDTO[]> {
  const nowEpoch = Math.floor(deps.now().getTime() / 1000);
  // Feed "a venir" : une periode commencee dans le passe part de maintenant.
  // La fin est incluse cote API (to=2027-01-31 garde le 31), d'ou +1 jour exclu.
  const fromEpoch = opts.from ? Math.max(nowEpoch, dayToEpoch(opts.from)) : undefined;
  const toEpoch = opts.to ? dayToEpoch(opts.to) + DAY_SECONDS : undefined;

  // v3 : les jeux portent leurs studios et editeurs (companies) -- versionner la
  // cle invalide d'un coup les entrees v2 au deploiement, sans flush manuel.
  // Les filtres font partie de la cle : un feed filtre ne doit jamais etre servi
  // a une autre combinaison de filtres. La periode y entre telle que demandee
  // (jours), pas en epoch, pour ne pas changer de cle a chaque seconde.
  const filters = [
    idsKey(opts.genre),
    idsKey(opts.platform),
    idsKey(opts.company),
    opts.from ?? "",
    opts.to ?? "",
  ].join("|");
  const key = `igdb:upcoming:v3:${opts.sort}:${opts.limit}:${opts.offset}${filters === "||||" ? "" : `:${filters}`}`;
  const cached = await deps.cache.get(key);
  if (cached) return JSON.parse(cached) as UpcomingGameDTO[];

  const token = await deps.getToken();
  const query: UpcomingQuery = {
    limit: opts.limit,
    offset: opts.offset,
    sort: opts.sort,
    genreIds: opts.genre,
    platformIds: opts.platform,
    companyIds: opts.company,
    fromEpoch,
    toEpoch,
  };
  const games = await deps.fetchUpcoming(query, nowEpoch, token, clientId);
  const dto = games.map(toUpcomingGameDTO);
  await deps.cache.set(key, JSON.stringify(dto), "EX", UPCOMING_TTL);
  return dto;
}

export async function getGameDetail(
  igdbId: number,
  clientId: string = process.env.TWITCH_CLIENT_ID ?? "",
  deps: DiscoveryDeps = defaultDiscoveryDeps(),
): Promise<GameDetailDTO | null> {
  const key = `igdb:game:${igdbId}`;
  const cached = await deps.cache.get(key);
  if (cached) return JSON.parse(cached) as GameDetailDTO;

  const token = await deps.getToken();
  const game = await deps.fetchGameDetail(igdbId, token, clientId);
  // On ne cache pas l'absence : un jeu peut apparaitre plus tard dans IGDB.
  if (!game) return null;

  // Charger les détails des similarGames IGDB pour permettre le re-ranking par similarité.
  // Si la requête échoue, on garde l'ordre IGDB en fallback.
  const similarGameDetails = new Map(
    (await deps.fetchGamesByIds(
      game.similarGames.map((s) => s.igdbId),
      token,
      clientId,
    ).catch(() => []))
      .map((g) => [g.igdbId, g]),
  );

  // Enrichir avec les jeux du meme developpeur (surfacer des pepites que IGDB ne liste pas).
  // Appliquer un plancher genre/theme : ne retenir un candidat meme-studio que s'il partage
  // au moins 1 genre OU 1 theme avec le jeu courant, pour exclure les cas "meme studio mais genre totalement different".
  // Appliquer un plafond : ne garder que top 3 par contentSimilarity au jeu courant,
  // apres dedup des re-editions (meme titre de base normalisé).
  // Fallback robuste : si l'appel échoue, garder la liste IGDB re-classée.
  if (game.developer) {
    try {
      const sameDeveloperGames = await deps.fetchGamesByDeveloper(
        game.developer,
        token,
        clientId,
      );
      const targetForFiltering: GameForSimilarity = {
        gameId: String(game.igdbId),
        genreIds: game.genres.map((g) => String(g.igdbId)),
        themeIds: game.themes.map((t) => String(t.igdbId)),
        developer: game.developer,
        publisher: game.publisher,
        igdbRating: game.rating,
      };

      // Etape 1 : filtrer par plancher genre/theme, puis dedup re-editions par meilleure similarite
      const filteredByGenre: GameForSimilarity[] = [];
      // titre normalisé -> { game, similarity } pour le meilleur candidat de ce titre
      const dedupByTitle = new Map<string, { game: IgdbGame; similarity: number }>();

      for (const sameDevGame of sameDeveloperGames) {
        // Exclure le jeu courant lui-même et eviter les doublons IGDB.
        if (sameDevGame.igdbId === game.igdbId || similarGameDetails.has(sameDevGame.igdbId)) {
          continue;
        }

        // Appliquer le plancher genre/theme
        const candidateForFiltering: GameForSimilarity = {
          gameId: String(sameDevGame.igdbId),
          genreIds: sameDevGame.genres.map((g) => String(g.igdbId)),
          themeIds: sameDevGame.themes.map((t) => String(t.igdbId)),
          developer: sameDevGame.developer,
          publisher: sameDevGame.publisher,
          igdbRating: sameDevGame.rating,
        };

        if (!sharesGenreOrTheme(targetForFiltering, candidateForFiltering)) {
          continue;
        }

        // Calculer la similarité de ce candidat au jeu courant
        const similarity = contentSimilarity(targetForFiltering, candidateForFiltering);

        // Dedup re-editions par titre normalisé : garder celui de meilleure similarite
        // (en cas d'égalité de similarité, départager par rating).
        const normalizedTitle = normalizeGameTitle(sameDevGame.name);
        const existing = dedupByTitle.get(normalizedTitle);
        if (
          !existing ||
          similarity > existing.similarity ||
          (similarity === existing.similarity && (sameDevGame.rating ?? 0) > (existing.game.rating ?? 0))
        ) {
          dedupByTitle.set(normalizedTitle, { game: sameDevGame, similarity });
        }

        filteredByGenre.push(candidateForFiltering);
      }

      // Etape 2 : plafonner a top 3 par contentSimilarity au jeu courant
      const uniqueByTitle = Array.from(dedupByTitle.values()).map(({ game, similarity }) => ({
        game,
        similarity,
      }));

      const topByGenreAndSim = uniqueByTitle
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 3)
        .map((item) => item.game);

      // Ajouter au map des similarites
      for (const sameDevGame of topByGenreAndSim) {
        similarGameDetails.set(sameDevGame.igdbId, sameDevGame);
      }
    } catch {
      // Echec silencieux : continuer avec la liste IGDB re-classée.
    }
  }

  const today = deps.now().toISOString().slice(0, 10);
  const dto = toGameDetailDTO(game, today, similarGameDetails);
  await deps.cache.set(key, JSON.stringify(dto), "EX", DETAIL_TTL);
  return dto;
}

// Recherche live par nom (autocomplete de l'ajout manuel cote front). Proxy IGDB +
// cache Redis court : la meme frappe redemandee dans l'heure ne re-tape pas le quota IGDB.
// Le cache ne stocke que la base (partageable entre users) : le flag "deja en
// collection" est calcule a chaque appel pour l'utilisateur courant, jamais cache.
export async function searchIgdbGames(
  query: string,
  userId: string,
  limit: number = 18,
  scope?: "upcoming",
  clientId: string = process.env.TWITCH_CLIENT_ID ?? "",
  deps: DiscoveryDeps = defaultDiscoveryDeps(),
): Promise<IgdbSearchResult[]> {
  // Le scope fait partie de la cle : un pool filtre "a venir" ne doit jamais
  // etre servi a l'autocomplete standard, et inversement.
  // v2 : meme raison que le feed upcoming (scope upcoming inclut les TBD).
  const key = `igdb:search:v2:${scope ?? "all"}:${query}:${limit}`;
  const cached = await deps.cache.get(key);

  let pool: IgdbSearchResultBase[];
  if (cached) {
    pool = JSON.parse(cached) as IgdbSearchResultBase[];
  } else {
    const token = await deps.getToken();
    // Pool de candidats bruts (au-dela du `limit` demande), cache tel quel : le
    // filtrage/reclassement ci-dessous depend de la requete courante et n'est
    // jamais cache, seul le pool brut IGDB l'est.
    const foundGames = await deps.searchGamesByName(
      query,
      SEARCH_POOL_SIZE,
      token,
      clientId,
      scope === "upcoming" ? Math.floor(deps.now().getTime() / 1000) : null,
    );
    pool = foundGames.map(toSearchResultDTO);
    await deps.cache.set(key, JSON.stringify(pool), "EX", SEARCH_TTL);
  }

  const base = rankAndFilterCandidates(pool, limit);

  const owned = await deps.findOwnedIgdbIds(
    userId,
    base.map((g) => g.igdbId),
  );

  // Mapping plateformes IGDB -> plateformes locales calcule apres lecture/ecriture
  // du cache (jamais cache lui-meme) : nos plateformes changent rarement, mais
  // rester a jour immediatement (ex: ajout d'un igdb_id) est plus correct qu'une
  // heure de latence, sans complexite supplementaire notable.
  const allPlatformIds = [...new Set(base.flatMap((g) => g.platformIds ?? []))];
  const localPlatforms = await deps.findPlatformsByIgdbIds(allPlatformIds);
  const platformsByIgdbId = new Map(localPlatforms.map((p) => [p.igdbId, { id: p.id, name: p.name }]));

  return base.map((g) => {
    const gamePlatforms = [
      ...new Map(
        (g.platformIds ?? [])
          .map((igdbId) => platformsByIgdbId.get(igdbId))
          .filter((p): p is LocalPlatformRef => p != null)
          .map((p) => [p.id, p] as const),
      ).values(),
    ].sort((a, b) => a.name.localeCompare(b.name));

    // gameType/totalRatingCount/hypes/versionParent ont servi au filtrage/classement
    // plus haut, jamais exposes au front : on construit IgdbSearchResult
    // explicitement plutot que par spread pour ne pas les laisser fuiter dans la reponse.
    return {
      igdbId: g.igdbId,
      name: g.name,
      coverUrl: g.coverUrl,
      releaseYear: g.releaseYear,
      alreadyInCollection: owned.has(g.igdbId),
      platforms: gamePlatforms,
    };
  });
}

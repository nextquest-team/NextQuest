import {
  db,
  recommendations,
  games,
  genres,
  gameGenres,
  userGames,
} from "@nextquest/db";
import { and, eq, isNull, isNotNull, lte, inArray, desc, count, sql } from "drizzle-orm";
import type { RECO_BUCKETS, FeedbackBody } from "./recommendations.schemas.js";
import {
  toRecommendationDTO,
  type RecommendationDTO,
  type GenreRef,
  type RecommendationRow,
} from "./recommendations.dto.js";
import { replenishRecommendations } from "./replenish.js";

type RecoBucket = (typeof RECO_BUCKETS)[number];

const RECO_FIELDS = {
  id: recommendations.id,
  bucket: recommendations.bucket,
  score: recommendations.score,
  reason: recommendations.reason,
  gameId: games.id,
  igdbId: games.igdbId,
  title: games.title,
  slug: games.slug,
  coverUrl: games.coverUrl,
  releaseDate: games.releaseDate,
  releaseStatus: games.releaseStatus,
  igdbRating: games.igdbRating,
  avgPlaytime: games.avgPlaytime,
} as const;

// Genres groupes par game_id (une requete IN, assemblage en memoire). Evite N+1.
async function genresByGame(
  gameIds: string[],
): Promise<Map<string, GenreRef[]>> {
  const map = new Map<string, GenreRef[]>();
  if (gameIds.length === 0) return map;
  const rows = await db
    .select({
      gameId: gameGenres.gameId,
      id: genres.id,
      name: genres.name,
      slug: genres.slug,
    })
    .from(gameGenres)
    .innerJoin(genres, eq(gameGenres.genreId, genres.id))
    .where(inArray(gameGenres.gameId, gameIds));
  for (const r of rows) {
    const list = map.get(r.gameId) ?? [];
    list.push({ id: r.id, name: r.name, slug: r.slug });
    map.set(r.gameId, list);
  }
  return map;
}

// Liste les recos d'un user, filtrables par bucket et paginees.
// Exclut les recos avec feedback (deja swipees).
// maxPlaytime (minutes, REC-04) ne garde que les jeux dont la duree moyenne est
// connue et tient dans ce temps : un jeu sans duree n'est jamais presente comme court.
export async function listRecommendations(params: {
  userId: string;
  bucket?: RecoBucket;
  limit: number;
  offset: number;
  maxPlaytime?: number;
}): Promise<{ items: RecommendationDTO[]; total: number }> {
  const { userId, bucket, limit, offset, maxPlaytime } = params;
  const conds = [
    eq(recommendations.userId, userId),
    isNull(recommendations.feedback),
  ];
  if (bucket) conds.push(eq(recommendations.bucket, bucket));
  if (maxPlaytime !== undefined) {
    conds.push(isNotNull(games.avgPlaytime), lte(games.avgPlaytime, maxPlaytime));
  }
  const where = and(...conds);

  // total robuste (jointure games : le filtre de duree porte sur le jeu)
  const [{ total }] = await db
    .select({ total: count() })
    .from(recommendations)
    .innerJoin(games, eq(recommendations.gameId, games.id))
    .where(where);
  if (total === 0) return { items: [], total: 0 };

  // Tri rotation : jamais-passes d'abord (skipped_at NULL), par score ; puis les
  // passes du plus ancien au plus recent. Quand tout le pool a ete passe, le plus
  // anciennement passe revient en tete -- il revient, mais pas tout de suite.
  const rows = await db
    .select(RECO_FIELDS)
    .from(recommendations)
    .innerJoin(games, eq(recommendations.gameId, games.id))
    .where(where)
    .orderBy(sql`${recommendations.skippedAt} asc nulls first`, desc(recommendations.score))
    .limit(limit)
    .offset(offset);

  const gameIds = rows.map((r) => r.gameId);
  const genresMap = await genresByGame(gameIds);
  const items = rows.map((r) =>
    toRecommendationDTO(
      r as RecommendationRow,
      genresMap.get(r.gameId) ?? [],
    ),
  );
  return { items, total };
}

// Retourne les recos groupees par bucket (un appel a listRecommendations par bucket).
// Si un bucket est a sec (0 reco sans feedback), appelle replenish pour l'approvisionner.
// Avec maxPlaytime, un bucket vide peut juste ne contenir aucun jeu court : on ne
// le recharge que s'il est vraiment a sec, sans filtre.
export async function getGroupedRecommendations(
  userId: string,
  limit: number,
  maxPlaytime?: number,
): Promise<{
  libraryUnplayed: RecommendationDTO[];
  discovery: RecommendationDTO[];
  upcoming: RecommendationDTO[];
}> {
  const list = (bucket: RecoBucket) =>
    listRecommendations({ userId, bucket, limit, offset: 0, maxPlaytime });

  const buckets: RecoBucket[] = ["library_unplayed", "discovery", "upcoming"];
  const results = await Promise.all(buckets.map(list));

  const dry = await Promise.all(
    buckets.map(async (bucket, i) => {
      if (results[i].total > 0) return false;
      if (maxPlaytime === undefined) return true;
      return (await countPending(userId, bucket)) === 0;
    }),
  );

  // Replenish des buckets a sec en parallele, puis relecture de ceux-la.
  await Promise.all(
    buckets.map(async (bucket, i) => {
      if (!dry[i]) return;
      await replenishRecommendations(userId, bucket);
      results[i] = await list(bucket);
    }),
  );

  return {
    libraryUnplayed: results[0].items,
    discovery: results[1].items,
    upcoming: results[2].items,
  };
}

// Recos encore sans feedback d'un bucket, tous jeux confondus.
async function countPending(userId: string, bucket: RecoBucket): Promise<number> {
  const [{ total }] = await db
    .select({ total: count() })
    .from(recommendations)
    .where(
      and(
        eq(recommendations.userId, userId),
        eq(recommendations.bucket, bucket),
        isNull(recommendations.feedback),
      ),
    );
  return total;
}

// Enregistre le feedback utilisateur (swipe) sur une reco.
// Retourne true si la reco a ete trouvee et mise a jour, false sinon.
// "added" (accepter la quete) met aussi le jeu dans la collection (issue #108),
// dans la meme transaction : web et mobile en profitent sans second appel.
export async function recordFeedback(
  userId: string,
  recoId: string,
  action: FeedbackBody["action"],
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(recommendations)
      .set({ feedback: action, feedbackAt: new Date() })
      .where(and(eq(recommendations.id, recoId), eq(recommendations.userId, userId)))
      .returning({ gameId: recommendations.gameId });
    if (!updated) return false;
    if (action === "added") await addAcceptedGame(tx, userId, updated.gameId);
    return true;
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Met le jeu d'une quete acceptee dans la collection :
// - deja present et visible (quelle que soit la plateforme) : rien a faire ;
// - present mais ignore : on le reactive, statut et historique intacts ;
// - absent : nouvelle ligne "a faire", sans plateforme ni service (ajout manuel).
// La contrainte unique (user, jeu, plateforme) ne protege pas les lignes sans
// plateforme (NULL distincts pour Postgres). Le verrou consultatif, pris par
// couple user + jeu et relache au commit, serialise deux acceptations
// simultanees (double clic, meme jeu propose dans deux buckets) : la seconde
// attend la premiere et voit sa ligne.
async function addAcceptedGame(tx: Tx, userId: string, gameId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`collection:${userId}:${gameId}`}, 0))`,
  );
  const owned = await tx
    .select({ id: userGames.id, excludedAt: userGames.excludedAt })
    .from(userGames)
    .where(and(eq(userGames.userId, userId), eq(userGames.gameId, gameId)))
    .orderBy(sql`${userGames.excludedAt} desc nulls first`);
  if (owned.length === 0) {
    await tx.insert(userGames).values({ userId, gameId, status: "backlog" });
    return;
  }
  const [first] = owned;
  if (first.excludedAt === null) return;
  // Toutes ignorees : on reactive la derniere ignoree.
  await tx.update(userGames).set({ excludedAt: null }).where(eq(userGames.id, first.id));
}

// Refresh : passe les recos affichees (skip) sans les decider, puis renvoie le set
// groupe a jour. 1 id = refresh d'une carte, plusieurs = refresh groupe. Ne stampe
// que les recos du user encore sans feedback (une reco deja decidee n'est pas "passable").
export async function refreshRecommendations(
  userId: string,
  skipIds: string[],
  limit: number,
  maxPlaytime?: number,
): Promise<Awaited<ReturnType<typeof getGroupedRecommendations>>> {
  if (skipIds.length > 0) {
    await db
      .update(recommendations)
      .set({ skippedAt: new Date() })
      .where(
        and(
          eq(recommendations.userId, userId),
          inArray(recommendations.id, skipIds),
          isNull(recommendations.feedback),
        ),
      );
  }
  return getGroupedRecommendations(userId, limit, maxPlaytime);
}

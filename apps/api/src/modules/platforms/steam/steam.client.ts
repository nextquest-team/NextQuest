// Wrapper minimal sur la Steam Web API. Une seule cle serveur (STEAM_API_KEY)
// sert pour tous les utilisateurs : on passe leur SteamID64 en parametre.

import { redis } from "../../../lib/redis.js";
import {
  PlatformAccessError,
  RetryablePlatformError,
} from "../core/platform-errors.js";

// Surchargeable via .env (mock en test d'integration), defaut = URL officielle.
const STEAM_API_BASE =
  process.env.STEAM_API_BASE ?? "https://api.steampowered.com";

type JsonFetchLike = (
  url: string,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface SteamOwnedGame {
  appid: number;
  name: string;
  playtimeMinutes: number;
  playtimeRecentMinutes: number;
}

export interface SteamPlayerSummary {
  personaName: string;
  avatarUrl: string | null;
}

// Bibliotheque possedee. Tableau vide si le profil a ses details de jeu en prive.
export async function getOwnedGames(
  steamId: string,
  apiKey: string,
  fetchImpl: JsonFetchLike = fetch,
): Promise<SteamOwnedGame[]> {
  const url = new URL(`${STEAM_API_BASE}/IPlayerService/GetOwnedGames/v1/`);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("steamid", steamId);
  url.searchParams.set("include_appinfo", "1");
  url.searchParams.set("include_played_free_games", "1");
  url.searchParams.set("format", "json");

  const res = await fetchImpl(url.toString());
  // Sur erreur Steam (429, 500, cle invalide...) on leve : sans ca, un tableau
  // vide serait interprete a tort comme "profil prive" cote appelant.
  if (!res.ok) {
    throw httpError("GetOwnedGames", res.status);
  }
  const data = (await res.json()) as {
    response?: {
      games?: Array<{ appid: number; name: string; playtime_forever: number; playtime_2weeks?: number }>;
    };
  };

  return (data.response?.games ?? []).map((g) => ({
    appid: g.appid,
    name: g.name,
    playtimeMinutes: g.playtime_forever ?? 0,
    playtimeRecentMinutes: g.playtime_2weeks ?? 0,
  }));
}

// Profil public (pseudo + avatar) pour afficher le compte lie.
export async function getPlayerSummary(
  steamId: string,
  apiKey: string,
  fetchImpl: JsonFetchLike = fetch,
): Promise<SteamPlayerSummary | null> {
  const url = new URL(`${STEAM_API_BASE}/ISteamUser/GetPlayerSummaries/v2/`);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("steamids", steamId);

  const res = await fetchImpl(url.toString());
  // Le pseudo/avatar est cosmetique : si Steam repond mal, on n'echoue pas la
  // liaison du compte pour autant, on renvoie juste null.
  if (!res.ok) return null;
  const data = (await res.json()) as {
    response?: { players?: Array<{ personaname: string; avatarfull?: string }> };
  };

  const player = data.response?.players?.[0];
  if (!player) return null;

  return {
    personaName: player.personaname,
    avatarUrl: player.avatarfull ?? null,
  };
}

// ---------------------------------------------------------------------------
// Succes (ISteamUserStats)
// ---------------------------------------------------------------------------

const CACHE_TTL_SECONDS = 24 * 60 * 60;

// Sous-ensemble de ioredis utilise ici : permet d'injecter un faux cache en test.
export interface SteamCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export interface SteamSchemaAchievement {
  name: string; // apiname, cle de fusion avec les succes du joueur
  displayName: string;
  description: string | null;
  icon: string | null;
}

export interface SteamPlayerAchievement {
  apiname: string;
  achieved: boolean;
  unlockTime: number; // secondes epoch, 0 = date inconnue
}

const ACCESS_MESSAGE =
  "Steam refuse l'acces aux succes : rends les details de jeu de ton profil publics.";

// Erreur HTTP -> erreur typee : 429 et 5xx se rejouent, 401/403 et autres 4xx non.
function httpError(label: string, status: number): Error {
  const message = `Steam ${label} a repondu HTTP ${status}`;
  if (status === 429 || status === 408 || status >= 500) {
    return new RetryablePlatformError(message);
  }
  return new PlatformAccessError(
    status === 401 || status === 403 ? ACCESS_MESSAGE : message,
  );
}

// Un echec reseau (fetch qui leve) est une panne passagere.
async function callSteam(
  label: string,
  url: URL,
  fetchImpl: JsonFetchLike,
): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> {
  try {
    return await fetchImpl(url.toString());
  } catch (err) {
    throw new RetryablePlatformError(
      `Steam ${label} injoignable : ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// Cache Redis best-effort : une panne Redis (lecture, ecriture ou JSON corrompu)
// ne doit jamais empecher la synchro, on retombe sur Steam.
async function cached<T>(
  cache: SteamCache,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  try {
    const hit = await cache.get(key);
    if (hit !== null) return JSON.parse(hit) as T;
  } catch {
    // ignore : on charge depuis Steam
  }
  const value = await load();
  try {
    await cache.set(key, JSON.stringify(value), "EX", CACHE_TTL_SECONDS);
  } catch {
    // ignore : le cache est facultatif
  }
  return value;
}

// Schema des succes d'un jeu (noms, descriptions, icones en francais).
// null = le jeu n'a aucun succes. Commun a tous les joueurs, donc mis en cache.
export function getSchemaForGame(
  appid: number,
  apiKey: string,
  fetchImpl: JsonFetchLike = fetch,
  cache: SteamCache = redis,
): Promise<SteamSchemaAchievement[] | null> {
  return cached(cache, `steam:schema:${appid}:fr`, async () => {
    const url = new URL(`${STEAM_API_BASE}/ISteamUserStats/GetSchemaForGame/v2/`);
    url.searchParams.set("key", apiKey);
    url.searchParams.set("appid", String(appid));
    url.searchParams.set("l", "french");
    const res = await callSteam("GetSchemaForGame", url, fetchImpl);
    if (!res.ok) throw httpError("GetSchemaForGame", res.status);
    const data = (await res.json()) as {
      game?: {
        availableGameStats?: {
          achievements?: Array<{
            name: string;
            displayName?: string;
            description?: string;
            icon?: string;
          }>;
        };
      };
    };
    const list = data.game?.availableGameStats?.achievements;
    if (!list || list.length === 0) return null;
    return list.map((a) => ({
      name: a.name,
      displayName: a.displayName ?? a.name,
      description: a.description ? a.description : null,
      icon: a.icon ? a.icon : null,
    }));
  });
}

// Succes du joueur pour un jeu. null = le jeu n'a pas de statistiques ("no stats").
export async function getPlayerAchievements(
  steamId: string,
  appid: number,
  apiKey: string,
  fetchImpl: JsonFetchLike = fetch,
): Promise<SteamPlayerAchievement[] | null> {
  const url = new URL(`${STEAM_API_BASE}/ISteamUserStats/GetPlayerAchievements/v1/`);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("steamid", steamId);
  url.searchParams.set("appid", String(appid));
  const res = await callSteam("GetPlayerAchievements", url, fetchImpl);

  let body: {
    playerstats?: {
      success?: boolean;
      error?: string;
      achievements?: Array<{ apiname: string; achieved: number; unlocktime?: number }>;
    };
  } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // corps absent ou illisible : on se fie au statut
  }
  const error = body.playerstats?.error;

  if (!res.ok) {
    if (res.status === 400 && error && /no stats/i.test(error)) return null;
    throw httpError("GetPlayerAchievements", res.status);
  }
  // Steam repond parfois 200 avec success:false (profil prive).
  if (body.playerstats?.success === false) {
    if (error && /no stats/i.test(error)) return null;
    throw new PlatformAccessError(ACCESS_MESSAGE);
  }
  return (body.playerstats?.achievements ?? []).map((a) => ({
    apiname: a.apiname,
    achieved: a.achieved === 1,
    unlockTime: a.unlocktime ?? 0,
  }));
}

// Rarete globale : nom du succes -> pourcentage de joueurs. Cosmetique : un
// refus renvoie une table vide, seule une panne passagere fait rejouer le job.
export function getGlobalAchievementPercentages(
  appid: number,
  fetchImpl: JsonFetchLike = fetch,
  cache: SteamCache = redis,
): Promise<Record<string, number>> {
  return cached(cache, `steam:rarity:${appid}`, async () => {
    const url = new URL(
      `${STEAM_API_BASE}/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/`,
    );
    url.searchParams.set("gameid", String(appid));
    const res = await callSteam("GetGlobalAchievementPercentagesForApp", url, fetchImpl);
    if (!res.ok) {
      const err = httpError("GetGlobalAchievementPercentagesForApp", res.status);
      if (err instanceof RetryablePlatformError) throw err;
      return {};
    }
    const data = (await res.json()) as {
      achievementpercentages?: {
        achievements?: Array<{ name: string; percent: number | string }>;
      };
    };
    const out: Record<string, number> = {};
    for (const a of data.achievementpercentages?.achievements ?? []) {
      const pct = Number(a.percent);
      if (Number.isFinite(pct)) out[a.name] = pct;
    }
    return out;
  });
}

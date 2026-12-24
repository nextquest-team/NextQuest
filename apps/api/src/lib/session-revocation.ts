import { redis } from "./redis.js";

// Revocation des jetons d'acces : on note, par utilisateur, l'instant (ms) avant
// lequel tout jeton d'acces est refuse. La cle vit un peu plus que la duree d'un
// jeton (15 min) : au-dela, plus aucun jeton emis avant n'est valide de toute facon.
const KEY_TTL_SECONDS = 960;
export const REVOCATION_READ_TIMEOUT_MS = 100;

interface WarnLogger {
  warn(obj: unknown, msg?: string): void;
}

export function revokedBeforeKey(userId: string): string {
  return `auth:revoked-before:${userId}`;
}

// A appeler APRES le commit de la transaction qui a invalide le compte. Un
// echec Redis ne doit pas faire echouer la requete : les sessions sont deja
// revoquees en base, seule la fenetre residuelle de 15 min reste ouverte.
export async function revokeAccessTokensBefore(
  userId: string,
  atMs: number = Date.now(),
  log?: WarnLogger,
): Promise<boolean> {
  try {
    await redis.set(revokedBeforeKey(userId), String(atMs), "EX", KEY_TTL_SECONDS);
    return true;
  } catch (err) {
    log?.warn({ err }, "ecriture de la revocation des jetons d'acces impossible");
    return false;
  }
}

// Lecture bornee a 100 ms : Redis lent ou en panne ne doit pas bloquer toute
// l'API. Dans ce cas on renvoie null (rien a opposer) et on journalise.
export async function getRevokedBefore(userId: string, log?: WarnLogger): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), REVOCATION_READ_TIMEOUT_MS);
  });
  try {
    const read = Promise.resolve(redis.get(revokedBeforeKey(userId)));
    // Si le timeout gagne, la lecture continue en arriere-plan : on absorbe son erreur eventuelle.
    read.catch(() => undefined);
    const result = await Promise.race([read, timeout]);
    if (result === "timeout") {
      log?.warn({ userId }, "lecture de la revocation trop lente, requete acceptee");
      return null;
    }
    if (result === null) return null;
    const value = Number(result);
    return Number.isFinite(value) ? value : null;
  } catch (err) {
    log?.warn({ err }, "lecture de la revocation impossible, requete acceptee");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

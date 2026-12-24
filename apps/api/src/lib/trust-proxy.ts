// TRUST_PROXY : nombre de reverse proxies devant l'API. Absent, vide ou 0 : aucun
// proxy de confiance, request.ip est l'adresse de la socket. Sinon on fait
// confiance aux N derniers sauts (hop 0 = le pair connecte a la socket) ; les
// types de Fastify n'acceptent pas l'entier directement, d'ou la fonction.
export type TrustProxySetting = false | ((address: string, hop: number) => boolean);

export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const value = raw?.trim();
  if (!value) return false;
  const hops = Number(value);
  if (!Number.isInteger(hops) || hops < 0) {
    throw new Error("TRUST_PROXY doit etre un entier (nombre de proxies) ou etre vide");
  }
  if (hops === 0) return false;
  return (_address, hop) => hop < hops;
}

import type { ConnectionOptions } from "bullmq";

// BullMQ embarque son propre ioredis : on lui passe des options (pas une instance
// du client de lib/redis.ts) pour ne pas partager de connexion ni de typage.
// Deux profils, parce que les deux usages veulent l'inverse l'un de l'autre :
// - worker : maxRetriesPerRequest null, il attend Redis aussi longtemps qu'il faut ;
// - producteur : enableOfflineQueue false, un ajout echoue tout de suite si Redis est
//   tombe au lieu de bloquer la requete HTTP en attendant la reconnexion.
function baseOptions(): ConnectionOptions & Record<string, unknown> {
  const raw = process.env.REDIS_URL;
  if (!raw) throw new Error("REDIS_URL is not set");
  const url = new URL(raw);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
  };
}

export function workerConnection(): ConnectionOptions {
  return { ...baseOptions(), maxRetriesPerRequest: null };
}

export function producerConnection(): ConnectionOptions {
  return { ...baseOptions(), enableOfflineQueue: false };
}

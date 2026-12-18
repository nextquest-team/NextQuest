import { config } from "dotenv";
config({ path: "../../.env" });
import pino from "pino";
import { startWorkers } from "./lib/jobs/workers.js";

// Processus separe de l'API : il consomme les files BullMQ (enrichissement IGDB...).
const log = pino({
  transport: process.env.NODE_ENV === "production" ? undefined : { target: "pino-pretty" },
});

// Le worker integre a l'API est actif par defaut : le lancer en plus de ce
// processus doublerait les workers (et la limite IGDB serait depassee).
if (process.env.JOBS_INLINE_WORKER !== "false") {
  log.warn(
    "JOBS_INLINE_WORKER n'est pas a false : si l'API tourne aussi, deux workers consomment les jobs",
  );
}
const handle = startWorkers(log);
log.info("worker demarre");

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, "arret du worker");
  await handle.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

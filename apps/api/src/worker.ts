import { config } from "dotenv";
config({ path: "../../.env" });
import pino from "pino";
import { startWorkers } from "./lib/jobs/workers.js";

// Processus separe de l'API : il consomme les files BullMQ (enrichissement IGDB...).
const log = pino({
  transport: process.env.NODE_ENV === "production" ? undefined : { target: "pino-pretty" },
});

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

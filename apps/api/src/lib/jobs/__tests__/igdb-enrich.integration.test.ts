import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Worker } from "bullmq";
import { createIgdbEnrichQueue, enqueueIgdbEnrich, IGDB_ENRICH_QUEUE, type IgdbEnrichJob } from "../igdb-enrich.queue.js";
import { workerConnection } from "../connection.js";
import { processIgdbEnrich } from "../igdb-enrich.processor.js";

// BullMQ reel sur le Redis local. Prefixe unique : le Redis est partage avec d'autres
// equipes, on ne touche qu'a nos cles et on les supprime (obliterate) a la fin.
const prefix = `test-plateformes-${randomUUID()}`;
const queue = createIgdbEnrichQueue({ prefix });
const workers: Worker[] = [];

const log = { info: () => {}, error: () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(25);
  }
}

function startWorker(onRun: (job: { data: IgdbEnrichJob }) => Promise<void>) {
  const w = new Worker<IgdbEnrichJob>(
    IGDB_ENRICH_QUEUE,
    (job) =>
      processIgdbEnrich(job, log, {
        enrichGames: async () => {
          await onRun(job);
          return { scanned: 0, mapped: 0, enriched: 0, notFound: 0, failed: 0 };
        },
        generateRecommendations: async () => ({}) as never,
      }),
    { connection: workerConnection(), concurrency: 1, prefix },
  );
  workers.push(w);
  return w;
}

beforeAll(async () => {
  await queue.waitUntilReady();
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  await queue.obliterate({ force: true });
  await queue.close();
});

describe("file igdb-enrich (BullMQ reel)", () => {
  it("deux enfilements rapproches du meme utilisateur donnent un seul job traite", async () => {
    // Pas de worker au moment des ajouts : le job reste en attente, donc dedoublonne.
    await enqueueIgdbEnrich("dedup-user", { thenRecommend: false }, { queue });
    await enqueueIgdbEnrich("dedup-user", { thenRecommend: false }, { queue });
    expect(await queue.getWaitingCount()).toBe(1);

    let runs = 0;
    const w = startWorker(async (job) => {
      if (job.data.userId === "dedup-user") runs++;
    });
    await waitFor(() => runs >= 1);
    await sleep(300);
    expect(runs).toBe(1);
    await w.close();
  });

  it("un enfilement pendant qu'un job est actif cree un second job", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = 0;
    let runs = 0;
    const w = startWorker(async (job) => {
      if (job.data.userId !== "active-user") return;
      started++;
      if (started === 1) await gate;
      runs++;
    });

    await enqueueIgdbEnrich("active-user", { thenRecommend: false }, { queue });
    await waitFor(() => started === 1);
    // Le premier job est actif (bloque) : ce nouvel ajout ne doit pas etre avale.
    await enqueueIgdbEnrich("active-user", { thenRecommend: false }, { queue });
    release();

    await waitFor(() => runs === 2);
    expect(started).toBe(2);
    await w.close();
  });
});

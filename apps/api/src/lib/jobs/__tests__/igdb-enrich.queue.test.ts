import { describe, it, expect, vi } from "vitest";
import { enqueueIgdbEnrich } from "../igdb-enrich.queue.js";

// Faux Queue : frontiere Redis. Les options passees a add() sont le comportement teste.
function fakeQueue(add: (...args: unknown[]) => Promise<unknown>) {
  return { add: vi.fn(add), close: vi.fn().mockResolvedValue(undefined) };
}

describe("enqueueIgdbEnrich", () => {
  it("deduplique par utilisateur et par thenRecommend, avec retries exponentiels", async () => {
    const queue = fakeQueue(async () => ({}));
    await enqueueIgdbEnrich("u1", { thenRecommend: true }, { queue: queue as never });

    expect(queue.add).toHaveBeenCalledWith(
      "enrich",
      { userId: "u1", thenRecommend: true },
      {
        deduplication: { id: "enrich:u1:true" },
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: { age: 86_400, count: 1000 },
        removeOnFail: { age: 604_800 },
      },
    );
  });

  it("un ajout simple ne partage pas la cle d'un job d'import qui enchaine les recos", async () => {
    const queue = fakeQueue(async () => ({}));
    await enqueueIgdbEnrich("u1", { thenRecommend: false }, { queue: queue as never });
    const opts = queue.add.mock.calls[0]![2] as { deduplication: { id: string } };
    expect(opts.deduplication.id).toBe("enrich:u1:false");
  });

  it("le catalogue entier (userId null) a sa propre cle", async () => {
    const queue = fakeQueue(async () => ({}));
    await enqueueIgdbEnrich(null, { thenRecommend: false }, { queue: queue as never });
    const opts = queue.add.mock.calls[0]![2] as { deduplication: { id: string } };
    expect(opts.deduplication.id).toBe("enrich:all:false");
  });

  it("remonte l'erreur de Redis et declenche la remise a zero du singleton", async () => {
    const queue = fakeQueue(async () => {
      throw new Error("Stream isn't writeable");
    });
    const onFailure = vi.fn();
    await expect(
      enqueueIgdbEnrich("u1", { thenRecommend: true }, { queue: queue as never, onFailure }),
    ).rejects.toThrow("Stream isn't writeable");
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it("abandonne apres le delai quand Redis ne repond pas (demarrage a froid)", async () => {
    const queue = fakeQueue(() => new Promise(() => {}));
    const onFailure = vi.fn();
    await expect(
      enqueueIgdbEnrich(
        "u1",
        { thenRecommend: true },
        { queue: queue as never, timeoutMs: 20, onFailure },
      ),
    ).rejects.toThrow("Redis ne repond pas");
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it("ne remet pas le singleton a zero quand l'ajout reussit", async () => {
    const queue = fakeQueue(async () => ({}));
    const onFailure = vi.fn();
    await enqueueIgdbEnrich("u1", { thenRecommend: true }, { queue: queue as never, onFailure });
    expect(onFailure).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi } from "vitest";
import { processIgdbEnrich } from "../igdb-enrich.processor.js";

const summary = { scanned: 2, mapped: 2, enriched: 2, notFound: 0, failed: 0 };
const log = { info: vi.fn(), error: vi.fn() };

function setup(data: { userId: string | null; thenRecommend: boolean }) {
  const calls: string[] = [];
  const job = {
    data,
    removeDeduplicationKey: vi.fn(async () => {
      calls.push("removeDeduplicationKey");
      return true;
    }),
  };
  const deps = {
    enrichGames: vi.fn(async () => {
      calls.push("enrichGames");
      return summary;
    }),
    generateRecommendations: vi.fn(async () => {
      calls.push("generateRecommendations");
      return {} as never;
    }),
  };
  return { job, deps, calls };
}

describe("processIgdbEnrich", () => {
  it("libere la cle de deduplication avant d'enrichir (un ajout pendant le run cree un nouveau job)", async () => {
    const { job, deps, calls } = setup({ userId: "u1", thenRecommend: false });
    await processIgdbEnrich(job, log, deps as never);
    expect(calls).toEqual(["removeDeduplicationKey", "enrichGames"]);
  });

  it("enchaine les recommandations seulement si thenRecommend", async () => {
    const withReco = setup({ userId: "u1", thenRecommend: true });
    await processIgdbEnrich(withReco.job, log, withReco.deps as never);
    expect(withReco.calls).toEqual(["removeDeduplicationKey", "enrichGames", "generateRecommendations"]);
    expect(withReco.deps.generateRecommendations).toHaveBeenCalledWith("u1", log);

    const without = setup({ userId: "u1", thenRecommend: false });
    await processIgdbEnrich(without.job, log, without.deps as never);
    expect(without.deps.generateRecommendations).not.toHaveBeenCalled();
  });

  it("scope l'enrichissement a l'utilisateur, ou au catalogue entier si userId est null", async () => {
    const user = setup({ userId: "u1", thenRecommend: false });
    await processIgdbEnrich(user.job, log, user.deps as never);
    expect(user.deps.enrichGames).toHaveBeenCalledWith({ userId: "u1" });

    const all = setup({ userId: null, thenRecommend: false });
    await processIgdbEnrich(all.job, log, all.deps as never);
    expect(all.deps.enrichGames).toHaveBeenCalledWith({});
  });

  it("propage l'echec d'enrichGames (BullMQ rejoue) sans lancer les recos", async () => {
    const { job, deps } = setup({ userId: "u1", thenRecommend: true });
    deps.enrichGames.mockRejectedValueOnce(new Error("bdd"));
    await expect(processIgdbEnrich(job, log, deps as never)).rejects.toThrow("bdd");
    expect(deps.generateRecommendations).not.toHaveBeenCalled();
  });
});

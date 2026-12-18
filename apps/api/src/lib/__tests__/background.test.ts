import { describe, expect, it, vi } from "vitest";
import { drainBackgroundJobs, runInBackground } from "../background.js";

describe("travaux d'arriere-plan", () => {
  // Casse attrapee : drain qui rend la main avant la fin du job, ou qui rejette sur un job en echec.
  it("drainBackgroundJobs attend un job lent et un job qui echoue sans rejeter", async () => {
    const log = { error: vi.fn() };
    let slowDone = false;
    runInBackground("lent", async () => {
      await new Promise((r) => setTimeout(r, 30));
      slowDone = true;
    }, log);
    runInBackground("echec", async () => {
      throw new Error("smtp indisponible");
    }, log);

    await expect(drainBackgroundJobs()).resolves.toBeUndefined();
    expect(slowDone).toBe(true);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error.mock.calls[0]![1]).toBe("tache d'arriere-plan en echec");
  });

  it("attend aussi un job lance pendant le drain", async () => {
    let chained = false;
    runInBackground("premier", async () => {
      runInBackground("second", async () => {
        await new Promise((r) => setTimeout(r, 20));
        chained = true;
      });
    });
    await drainBackgroundJobs();
    expect(chained).toBe(true);
  });

  it("ne demarre pas le job dans la pile de la requete (anti-enumeration)", async () => {
    // Le handler repond juste apres runInBackground : si le job commencait tout
    // de suite, sa partie synchrone (hachage, requete) allongerait la reponse
    // seulement quand le compte existe.
    let started = false;
    runInBackground("synchrone", async () => {
      started = true;
    });
    expect(started).toBe(false);
    await drainBackgroundJobs();
    expect(started).toBe(true);
  });

  it("ne rejette pas quand rien n'est en cours", async () => {
    await expect(drainBackgroundJobs()).resolves.toBeUndefined();
  });
});

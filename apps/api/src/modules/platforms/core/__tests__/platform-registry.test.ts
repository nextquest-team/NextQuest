import { describe, it, expect } from "vitest";
import {
  getAdapter,
  listAdapters,
  UnknownPlatformError,
} from "../platform-registry.js";
import { steamAdapter } from "../../steam/steam.adapter.js";

describe("registre des plateformes", () => {
  it("renvoie l'adaptateur Steam enregistre", () => {
    expect(getAdapter("steam")).toBe(steamAdapter);
    expect(listAdapters().map((a) => a.serviceCode)).toContain("steam");
  });

  it("un code inconnu leve UnknownPlatformError avec le code fautif", () => {
    expect.assertions(2);
    try {
      getAdapter("atari");
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownPlatformError);
      expect((err as UnknownPlatformError).code).toBe("atari");
    }
  });
});

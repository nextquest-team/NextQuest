import { describe, expect, it } from "vitest";
import { generateToken, hashToken, hashesEqual } from "../tokens.js";

describe("tokens", () => {
  it("hashToken donne le SHA-256 hexadecimal attendu", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("generateToken produit 256 bits en base64url, differents a chaque appel", () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(a);
  });

  it("hashesEqual distingue egalite, difference et longueurs differentes sans lever", () => {
    const h = hashToken("x");
    expect(hashesEqual(h, hashToken("x"))).toBe(true);
    expect(hashesEqual(h, hashToken("y"))).toBe(false);
    expect(hashesEqual(h, "ab")).toBe(false);
  });
});

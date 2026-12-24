import { describe, it, expect, afterEach, vi } from "vitest";
import { googleProvider } from "../providers/google.js";
import { microsoftProvider } from "../providers/microsoft.js";

// Seul le reseau est simule : on verifie comment la reponse du fournisseur
// devient emailVerified.
function mockFetchJson(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => body }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("googleProvider.getUserProfile : emailVerified", () => {
  // Casse attrapee : accepter une valeur truthy autre que le booleen true
  // (chaine "true", absence du champ) comme preuve de l'email.
  it.each([
    [true, true],
    [false, false],
    ["true", false],
    [undefined, false],
  ])("verified_email=%j -> emailVerified=%j", async (raw, expected) => {
    mockFetchJson({ id: "g1", email: "a@example.com", verified_email: raw });
    const profile = await googleProvider.getUserProfile("tok");
    expect(profile.emailVerified).toBe(expected);
  });
});

describe("microsoftProvider.getUserProfile : emailVerified", () => {
  // Casse attrapee : faille nOAuth, un email Microsoft ne prouve jamais rien.
  it("n'est jamais verifie, meme avec un mail renseigne", async () => {
    mockFetchJson({ id: "m1", mail: "a@example.com", userPrincipalName: "a@example.com" });
    const profile = await microsoftProvider.getUserProfile("tok");
    expect(profile.emailVerified).toBe(false);
  });
});

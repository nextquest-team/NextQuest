import { describe, expect, it } from "vitest";
import { resolveJwtSecret } from "../jwt.js";

describe("resolveJwtSecret", () => {
  // Casse attrapee : un deploiement signe ses jetons avec le secret public du depot.
  it.each([
    ["absent", undefined],
    ["vide", ""],
    ["compose d'espaces", "   "],
    ["egal a la valeur d'exemple", "dev-secret-change-in-production"],
    ["egal a la valeur d'exemple, entoure d'espaces", " dev-secret-change-in-production "],
  ])("refuse en production un secret %s", (_cas, secret) => {
    expect(() => resolveJwtSecret({ NODE_ENV: "production", JWT_SECRET: secret })).toThrow(
      /JWT_SECRET est obligatoire en production/,
    );
  });

  // Casse attrapee : le secret configure est ignore au profit du repli.
  it("utilise le secret configure en production", () => {
    expect(resolveJwtSecret({ NODE_ENV: "production", JWT_SECRET: "un-secret-propre" })).toBe(
      "un-secret-propre",
    );
  });

  // Casse attrapee : un poste de dev sans .env ne demarre plus.
  it("garde un repli hors production", () => {
    expect(resolveJwtSecret({ NODE_ENV: "development" })).toBe("dev-secret-change-in-production");
  });
});

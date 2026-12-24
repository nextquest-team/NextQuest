import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { webAppUrl, webLink } from "../web-links.js";

afterEach(() => vi.unstubAllEnvs());

describe("webAppUrl", () => {
  it.each([
    [{ WEB_APP_URL: "https://app.example.test/", OAUTH_REDIRECT_URL: "https://old.example.test" }, "https://app.example.test"],
    [{ WEB_APP_URL: "", OAUTH_REDIRECT_URL: "https://old.example.test" }, "https://old.example.test"],
    [{ WEB_APP_URL: "", OAUTH_REDIRECT_URL: "" }, "http://localhost:3001"],
  ])("%o -> %s", (env, expected) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    expect(webAppUrl()).toBe(expected);
  });
});

describe("webLink", () => {
  // Casse attrapee : lien de reinitialisation construit depuis l'en-tete Host (empoisonnement du lien).
  it("part de WEB_APP_URL meme avec un en-tete Host forge", async () => {
    vi.stubEnv("WEB_APP_URL", "https://app.example.test");
    const app = Fastify();
    app.get("/link", async () => ({ link: webLink("/auth/reset-password", { token: "t k" }) }));
    const res = await app.inject({ method: "GET", url: "/link", headers: { host: "evil.example.test" } });
    expect(res.json().link).toBe("https://app.example.test/auth/reset-password?token=t+k");
  });
});

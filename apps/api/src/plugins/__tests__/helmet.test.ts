import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import { validatorCompiler, serializerCompiler } from "fastify-type-provider-zod";
import { registerHelmet } from "../helmet.js";
import { registerSwagger } from "../swagger.js";
import { healthRoutes } from "../../modules/health/health.routes.js";

// Meme ordre que server.ts : helmet avant Swagger et les routes.
async function buildApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerHelmet(app);
  await registerSwagger(app);
  await app.register(healthRoutes, { prefix: "/api" });
  await app.ready();
  return app;
}

describe("en-tetes de securite (helmet)", () => {
  // Casse attrapee : plugin vide ou desactive, la reponse JSON repart sans
  // nosniff ni CSP (l'etat d'avant ce correctif).
  it("une reponse de l'API porte nosniff, une CSP restrictive et l'anti-iframe", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(String(res.headers["content-security-policy"])).toContain("default-src 'self'");
  });

  // Casse attrapee : une CSP trop stricte (script-src 'none', par exemple) qui
  // empecherait Swagger UI de charger son script d'initialisation.
  it("la page /docs reste servie et autorise ses propres scripts", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/docs/static/index.html" });
    const page = res.statusCode === 302
      ? await app.inject({ method: "GET", url: String(res.headers.location) })
      : res;
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("swagger-initializer.js");
    expect(String(page.headers["content-security-policy"])).toContain("script-src 'self'");
  });
});

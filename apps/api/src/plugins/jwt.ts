import type { FastifyInstance } from "fastify";
import fastifyJwt from "@fastify/jwt";

const DEV_JWT_SECRET = "dev-secret-change-in-production";

// Le secret de dev est lisible dans le depot : en production, il permettrait a
// n'importe qui de signer un jeton. Mieux vaut refuser de demarrer.
export function resolveJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.JWT_SECRET?.trim() ? env.JWT_SECRET : DEV_JWT_SECRET;
  if (env.NODE_ENV === "production" && secret.trim() === DEV_JWT_SECRET) {
    throw new Error(
      "JWT_SECRET est obligatoire en production et doit differer de la valeur d'exemple",
    );
  }
  return secret;
}

// Enregistre @fastify/jwt : ajoute app.jwt.sign() et request.jwtVerify() sur l'instance
export async function registerJwt(app: FastifyInstance) {
  await app.register(fastifyJwt, { secret: resolveJwtSecret() });
}

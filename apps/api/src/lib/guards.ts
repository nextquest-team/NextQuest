import type { FastifyReply, FastifyRequest } from "fastify";
import { ACCESS_TOKEN_TYP } from "./access-token.js";
import { getRevokedBefore } from "./session-revocation.js";

// Gardes d'autorisation reutilisables. requireAuth verifie le JWT ; requireAdmin
// s'execute ensuite et lit le role porte par le token.

function unauthorized(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 401 });
}

// Liste blanche : seul un jeton d'acces (typ "access") passe. Les jetons de
// restauration, le state Steam et tout futur jeton signe avec la meme cle sont
// refuses. Un jeton emis avant la derniere revocation de l'utilisateur
// (reinitialisation, suppression, deconnexion globale) l'est aussi.
export const requireAuth = async (req: FastifyRequest) => {
  await req.jwtVerify();
  const claims = req.user as { sub?: unknown; typ?: unknown; iatMs?: unknown };
  if (claims.typ !== ACCESS_TOKEN_TYP || typeof claims.sub !== "string" || typeof claims.iatMs !== "number") {
    throw unauthorized("Jeton invalide");
  }
  const revokedBefore = await getRevokedBefore(claims.sub, req.log);
  if (revokedBefore !== null && claims.iatMs <= revokedBefore) {
    throw unauthorized("Session revoquee");
  }
};

export const requireAdmin = async (
  req: FastifyRequest,
  reply: FastifyReply,
) => {
  const role = (req.user as { role?: string } | undefined)?.role;
  if (role !== "admin") {
    return reply.code(403).send({ error: "Acces reserve aux administrateurs" });
  }
};

export function userIdOf(request: FastifyRequest): string {
  return (request.user as { sub: string }).sub;
}

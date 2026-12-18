import type { FastifyInstance } from "fastify";
import helmet from "@fastify/helmet";

// En-tetes de securite HTTP (CSP, nosniff, HSTS, frameguard, referrer...).
// La config par defaut de helmet suffit : l'API ne sert que du JSON, et la
// seule page HTML (Swagger UI sur /docs) ne charge que des scripts et styles
// servis par l'API elle-meme, ce que la CSP par defaut ("'self'") autorise.
// Le front tourne sur une autre origine mais appelle l'API en fetch CORS :
// Cross-Origin-Resource-Policy ne s'applique pas a ces requetes.
export async function registerHelmet(app: FastifyInstance) {
  await app.register(helmet);
}

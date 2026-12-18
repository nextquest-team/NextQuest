export const ACCESS_TOKEN_TYP = "access";
export const ACCESS_TOKEN_TTL = "15m";

export interface AccessTokenPayload {
  sub: string;
  role: string;
  typ: typeof ACCESS_TOKEN_TYP;
  iatMs: number;
}

interface JwtSigner {
  jwt: { sign(payload: object, options?: { expiresIn?: string }): string };
}

// Seul point de signature d'un jeton d'acces. requireAuth fonctionne en liste
// blanche (typ "access") : les autres jetons signes avec la meme cle (restore,
// state Steam...) ne peuvent donc jamais servir de session. iatMs, en
// millisecondes, se compare a la cle de revocation (le claim iat standard est
// en secondes, trop grossier pour couper les jetons emis juste avant un reset).
export function signAccessToken(app: JwtSigner, user: { id: string; role: string }): string {
  const payload: AccessTokenPayload = {
    sub: user.id,
    role: user.role,
    typ: ACCESS_TOKEN_TYP,
    iatMs: Date.now(),
  };
  return app.jwt.sign(payload, { expiresIn: ACCESS_TOKEN_TTL });
}

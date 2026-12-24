import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Jetons a usage unique (verification d'email, reinitialisation) : le clair part
// dans l'email, seule l'empreinte SHA-256 est stockee. 256 bits aleatoires, donc
// un hachage rapide suffit (pas besoin d'argon2 sur une entree non devinable).

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Comparaison d'empreintes a temps constant.
export function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

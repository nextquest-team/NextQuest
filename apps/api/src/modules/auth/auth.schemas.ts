// Validation Zod des inputs auth -- premiere ligne de defense avant toute logique metier
import { z } from "zod";

export const emailField = z.string().trim().email().max(255);
export const passwordSchema = z.string().min(8).max(128);
// Jeton envoye par email : 256 bits en base64url (43 caracteres), marge pour l'evolution.
export const accountTokenField = z.string().min(32).max(128);

export const registerSchema = z.object({
  email: z.string().email(),
  username: z.string().min(3).max(30),
  password: passwordSchema,
  displayName: z.string().max(50).optional(),
  locale: z.enum(["fr", "en"]).default("fr"),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Le refreshToken est optionnel dans le body car il peut venir du cookie httpOnly
export const refreshSchema = z.object({
  refreshToken: z.string().optional(),
});

export const restoreSchema = z.object({
  restoreToken: z.string().min(1).describe("JWT recu du login (403) ou du callback OAuth"),
});

export const verifyEmailSchema = z.object({
  token: accountTokenField.describe("Jeton recu par email (usage unique, 24 h)"),
});

export const emailRequestSchema = z.object({
  email: emailField.describe("Adresse du compte"),
});

export const resetPasswordSchema = z.object({
  token: accountTokenField.describe("Jeton recu par email (usage unique, 30 min)"),
  password: passwordSchema.describe("Nouveau mot de passe (8 a 128 caracteres)"),
});

export const emailVerifiedResultSchema = z
  .object({ emailVerified: z.literal(true) })
  .describe("Adresse email validee");

export const acceptedSchema = z
  .object({ message: z.string().describe("Confirmation neutre, identique que l'adresse existe ou non") })
  .describe("Demande prise en compte");

export const invalidTokenSchema = z
  .object({ error: z.literal("invalidOrExpiredToken") })
  .describe("Jeton inconnu, expire ou deja utilise (meme reponse dans les trois cas)");

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

// ── Schemas de reponse (documentation + serialisation OpenAPI) ──────────────

// User "leger" renvoye par register / login / refresh : sous-ensemble du profil
// + role (lu cote client pour l'affichage). Le profil public complet est servi
// par GET /auth/me et GET /users/me (userDTOSchema).
export const authUserSchema = z
  .object({
    id: z.uuid().describe("Identifiant de l'utilisateur"),
    email: z.email().describe("Adresse email"),
    username: z.string().describe("Nom d'utilisateur"),
    displayName: z.string().nullable().describe("Nom d'affichage"),
    locale: z.string().describe("Langue preferee (ex: fr, en)"),
    role: z.enum(["user", "admin"]).describe("Role applicatif"),
    emailVerified: z.boolean().describe("Adresse email validee"),
    hasPassword: z.boolean().describe("Le compte a un mot de passe (faux pour un compte OAuth seul)"),
  })
  .describe("Utilisateur (forme retournee a l'authentification)");

// Reponse d'une authentification reussie : profil leger + tokens.
export const authTokensSchema = z
  .object({
    user: authUserSchema,
    accessToken: z.string().describe("Access token JWT, valide 15 minutes"),
    refreshToken: z
      .string()
      .describe(
        "Refresh token valide 30 jours (aussi pose dans un cookie HttpOnly)",
      ),
  })
  .describe("Session authentifiee : profil et tokens");

// Suppression de compte : le mot de passe (compte local) ou le pseudo recopie
// (compte sans mot de passe) sont verifies dans le handler, qui seul connait le type de compte.
export const deleteAccountSchema = z
  .object({
    password: z.string().min(1).max(128).optional(),
    confirmUsername: z.string().min(1).max(30).optional(),
  })
  .nullish();

// Confirmation refusee (mauvais mot de passe, pseudo different, compte verrouille).
// Jamais 401 : le client web prendrait un 401 pour un jeton expire.
export const invalidConfirmationSchema = z
  .object({ error: z.literal("invalidConfirmation") })
  .describe("Confirmation de suppression refusee");

export const deletionResultSchema = z
  .object({
    deletedAt: z.string().describe("Date du soft delete (ISO 8601)"),
    purgeAfter: z.string().describe("Date de purge definitive (ISO 8601) — restauration possible avant"),
  })
  .describe("Compte place en grace de suppression");

// Purpose distinctif du token de restauration, pour eviter qu'un access token
// classique (ou tout autre JWT de l'app) ne soit accepte sur POST /auth/restore.
export const RESTORE_TOKEN_PURPOSE = "account-restore";

// Login sur un compte en grace de suppression + mot de passe correct : on le
// signale et on fournit un token court dedie a la restauration.
export const pendingDeletionSchema = z
  .object({
    error: z.literal("accountPendingDeletion"),
    deletedAt: z.string().describe("Date du soft delete (ISO 8601)"),
    purgeAfter: z.string().describe("Fin de la grace (ISO 8601)"),
    restoreToken: z.string().describe("JWT 15 min a presenter sur POST /auth/restore"),
  })
  .describe("Compte en attente de suppression : restauration possible");

import { z } from "zod";

export const platformServiceSchema = z.object({
  code: z.string().describe("Code du service (steam, psn...)"),
  name: z.string().describe("Nom affiche du service"),
  apiAvailable: z
    .boolean()
    .describe("false si le service n'a pas d'API : ajout manuel seulement"),
  linked: z.boolean().describe("Un compte de ce service est lie a l'utilisateur"),
  externalUsername: z
    .string()
    .nullable()
    .describe("Pseudo sur le service, null si non lie"),
  lastSyncedAt: z
    .date()
    .nullable()
    .describe("Derniere synchronisation REUSSIE de la bibliotheque, null si jamais"),
  lastSyncStatus: z
    .enum(["ok", "error", "reauth_required"])
    .nullable()
    .describe(
      "Etat du dernier essai : ok, error (reessai automatique plus tard) ou reauth_required (relier le compte). Null si jamais synchronise",
    ),
  lastSyncError: z
    .string()
    .nullable()
    .describe("Message lisible si le dernier essai a echoue"),
  lastSyncAttemptAt: z
    .date()
    .nullable()
    .describe("Debut du dernier essai, reussi ou non"),
});

export const platformServicesListSchema = z
  .object({ items: z.array(platformServiceSchema) })
  .describe("Services de plateformes et etat de liaison de l'utilisateur");

export const platformCodeParamsSchema = z.object({
  code: z.string().min(1).max(50).describe("Code du service (steam, psn...)"),
});

export const syncQueuedSchema = z
  .object({ queued: z.literal(true) })
  .describe("Synchronisation mise en file, elle s'execute en tache de fond");

export const userGameIdParamsSchema = z.object({
  userGameId: z.string().uuid(),
});

export const achievementSchema = z.object({
  externalId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  iconUrl: z.string().nullable(),
  unlocked: z.boolean(),
  unlockedAt: z.date().nullable().describe("Date de deblocage, nulle si inconnue ou verrouille"),
  rarity: z
    .number()
    .nullable()
    .describe("Pourcentage de joueurs qui l'ont debloque, 0-100"),
});

export const gameAchievementsSchema = z
  .object({
    syncedAt: z
      .date()
      .nullable()
      .describe("Date de derniere synchro des succes, null = pas encore synchronises"),
    unlocked: z.number().int(),
    total: z.number().int().describe("0 avec syncedAt renseigne = aucun succes pour ce jeu"),
    achievements: z.array(achievementSchema),
  })
  .describe("Succes d'un jeu de la collection, debloques d'abord");

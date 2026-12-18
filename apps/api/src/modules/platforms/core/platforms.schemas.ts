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
    .describe("Derniere synchronisation de la bibliotheque, null si jamais"),
});

export const platformServicesListSchema = z
  .object({ items: z.array(platformServiceSchema) })
  .describe("Services de plateformes et etat de liaison de l'utilisateur");

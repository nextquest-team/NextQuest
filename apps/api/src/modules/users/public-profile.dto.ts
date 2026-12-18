import { z } from "zod";
import { userDTOSchema } from "./users.dto.js";

// Profil vu par un autre joueur : sous-ensemble du profil complet. Exclus
// volontairement : email, date de naissance, langue, visibilite, etats du
// compte et date d'inscription (minimisation des donnees, RGPD).
export const publicProfileSchema = userDTOSchema
  .pick({
    id: true,
    username: true,
    displayName: true,
    avatarUrl: true,
    bio: true,
    country: true,
    favoritePlatform: true,
    socialLinks: true,
  })
  .describe("Profil d'un joueur, tel que les autres joueurs peuvent le voir");

export type PublicProfileDTO = z.infer<typeof publicProfileSchema>;

export const publicProfileParamsSchema = z.object({
  userId: z.uuid(),
});

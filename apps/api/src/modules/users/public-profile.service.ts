import { db, users, friendships } from "@nextquest/db";
import { and, eq, isNull, or } from "drizzle-orm";
import type { PublicProfileDTO } from "./public-profile.dto.js";

type Visibility = "public" | "friends_only" | "private";

// Lien entre le lecteur et le proprietaire du profil, tous sens confondus.
export type ProfileRelation = "none" | "pending" | "accepted" | "blocked";

// Regle de visibilite du profil (PRO-01). Fonction pure, reutilisable par les
// futurs ecrans (listes, activite) qui exposeront d'autres donnees du profil.
// Volontairement aucun passe-droit par role : la moderation aura sa propre
// route d'administration, journalisee.
export function canViewProfile(input: {
  viewerId: string;
  ownerId: string;
  visibility: Visibility;
  relation: ProfileRelation;
}): boolean {
  if (input.viewerId === input.ownerId) return true;
  // Un blocage, dans un sens ou dans l'autre, ferme tout, meme un profil public.
  if (input.relation === "blocked") return false;
  if (input.visibility === "public") return true;
  if (input.visibility === "friends_only") return input.relation === "accepted";
  return false;
}

// friendships est unidirectionnelle (user_id envoie la demande) : on lit les
// deux sens. Deux lignes peuvent coexister (A bloque B, B avait accepte A) :
// blocked l'emporte sur accepted, accepted sur pending.
async function relationBetween(viewerId: string, ownerId: string): Promise<ProfileRelation> {
  const rows = await db
    .select({ status: friendships.status })
    .from(friendships)
    .where(
      or(
        and(eq(friendships.userId, viewerId), eq(friendships.friendId, ownerId)),
        and(eq(friendships.userId, ownerId), eq(friendships.friendId, viewerId)),
      ),
    );
  const statuses = new Set(rows.map((r) => r.status));
  if (statuses.has("blocked")) return "blocked";
  if (statuses.has("accepted")) return "accepted";
  if (statuses.has("pending")) return "pending";
  return "none";
}

// Profil d'un joueur tel qu'un autre joueur a le droit de le voir. null quand
// le compte n'existe pas, est en cours de suppression, ou n'est pas visible
// par ce lecteur : la route repond le meme 404 dans tous ces cas, pour ne pas
// reveler qu'un compte existe et qu'il est prive. Un lecteur dont le compte est
// supprime (jeton encore valide quelques minutes) ne lit plus rien.
export async function getPublicProfile(
  viewerId: string,
  ownerId: string,
): Promise<PublicProfileDTO | null> {
  const [[owner], [viewer], relation] = await Promise.all([
    db
      .select()
      .from(users)
      .where(and(eq(users.id, ownerId), isNull(users.deletedAt)))
      .limit(1),
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, viewerId), isNull(users.deletedAt)))
      .limit(1),
    relationBetween(viewerId, ownerId),
  ]);
  if (!owner || !viewer) return null;
  if (!canViewProfile({ viewerId, ownerId, visibility: owner.visibility, relation })) return null;

  // Construit champ par champ : un champ ajoute a la table users ne doit jamais
  // fuiter ici par accident (email, date de naissance, securite...).
  return {
    id: owner.id,
    username: owner.username,
    displayName: owner.displayName,
    avatarUrl: owner.avatarUrl,
    bio: owner.bio,
    country: owner.country,
    favoritePlatform: (owner.favoritePlatform ?? null) as PublicProfileDTO["favoritePlatform"],
    socialLinks: owner.socialLinks,
  };
}

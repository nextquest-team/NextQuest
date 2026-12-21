import { db, connectedServices, services } from "@nextquest/db";
import { and, eq } from "drizzle-orm";
import type { LinkedAccount } from "../core/platform-adapter.js";
import {
  ExternalAccountAlreadyLinkedError,
  isExternalAccountConflict,
} from "../core/platform-errors.js";

// Statut initial a l'import, base sur le temps de jeu TOTAL : un jeu deja joue
// (peu importe quand) arrive "en cours", un jeu jamais lance reste "a faire".
// On se basait avant sur le temps recent (2 semaines), donc un jeu joue il y a
// longtemps retombait a tort en "a faire".
export function mapSteamStatus(
  playtimeMinutes: number,
): "playing" | "backlog" {
  return playtimeMinutes > 0 ? "playing" : "backlog";
}

export interface SteamConnection {
  steamId: string;
  personaName: string | null;
}

export interface SteamLinkResult extends SteamConnection {
  isFirstLink: boolean;
}

async function getServiceId(code: string): Promise<string> {
  const [row] = await db
    .select({ id: services.id })
    .from(services)
    .where(eq(services.code, code))
    .limit(1);
  if (!row) {
    throw new Error(`Service "${code}" introuvable (migration de reference manquante)`);
  }
  return row.id;
}

// Lie (ou met a jour) le compte Steam de l'utilisateur. Idempotent grace a la
// contrainte unique (user_id, service_id).
export async function linkSteamAccount(
  userId: string,
  steamId: string,
  personaName: string | null,
): Promise<SteamLinkResult> {
  const serviceId = await getServiceId("steam");

  // On verifie l'existence AVANT l'upsert pour distinguer une premiere
  // liaison d'un relink : le front en a besoin pour adapter l'onboarding
  // post-callback (proposer l'import ou non).
  const [existing] = await db
    .select({ id: connectedServices.id })
    .from(connectedServices)
    .where(
      and(
        eq(connectedServices.userId, userId),
        eq(connectedServices.serviceId, serviceId),
      ),
    )
    .limit(1);

  try {
    await db
      .insert(connectedServices)
      .values({
        userId,
        serviceId,
        externalUserId: steamId,
        externalUsername: personaName,
      })
      .onConflictDoUpdate({
        target: [connectedServices.userId, connectedServices.serviceId],
        set: {
          externalUserId: steamId,
          externalUsername: personaName,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    // Ce SteamID appartient deja a un autre joueur : on refuse sans dire lequel.
    if (isExternalAccountConflict(err)) {
      throw new ExternalAccountAlreadyLinkedError();
    }
    throw err;
  }

  return { steamId, personaName, isFirstLink: !existing };
}

export async function getSteamConnection(
  userId: string,
): Promise<SteamConnection | null> {
  const serviceId = await getServiceId("steam");

  const [row] = await db
    .select({
      steamId: connectedServices.externalUserId,
      personaName: connectedServices.externalUsername,
    })
    .from(connectedServices)
    .where(
      and(
        eq(connectedServices.userId, userId),
        eq(connectedServices.serviceId, serviceId),
      ),
    )
    .limit(1);

  return row ?? null;
}

// Compte lie sous la forme attendue par les adaptateurs (avec l'id de connexion).
export async function getSteamLinkedAccount(
  userId: string,
): Promise<LinkedAccount | null> {
  const serviceId = await getServiceId("steam");

  const [row] = await db
    .select({
      connectionId: connectedServices.id,
      externalUserId: connectedServices.externalUserId,
    })
    .from(connectedServices)
    .where(
      and(
        eq(connectedServices.userId, userId),
        eq(connectedServices.serviceId, serviceId),
      ),
    )
    .limit(1);

  return row ? { userId, ...row } : null;
}

// Supprime le lien Steam. Renvoie true si un lien existait.
export async function unlinkSteamAccount(userId: string): Promise<boolean> {
  const serviceId = await getServiceId("steam");

  const deleted = await db
    .delete(connectedServices)
    .where(
      and(
        eq(connectedServices.userId, userId),
        eq(connectedServices.serviceId, serviceId),
      ),
    )
    .returning({ id: connectedServices.id });

  return deleted.length > 0;
}

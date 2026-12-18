import type { db } from "@nextquest/db";

// Transaction Drizzle ouverte par l'import : l'adaptateur y rapproche ses jeux
// de la table games avant que user_games ne soit ecrit.
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Un jeu tel que le voit une plateforme externe, normalise pour l'import commun.
export type ExternalGame = {
  externalId: string; // Steam : appid en chaine
  name: string;
  platformCode: string; // code de `platforms` ("pc", "ps5"...)
  playtimeMinutes: number | null;
  // Valeur qui change quand le joueur progresse (Steam : temps de jeu total ;
  // PSN : date de derniere mise a jour). Null = rien a synchroniser (jeu jamais
  // lance). Compare a user_games.achievements_sync_marker pour decider de
  // resynchroniser les succes.
  progressMarker?: string | null;
};

// Succes ou trophee d'un jeu, fusionne depuis les appels de la plateforme.
export type ExternalAchievement = {
  externalId: string;
  name: string;
  description: string | null;
  iconUrl: string | null;
  unlocked: boolean;
  unlockedAt: Date | null; // facultative meme si unlocked
  rarity: number | null; // pourcentage global de joueurs, 0-100
};

// failOnEmpty : en synchro planifiee, une bibliotheque vide est une erreur
// d'acces (profil prive), pas un succes. La route d'import manuelle la laisse
// passer pour afficher son avertissement.
export type FetchLibraryOptions = { failOnEmpty?: boolean };

// Compte externe lie : connectionId est l'id de la ligne connected_services,
// dont PSN et Xbox chargent les jetons chiffres.
export type LinkedAccount = {
  userId: string;
  connectionId: string;
  externalUserId: string;
};

// Pattern Adapter : chaque plateforme (Steam, PSN, Xbox...) expose la meme
// interface, l'import et le registre n'ont pas a connaitre ses details.
export interface PlatformAdapter {
  // Code de la table `services` ("steam")
  readonly serviceCode: string;
  fetchLibrary(
    account: LinkedAccount,
    options?: FetchLibraryOptions,
  ): Promise<ExternalGame[]>;
  // Succes du joueur pour un jeu. null = le jeu n'a pas de succes sur cette
  // plateforme ([] n'existe pas : un jeu a succes en a au moins un).
  fetchAchievements?(
    account: LinkedAccount,
    game: ExternalGame,
  ): Promise<ExternalAchievement[] | null>;
  // Rapproche les jeux externes de `games` (cree au besoin) dans la transaction
  // d'import et renvoie externalId -> games.id. Steam s'appuie sur
  // games.steam_appid ; PSN et Xbox utiliseront une table generique.
  upsertGames(tx: Tx, items: ExternalGame[]): Promise<Map<string, string>>;
  initialStatus(game: ExternalGame): "playing" | "backlog";
}

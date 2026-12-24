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
};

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
  fetchLibrary(account: LinkedAccount): Promise<ExternalGame[]>;
  // Rapproche les jeux externes de `games` (cree au besoin) dans la transaction
  // d'import et renvoie externalId -> games.id. Steam s'appuie sur
  // games.steam_appid ; PSN et Xbox utiliseront une table generique.
  upsertGames(tx: Tx, items: ExternalGame[]): Promise<Map<string, string>>;
  initialStatus(game: ExternalGame): "playing" | "backlog";
}

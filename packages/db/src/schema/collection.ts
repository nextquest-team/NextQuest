import {
  pgTable,
  uuid,
  text,
  varchar,
  integer,
  boolean,
  timestamp,
  date,
  index,
  unique,
  primaryKey,
} from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { games } from "./games.js";
import { platforms, services, tags } from "./services.js";
import { gameStatusEnum } from "./enums.js";

export const userGames = pgTable(
  "user_games",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id").references(() => services.id, {
      onDelete: "set null",
    }),
    platformId: uuid("platform_id").references(() => platforms.id, {
      onDelete: "restrict",
    }),
    status: gameStatusEnum("status").notNull().default("backlog"),
    rating: integer("rating"),
    review: text("review"),
    playtimeMinutes: integer("playtime_minutes"),
    isHidden: boolean("is_hidden").notNull().default(false),
    startedAt: date("started_at"),
    completedAt: date("completed_at"),
    // Jeu "ignore" par l'user (retire de sa collection visible sans perdre son
    // statut/notes/historique). Non-null = ignore depuis cette date. Un reimport
    // (Steam...) ne doit jamais reactiver ce champ tout seul -- seul un ajout
    // explicite ou un restore le remet a null.
    excludedAt: timestamp("excluded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Null = succes pas encore synchronises ; non-null = synchronises (meme a 0 ligne :
    // le jeu n'a alors aucun succes sur la plateforme).
    achievementsSyncedAt: timestamp("achievements_synced_at", {
      withTimezone: true,
    }),
    // Marqueur de progression de la plateforme au moment de la derniere synchro des
    // succes (Steam : temps de jeu total ; PSN : date de derniere mise a jour).
    // Un jeu est a resynchroniser quand le marqueur courant differe de celui-ci.
    achievementsSyncMarker: varchar("achievements_sync_marker", { length: 64 }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    // Un user peut avoir le meme jeu sur plusieurs plateformes (ex: Zelda Switch + PC)
    // mais pas deux fois sur la meme. platformId nullable = jeu sans plateforme specifique
    // Note : PostgreSQL traite les NULL comme distincts dans les contraintes UNIQUE,
    // donc (user, game, NULL) peut exister plusieurs fois -- a gerer cote appli
    unique("user_games_user_id_game_id_platform_id_unique").on(
      t.userId,
      t.gameId,
      t.platformId,
    ),
    index("user_games_user_id_status_idx").on(t.userId, t.status),
  ],
);

// Tags perso que l'user peut ajouter a ses jeux (ex: "a faire en coop", "platine facile")
export const userGameTags = pgTable(
  "user_game_tags",
  {
    userGameId: uuid("user_game_id")
      .notNull()
      .references(() => userGames.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userGameId, t.tagId] })],
);

// Historique des changements de statut pour alimenter le fil d'activite et les stats
export const userGameStatusHistory = pgTable(
  "user_game_status_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userGameId: uuid("user_game_id")
      .notNull()
      .references(() => userGames.id, { onDelete: "cascade" }),
    oldStatus: gameStatusEnum("old_status"),
    newStatus: gameStatusEnum("new_status").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("user_game_status_history_user_game_id_changed_at_idx").on(
      t.userGameId,
      t.changedAt,
    ),
  ],
);

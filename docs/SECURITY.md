# NextQuest : modèle de menace

## Ce qu'on protège

Comptes et sessions, données personnelles (email, bibliothèque, comptes liés), avatars, clés des services
externes, intégrité du dépôt et de la chaîne de dépendances.

## Qui peut attaquer

- Un visiteur anonyme : essais de mots de passe, abus des routes publiques.
- Un utilisateur connecté qui vise les données d'un autre ou les routes d'administration.
- Un contenu extérieur : retours OAuth et Steam, réponses d'IGDB, image envoyée comme avatar.
- Une dépendance ou une contribution malveillante (dépôt public).

## Frontières de confiance

- Navigateur vers API : CORS à liste explicite, en-têtes de sécurité, limite de débit.
- Session : jeton d'accès court gardé en mémoire, rafraîchissement par cookie `httpOnly`, mots de passe en Argon2id.
- Autorisation : côté API (`apps/api/src/lib/guards.ts`). Le middleware du web n'est qu'un confort.
- API vers base et Redis : réseau de développement local.
- API vers Google, Microsoft, Steam, IGDB : leurs réponses se valident comme toute entrée.

## Règles quand on modifie le code

- Validation Zod sur toute entrée.
- Toute route qui touche des données d'un joueur passe par `requireAuth` et filtre sur son identifiant.
- Une image envoyée est vérifiée sur son contenu puis réencodée.
- Aucun secret dans le dépôt, les logs ou les réponses. Les valeurs de `.env.example` sont pour le local seulement.
- Toute clé étrangère vers `users.id` déclare son `ON DELETE` : suppression en cascade pour les données
  personnelles, anonymisation pour l'audit et les messages reçus par d'autres.

## Contrôles automatiques

CodeQL, Dependabot, audit quotidien des dépendances, analyse des secrets (voir [configuration GitHub](setup-github.md)).
Les actions de la CI sont épinglées par SHA.

## Signaler une faille

Pas d'issue publique : prévenir directement un membre de l'équipe.

## Ce qui demande l'accord de l'équipe

- Migration d'une base partagée, déploiement, secrets et variables d'environnement.
- Modification des workflows, de `CODEOWNERS`, des règles de branche ou des overrides de dépendances.
- Contourner une revue (fusion administrateur), suppression de données.

## À confirmer par l'équipe

- Où signaler une faille en privé (signalement privé GitHub, adresse) ?
- Quel hébergement de production, et qui en détient les secrets ?

# Journal de Bord -- Jean-Baptiste (Backend)

**Equipe :** Jean-Baptiste (backend) / Lorelei (frontend)
**CDA :** Soutenance le 16 juillet 2027 | **MVP :** 26 juin 2026

---

## 31 mars 2026

**Monorepo** -- Mise en place pnpm workspaces + Turborepo. 3 apps (`api`, `web`, `mobile`) + 3 packages partages (`shared`, `config`, `db`). Permet le partage de types et validateurs entre toutes les apps.

**Frontend** -- Nuxt 3 (web) + Expo (mobile). Vue.js car enseigne chez ForEach. React Native car standard cross-platform le plus mature.

**Infra** -- Docker Compose avec PostgreSQL 16 et Redis 7.

---

## 1er avril 2026

**Schema BDD** -- Conception et creation du schema complet (34 tables, 16 enums). Decisions cles :
- Separation `platforms` (hardware) vs `services` (ecosystemes) en many-to-many
- Separation `auth_providers` (Google/Discord = identite) vs `connected_services` (Steam/PSN = import gaming)

**Module auth (design)** -- email/password (Argon2id) + OAuth Google/Discord. JWT access (15min) + refresh token (30j, cookie HttpOnly, hash SHA-256 en BDD). Sessions en BDD avec device tracking.

**Audit securite (4 passes)** -- Schema audite contre OWASP Top 10, RGPD, NIST SP 800-63B. Audit trail, consentements RGPD, cascades ON DELETE, detection de vol de refresh token, rate limiting, chiffrement. 0 probleme en passe finale.

**Migrations Drizzle** -- Schema TypeScript en 14 fichiers (`packages/db/src/schema/`). Migration generee et appliquee sur PostgreSQL. BDD operationnelle.

**Module auth (implementation)** -- Register, login, refresh token (rotation avec detection de vol), logout, logout-all. Endpoints testes et fonctionnels. Cookie HttpOnly pour le web, body JSON pour le mobile.

**Infra PC distant** -- Docker avec PostgreSQL + Redis sur PC Windows, accessible via Tailscale + SSH. Auto-login configure, Docker au demarrage, reboot distant fonctionnel.

---

## 14 avril 2026

**OAuth Google + Microsoft** -- Implementation du flow Authorization Code cote serveur. Architecture extensible : chaque provider est isole dans son propre fichier avec une interface commune (`exchangeCode` + `getUserProfile`). Apple prevu plus tard, l'architecture est prete.

**Logique find-or-create** -- A la connexion OAuth : si le provider est deja lie on login, si l'email existe on lie automatiquement, sinon on cree un nouveau compte. Liaison et deliaison de providers sur un compte existant.

**Correction error handling** -- Les erreurs Zod renvoient maintenant 400 (au lieu de 500), et les erreurs de doublon PostgreSQL renvoient 409. 23 tests unitaires et d'integration.

---

## 29 avril 2026

**Tests OAuth en conditions reelles** -- Apps Google + Microsoft creees, flows testes via Chrome DevTools MCP. Le scenario cross-provider valide : un user qui s'inscrit via Google puis se reconnecte via Microsoft (meme email) retrouve son compte avec les 2 providers lies.

**Endpoint `/auth/me`** -- Renvoie le profil du user connecte (id, email, username, displayName, avatarUrl, bio, locale, visibility, role, emailVerified). Necessaire pour que le front affiche l'utilisateur apres OAuth ou refresh de page.

**Documentation Swagger** -- Tous les endpoints groupes en 3 tags (Health, Auth, OAuth) avec descriptions. Lorelei peut explorer l'API via http://localhost:3000/docs et tester les requetes directement.

**Infra dev distante** -- Docker Postgres + Redis tournent sur un PC Windows fixe, accessible via Tailscale (l'IP du tailnet reste prive). Nouveau PC, donc workaround pour le credential helper Docker Desktop sur SSH non-interactif (pre-pull des images en local sur le PC).

**CI/CD industrialisee** -- La CI GitHub Actions inclut maintenant lint + typecheck + migrations + tests + build, avec services Postgres 16 et Redis 7 ephemeres. Ajout de CodeQL (analyse de securite OWASP Top 10), Dependabot (updates auto des deps + actions), template de PR et CODEOWNERS (reviewers auto par chemin). Configs eslint reparees : chaque package re-exporte `@nextquest/config/eslint` pour satisfaire le flat config d'ESLint 9+.

**Branch protection automatisee** -- Configuration appliquee via `gh` CLI plutot qu'a la main : 2 rulesets actifs sur `develop` et `main` (1 review, code owner review, CI verte, linear history, no force push, squash + rebase only). Repository settings figes : default branch `develop`, auto-delete des branches mergees, pas de merge commits, Dependabot alerts + security updates ON. Lorelei et JB co-owners (pas de "restrict who can push"). Reste a faire manuellement : passer le repo en public pour activer Secret scanning et Code scanning gratuitement (sinon CodeQL ne peut pas uploader). Detail dans `docs/setup-github.md`.

**Hardening securite (CodeQL + Dependabot)** -- Apres ouverture du repo en public, CodeQL et Dependabot ont remonte des alertes. Resolution complete : workflow CI passe en `permissions: contents: read` (moindre privilege sur le `GITHUB_TOKEN`), `@fastify/rate-limit` enregistre globalement (300 req/min) avec overrides stricts sur les routes auth (`register` 5/15min, `login` 10/min, `refresh` 30/min) et OAuth (`initiation` 30/min, `callback` 20/min, `link` 10/min) pour bloquer brute-force et creation de comptes en masse. Health probe exclu du rate limit. 32 alertes Dependabot resolues via `pnpm.overrides` cible (`fast-jwt`, `fastify`, `tar`, `vite`, `defu`, `lodash`, `xmldom`, `esbuild`, `postcss`, `uuid`, `unhead`+`@unhead/vue` epingles 2.x pour Nuxt, `@fastify/static`) plutot qu'un bulk `pnpm update --latest` qui aurait casse les peer deps Nuxt. Workflow CodeQL custom retire au profit du default setup deja actif (sinon SARIF refuse en double). `pnpm audit` retourne 0 vulnerabilite. Bonus : `tsconfig` API exclut maintenant les `__tests__` du build (sinon `pnpm build` compile les `.test.ts` dans `dist/` et vitest les execute en double).

**Fix overflow `sessions.device_name`** -- Bug remonte par Lorelei pendant ses tests front : register/login renvoyaient 500 sur Safari. L UA Safari recent fait 121 chars, or il etait insere dans `device_name` (varchar 100) en plus de `user_agent`. Fix : passer `undefined` pour `device_name` tant qu il n y a pas d UI de naming d appareil, l UA reste capture dans `user_agent` (text). 2 tests ajoutes pour verrouiller le cas (UA > 100 chars sur register et login). Note DBML clarifiee pour eviter la rechute.

---

## 5 mai 2026

**Onboarding profil + flag** -- Nouveau module `apps/api/src/modules/users/` avec `GET /api/users/me`, `PATCH /api/users/me`, `POST /api/users/me/onboarding/complete`. Colonne `onboarding_completed` ajoutee a `users` (boolean, default false). Le tour guide front pilote par Lorelei mettra le flag a true a sa fin. Le back ne connait pas les etapes UX du tour, juste cet etat binaire.

**DTO public centralise** -- `toUserDTO()` dans `users.dto.ts` est la source unique de verite pour le format user expose au client. `/auth/me` refactore pour l utiliser. Garantit que `passwordHash`, `failedLoginAttempts`, `lockedUntil`, `deletedAt`, `role`, `emailVerifiedAt` ne fuitent jamais via une route. Le `role` reste accessible cote client via le claim JWT.

**RGPD cascade documente** -- Regle ajoutee aux instructions projet : toute FK vers `users.id` = `ON DELETE CASCADE` par defaut, avec exceptions pour audit (SET NULL) et messages recus (soft delete + anonymisation sender). Audit complet du schema a faire lors de la spec dediee `DELETE /api/users/me`.

**Avatar upload reporte** -- Pour le MVP, `avatarUrl` est juste une URL string (max 2048). L upload custom (storage + multipart + redimensionnement) est reporte a la spec profil/settings post-MVP.

**Fix env vitest** -- `apps/api/vitest.config.ts` charge maintenant le `.env` racine et hookTimeout passe a 30s (les DELETE de cleanup sur Postgres en reseau Tailscale depassent le default 10s). Sans ca les tests d integration BDD echouaient en local. CI non impactee (vars injectees via secrets workflow).

---

## 12 mai 2026

**Review PR #31 (dashboard Lorelei) en stack Docker remote** -- Pour reproduire fidelement l'env de Lorelei et avoir un setup proche de la prod, deploiement de la stack complete (`api` + `web` en plus de `pg` + `redis`) sur le PC distant via Docker compose. Test end-to-end depuis le Mac : register email/password, OAuth Google, OAuth Microsoft, redirect dashboard, middleware auth privee. BDD verifiee post-test : `users`, `auth_providers` et `sessions` correctement remplis, `password_hash` null pour OAuth, refresh tokens en SHA-256 (64 chars), expires_at +30j.

**Setup HTTPS Tailscale serve** -- Active HTTPS Certs sur le tailnet (Let's Encrypt auto via `tailscale cert`). Configure `tailscale serve` pour proxy `localhost:3001` -> l'adresse HTTPS du PC sur le tailnet (port 443) et `localhost:3000` -> port 8443. Necessaire car Microsoft OAuth refuse le HTTP hors localhost. Cert valide partout dans le browser, equivalent a ce qu'on aura en prod. Setup propre defendable au jury.

**Rebase PR #31 sur develop** -- La branche `dashboard` de Lorelei avait 10 commits fantomes (squash-merge GitHub) qui creaient 16+ conflits sur `package.json`, `pnpm-lock.yaml`, fichiers auth. Force-push apres cherry-pick de ses 8 vrais commits sur develop tip, regeneration du lockfile, 52/52 tests vert. PR mergeable.

**Fix CORS configurable (branche `fix/api-cors-configurable`)** -- CORS hardcode a `localhost:3001` dans le plugin Fastify, bloquait tout dev distant. Refacto : lecture depuis `CORS_ORIGINS` (CSV) avec fallback localhost. Ajout du `docker/docker-compose.override.yml` au gitignore (config locale par poste, override des URLs Tailscale sans toucher au compose committe). Branche poussee, PR a creer.

**Backlog backend identifie pendant la review** :
- **`trustProxy` Fastify** : `ip_address` des sessions vaut `172.18.0.1` (gateway Docker) au lieu de la vraie IP client. Activer `trustProxy: true` cote Fastify pour lire `X-Forwarded-For`. Concerne aussi la prod (toujours derriere un reverse proxy).
- **Double session OAuth** : login Google/MS cree 2 entrees dans `sessions` a 1 seconde d'ecart. Suspicion de double-create dans `apps/api/src/modules/auth/oauth/oauth.routes.ts`. A investiguer.
- **`API_BASE_URL` dans le compose** : le compose committe definit `API_BASE_URL=http://api:3000` (nom de service Docker interne), mais cette URL est utilisee par `buildCallbackUrl()` pour le `redirect_uri` envoye a Google/MS, qui doit etre joignable par le **browser**. En l'etat le compose ne marche que sur localhost. A corriger cote compose ou cote `buildCallbackUrl` (lire une autre variable).

---

## 21 mai 2026

**Resolution du backlog post-review #31 (PR fix groupee)** -- Les 3 issues #34, #35, #36 fixees dans une seule branche `fix/oauth-sessions-docker` (3 commits separes pour la review).

**#34 trustProxy** -- Ajout de `trustProxy: true` a la config Fastify (`apps/api/src/server.ts`). `request.ip` lit maintenant `X-Forwarded-For` (premier hop) au lieu de l'IP TCP brute. Indispensable pour que `sessions.ip_address` et le rate-limiter par IP soient corrects en prod derriere un reverse proxy.

**#35 Double session OAuth** -- Cause reelle differente de l'hypothese initiale : pas un double `createSession` cote API, mais le plugin `apps/web/plugins/auth.client.ts` qui appelle `refreshTokens()` quand Nuxt boote dans la popup `/auth/callback`. Le cookie refresh vient d'etre pose -> rotation immediate -> 2e ligne. Fix : skip `refreshTokens()` quand `window.location.pathname === '/auth/callback'`, la page gere sa propre session via le token query string.

**#36 OAuth callback URL publique** -- Separation de `API_BASE_URL` (interne, service-to-service en Docker) et `OAUTH_CALLBACK_BASE_URL` (publique, joignable par le browser). `buildCallbackUrl` lit la nouvelle var en priorite avec fallback sur `API_BASE_URL` puis localhost. `docker-compose.yml` et `.env.example` mis a jour. OAuth fonctionne maintenant depuis la stack Docker remote sans override.

**Tests** -- 29/29 API + 52/52 web vert sur la branche. Aucune regression detectee.

---

## 1er juin 2026

**Module Steam (platforms/steam)** -- "Sign in through Steam" en OpenID 2.0 (Steam ne propose pas d'OAuth) + import de la bibliotheque. Validation de l'assertion par "direct verification" : on renvoie l'assertion a Steam (check_authentication) qui repond is_valid, aucun calcul de signature cote serveur, surface d'erreur minimale.

**Une seule cle serveur** -- `STEAM_API_KEY` unique pour tous les users, le SteamID64 de chacun passe en parametre. L'identite de l'user est portee a travers la redirection Steam par un state JWT court (10 min, scope dedie) pour ne pas dependre d'une session pendant le retour top-level.

**Import idempotent et performant** -- Upsert groupe en 2 requetes (games + user_games) au lieu de 2 par jeu, dans une transaction tout-ou-rien. Une grosse bibliotheque tient largement sous la contrainte 3s (mesure : 13 jeux importes en 70 ms). Un reimport met a jour les heures jouees sans creer de doublon.

**Robustesse** -- Le client distingue "profil prive" (liste vide -> avertissement) de "Steam en panne" (HTTP non-200 -> 502 cote API), pour ne pas afficher un faux "profil prive" quand c'est l'API qui flanche.

**Tests** -- 31 tests : unitaires (client + OpenID) et integration (service + routes sur vraie BDD). Valide end-to-end contre l'API Steam reelle : profil, bibliotheque et temps de jeu remontent et sont bien persistes.
## 29 mai 2026

**Roadmap MVP + milestone GitHub** -- Création du plan MVP partagé avec Loreleï : doc canonical `docs/roadmap-mvp.md` + milestone GitHub #1 (échéance 26 juin 2026). 6 lots de #53 à #58 (lier Steam, import biblio, IGDB, biblio+fiche, statuts, reco IA), chaque issue avec la part back et front.

**Archi reco décidée** -- Backbone algorithmique, pas LLM pilote : profil de goût (vecteur pondéré par heures jouées x statut) + scoring additif sur candidats IGDB réels. Qwen3 14B local (RTX 5070) en re-ranker/explicateur ancré sur la liste fournie = zéro hallucination, coût zéro, argument RGPD. Embeddings reportés post-MVP mais scoring conçu modulaire pour les brancher sans dette.

**Sources de données** -- IGDB primaire (choisi pour `similar_games`, taxonomie structurée, mapping appid Steam). Signal qualité reco = IGDB `rating` (note joueurs) uniquement, pas la presse, avec seuil de votes. Metacritic écarté (pas d'API publique pour le score joueurs), RAWG en complément post-MVP. Succès Steam sortis du MVP.

---

## 11 juin 2026

**Module collection (statut jeu, lot #57)** -- Route `PATCH /api/collection/:userGameId/status` pour passer un jeu entre les 4 statuts MVP (à faire / en cours / terminé / abandonné). Chaque changement est historisé dans `user_game_status_history`. `started_at`/`completed_at` sont posés automatiquement à la première transition (vers en cours / terminé) et jamais réécrits ensuite.

**Statut auto à l'import Steam** -- Pour réduire la friction, l'import classe désormais chaque jeu d'office : "en cours" si déjà joué (temps de jeu > 0), sinon "à faire". L'user n'ajuste que les exceptions (terminés / abandonnés). Un réimport ne réécrit jamais un statut ajusté manuellement.

**Tests** -- 12 tests d'intégration (service + route + import) sur vraie BDD, suite API complète au vert (113 tests). Validé E2E en réel : route de statut sur serveur live (auth, validation, ownership, transitions, historique persisté) + import réel contre l'API Steam (13 jeux, classés `playing`/`backlog` sans erreur de classification).
## 10 juin 2026

**Module IGDB (lot #55)** -- Enrichissement du catalogue `games` avec les métadonnées IGDB (résumé, jaquette, genres, thèmes, note joueurs, jeux similaires). Auth via Twitch (token mis en cache Redis), mapping appid Steam -> id IGDB via `external_games`, upsert transactionnel. La table `games` étant un catalogue global partagé, un jeu enrichi une fois l'est pour tous : c'est le cache.

**Enrichissement découplé** -- Lancé en fire-and-forget après l'import Steam (l'import reste sous 3s, les métadonnées arrivent juste après) + endpoint manuel scopé à la biblio du user. Pass idempotente : un échec est rattrapé au prochain déclenchement. File de jobs reportée post-MVP (#68).

**Rôle admin** -- La colonne `users.role` et le claim JWT existaient déjà : ajout du garde `requireAdmin` + endpoint admin global d'enrichissement. Issue #69 close.

**Tests** -- 121 tests (auth/client/service/routes IGDB + Redis + guards + Steam), unitaires et intégration.

**Validation E2E réelle** -- Testé bout en bout contre les vraies API : token Twitch, match Steam->IGDB, métadonnées, puis flux complet (vraie bibliothèque Steam -> import -> enrichissement, 12/13 jeux matchés, le 13e étant un "playtest" absent d'IGDB). **Bug révélé que seul le réel pouvait montrer** : IGDB a retiré le champ `category` d'`external_games` au profit d'`external_game_source` (Steam = 1) ; le filtre a été corrigé. Les tests mockés étaient verts mais la requête réelle renvoyait zéro.

---

## 15 juin 2026

**OpenAPI via Zod (source unique, #75)** -- Adoption de `fastify-type-provider-zod` : le schéma Zod d'une route sert désormais à la fois à valider la requête (runtime), typer le handler et générer la doc OpenAPI sur `/docs`. Avant, la validation se faisait par `.parse()` dans le handler et aucun corps de requête n'était documenté (Swagger aveugle). Le schéma Zod devient la source unique, et la doc ne peut plus se périmer. Routes migrées : collection, users (profil), oauth (param provider), auth (register/login). L'error handler de validation est mutualisé dans `lib/error-handler.ts` au lieu de 6 copies.

**Deux bugs que seuls le réel et la CI ont montrés** -- Les tests unitaires (apps Fastify isolées, sans toutes les routes) étaient verts mais ne bootaient jamais l'app entière. (1) En testant `/docs` en réel : la route `health` gardait un response schema en JSON Schema brut, rejeté par le transform OpenAPI -> génération de la doc impossible ; passée en Zod. (2) En CI : le script de génération du spec (`export-openapi.ts`) bootait sans les compilers Zod -> sérialisation cassée sur `/health`. Les deux corrigés, avec un test de régression sur la génération du spec.

**Tests & validation** -- Suite API complète au vert (142 tests) + test vérifiant que l'OpenAPI documente bien le body d'une route. Validé E2E sur le serveur live : Swagger `/docs` rendu, bodies présents (l'enum de statut dérivé du schéma Zod apparaît), et un body invalide renvoie bien un 400 avec le détail des champs en erreur.

**API Collection complétée (lecture / édition / suppression / ajout)** -- Le module collection n'avait qu'un PATCH de statut : aucune route de lecture, donc le front ne pouvait afficher ni gérer la bibliothèque. Ajout de `GET /collection` (liste paginée, filtre par statut, genres/tags inline + flag d'enrichissement), `GET /collection/:id` (détail + jeux similaires), `PATCH /collection/:id` (note/avis/temps de jeu/visibilité), `DELETE /collection/:id` (hard delete, cascade vérifiée), et `POST /collection` (ajout d'un jeu existant du catalogue, dédoublonnage applicatif). Même pattern Zod-in-schema que le reste.

**Recherche catalogue** -- Nouveau module `games` avec `GET /games?search=` pour l'ajout manuel. Les jeux non-custom (catalogue Steam/IGDB) restent cherchables par tous ; seuls les jeux custom privés d'un autre user sont masqués. La création d'un jeu 100% custom est reportée à un lot dédié.

**"Pas de tags" de Loreleï : pas un bug** -- Le code mappe bien Steam -> IGDB via `external_game_source` (corrigé au lot #55). Sa cause probable : un conteneur servant une image périmée -> rebuild + relance de l'enrich. Confirmé en E2E réel : vraie bibliothèque Steam -> import (13 jeux) -> enrichissement (12/13 enrichis, 30 genres et 27 tags écrits), puis toutes les routes (liste/détail/PATCH/POST/DELETE) déroulées contre Postgres + API externes réelles.

**Tests & validation** -- Suite API au vert (187 tests, dont service + routes collection et games). Branche stackée sur la PR Zod (#75/#77) : à merger après elle.

---

## 20 juin 2026

**Recommandation de jeux (lot #58)** -- Moteur de reco livré : 3 catégories (à jouer dans ta biblio / à découvrir / à venir) avec un seul algo de scoring additif paramétré par catégorie. Profil de goût construit depuis la bibliothèque (statut + heures de jeu + note), genres/tags pondérés par leur rareté (IDF), apprentissage par swipe (like/dismiss/add). Endpoints : `GET /recommendations` (groupé + filtre par catégorie, pour supporter les deux UIs possibles), `POST /recommendations/:id/feedback`, `POST /recommendations/generate` (lancé aussi en auto après un import Steam).

**HowLongToBeat via IGDB** -- Pas d'API publique HLTB ; IGDB expose `game_time_to_beats` (durée "normally"). Sert à normaliser l'engagement : 20h sur un jeu de 134h (BG3) pèsent moins que 30h sur un jeu de 25h. Fallback `log(heures)` quand la donnée manque (fréquent sur les nouveautés).

**Validation E2E réelle = 7 bugs que les tests mockés cachaient** -- Campagne de 50 scénarios en HTTP réel sur deux vraies bibliothèques Steam (13 et 197 jeux), 50/50 au vert sur les deux. A révélé et corrigé : mauvaise variable d'env (TWITCH_CLIENT_ID), hydratation IGDB non idempotente (doublons de catalogue), `releaseStatus` faux pour les jeux à venir, génération concurrente créant des doublons de reco (réglé par un verrou consultatif Postgres par user), et jeux médiocres remontés par la similarité.

**Affinage de l'algo pendant l'E2E (écart spec assumé)** -- Le match genre/tag, d'abord une somme plafonnée, saturait à 1 sur les grosses bibliothèques (plus aucune discrimination) : remplacé par une similarité cosinus non saturante. Et plutôt qu'un seuil sur la note (inutilisable : un mauvais jeu peu noté est indiscernable d'une nouveauté), la qualité conditionne désormais la similarité -- un jeu médiocre ne remonte plus juste parce qu'il ressemble à tes goûts. Résultat : découverte pilotée par la qualité.

**IA locale (Qwen) en stretch post-MVP** -- L'algo reste volontairement le pilote (déterministe, explicable au jury, ancré dans le catalogue IGDB). L'explication "pourquoi" de chaque reco est générée par règles, sans dépendance IA ; le LLM re-ranker/explicateur reste optionnel derrière une interface, pour plus tard.

---

## 22 juin 2026

**Routes IGDB de découverte (à venir + détail), pour le front de Loreleï** -- Deux GET qui proxifient IGDB en direct avec cache Redis : `GET /games/upcoming` (jeux dont la date de sortie est future, tri par hype par défaut ou `sort=date`, items avec genres+plateformes pour les filtres timeline) et `GET /games/igdb/:igdbId` (détail riche en un seul appel IGDB : screenshots, vidéos, plateformes, modes, similaires...). Choix : proxy live plutôt qu'hydratation BDD -- notre catalogue ne contient que des jeux possédés (déjà sortis), un feed "à venir" servi depuis la base renverrait quasi rien. TTL 1h (liste) / 24h (détail).

**Flux "clic sur un jeu de ma collection"** -- `igdbId` désormais exposé dans le DTO collection : le front récupère l'id dès la liste/détail et appelle `GET /games/igdb/:igdbId`. Décorrélé (pas de route collection couplée au proxy), réutilise la route de détail unique.

**9 alertes Dependabot corrigées** -- Bump des transitives vulnérables (undici 6.27.0, form-data 3.0.5/4.0.6, tar 7.5.16, js-yaml 4.2.0, esbuild 0.28.1) via `pnpm update` + `pnpm.overrides` pour celles bloquées par un parent qui les pinne (js-yaml via @redocly/openapi-core).

**Validation E2E réelle (API locale, infra du PC)** -- API lancée sur le Mac, branchée sur Redis/Postgres du PC + vraie API IGDB (pas de déploiement PC nécessaire). `/games/upcoming` renvoie les vraies sorties à venir (GTA VI, Fable, Wolverine en tête de hype ; `sort=date` = sorties du lendemain), `/games/igdb/1020` le détail riche (GTA V : 18 screenshots, 4 vidéos, plateformes, modes, similaires, vraies URLs). 400/404/401 corrects. Flux collection validé : `igdbId` exposé puis chaînage vers le détail IGDB. Cache Redis confirmé (clés `igdb:*` + TTL 1h/24h).

**Tests** -- 79 tests API au vert sur le module (client/dto/service discovery/routes IGDB + DTO collection), unitaires avec deps injectées (pas de réseau). Typecheck + lint OK après le bump de deps.

**Fail-fast quand Postgres est injoignable (#64)** -- Les tests pendaient ~10 min sans message quand le host BDD ne répondait pas (Docker éteint / Tailscale coupé), parce que le client postgres n'avait pas de timeout de connexion. Ajout d'un `connect_timeout` court (3s) sur le client en env de test + un preflight `globalSetup` vitest (`assertDbReachable`) qui fait échouer tout le run en ~3s avec un message clair (`BDD injoignable sur <host> — lance pnpm docker:up`). Bug reproduit avant le fix (host non routable 192.0.2.1 = pend ; port fermé = échec immédiat, non concerné). Suite API au vert (269 tests).

---

## 23 juin 2026

**Refresh des recos (demande de Loreleï)** -- Avant, le seul moyen de changer un jeu proposé était de swiper (feedback) ou de relancer `generate` (déterministe → même top). Frustrant : refresh ne renouvelait que les cartes déjà déclinées. Ajout d'un vrai "passer" distinct du feedback : colonne `skipped_at`, nouvel endpoint `POST /recommendations/refresh { skip: [ids] }` (1 id = une carte, plusieurs = les 3 d'un coup) qui renvoie le set groupé à jour. La liste trie `skipped_at ASC NULLS FIRST, score DESC` : jamais-vus d'abord, puis passés du plus ancien au plus récent → rotation infinie, les jeux reviennent après le tour du pool, jamais tout de suite. Le skip ne pollue pas le profil de goût (seul `feedback` apprend).

**OpenAPI désynchronisé (corrigé au passage)** -- Le script `generate:openapi` n'enregistrait pas `recommendationsRoutes` (oubli) : aucune route reco n'était dans `openapi.json`. Ajouté → les 4 routes recos apparaissent maintenant dans `/docs`. DBML remis à jour (table `recommendations` : `bucket`, `skipped_at`, enum bucket et index manquants).

**Résilience connexion BDD (révélée par l'E2E)** -- Pendant la validation, l'enrichissement IGDB (opération longue, ~2,5 min) plantait en `CONNECTION_CLOSED` : une connexion du pool restée inactive pendant les appels IGDB se faisait couper par le NAT (Tailscale + Docker Desktop), Postgres lui restait debout. Deux parades : `withDbRetry` (helper `@nextquest/db` qui rejoue une opération idempotente sur erreur de connexion transitoire) appliqué aux écritures enrich/hydrate, et `idle_timeout: 30` sur le client postgres.js (recycle proprement une connexion inactive avant que le NAT ne la coupe). Après fix, enrich des 252 jeux en 0 échec.

**Validation E2E réelle (biblio Steam liloulei + IGDB live)** -- Flux complet rejoué en HTTP réel : import 252 jeux → enrich → génération 60 recos (3 buckets) → refresh. Vérifié : refresh groupé (les 3 cartes changent), refresh par carte (une seule bouge), rotation des 20 du pool avec retour du 1er jeu après le tour complet, skip qui ne pollue pas le profil (0 feedback), feedback qui exclut toujours. `GET /games/upcoming` renvoie les vraies sorties (GTA VI, Fable...) en tri hype et date, `GET /games/igdb/:id` le détail riche. Suite API : 313 tests verts.

---

## 20 juillet 2026

**Abandon de l'IA pour la reco (le moteur algorithmique suffit)** -- Sortie définitive du re-ranker/explicateur LLM (Qwen local) du périmètre, stretch post-MVP compris. Le moteur déjà livré (similarité de contenu genres/thèmes/studio, cap de diversité, non-répétition, découverte multi-source, similaires par contenu) couvre le besoin. Raisons : explicable et démontrable au jury, déterministe donc testable, et sans dépendance à un LLM local non déployable (PC de dev uniquement, incompatible avec la contrainte de disponibilité). Docs alignées (README, DBML, instructions projet) : "Recommandations IA" devient "moteur de recommandation algorithmique".

**Collection & import UX (auto-import, jaquettes live, ajout manuel IGDB)** -- Branche `feat/collection-import-ux`, 3 features. (1) Auto-import Steam à la 1re liaison : `linkSteamAccount` renvoie `isFirstLink`, le callback propage `first=0|1`, le front auto-déclenche l'import. (2) Modale de progression qui poll `GET /platforms/steam/import/status` (~500 ms) et fait monter les jaquettes une par une pendant l'enrichissement de fond (corrige au passage le refresh manuel obligatoire) ; progression suivie dans Redis, best-effort, aucune migration. (3) Ajout manuel via recherche live IGDB (`GET /games/igdb/search`) + `POST /collection/from-igdb` (crée le jeu depuis IGDB si absent puis l'ajoute), avec choix de plateforme et badge "déjà en collec". E2E réel côté IGDB validé (recherche → ajout → doublon 409). Ajouts front : système de toast, `usePlatforms`, endpoint `GET /platforms`. Suite : API 397 tests, web 224 tests.

---

## 21 juillet 2026

**Refonte "exclusion" -> "ignoré" (flag sur user_games, plus de table dédiée)** -- La 1re version (table `user_game_exclusions`) recréait le `user_game` en backlog à la réintégration : le statut (terminé, temps de jeu...) était perdu. Remplacé par un flag `excluded_at` directement sur `user_games` (migration 0009, `DROP TABLE user_game_exclusions` + `ADD COLUMN excluded_at`). Un jeu ignoré garde sa ligne intacte, juste masquée de la vue par défaut ; restaurer ne touche qu'`excluded_at`, le statut ne bouge jamais. Nouvelles routes `POST /collection/:userGameId/ignore|restore` (204) remplacent `GET/POST .../exclusions...` ; `GET /collection` prend un `view=library|ignored`. Import Steam : l'upsert ne réactive jamais un jeu ignoré (`excluded_at` absent du `set` du conflit).

---

## 22 juillet 2026

**Qualité des recommandations (PR #106)** -- Fin des recos absurdes : plus jamais de jeu sur une plateforme non possédée (seuil ≥ 2 jeux + PC si Steam lié, `game_platforms` enfin peuplée + migration de référence des igdb_id), plus de DLC/éditions (`game_type`/`version_parent` persistés), les jeux ignorés sortent du profil de goût sans jamais redevenir recommandables, et plancher de 5 votes joueurs en découverte (fini les indés à 3 votes en tête). L'ajout manuel enrichit désormais complètement le jeu (bug sournois attrapé en review finale : le `last_synced_at` posé à l'insert rendait l'enrichissement muet). Backfill du catalogue exécuté. Validation : 455 tests API, E2E réel sur ma bibliothèque. Décision durable : signal de note 100 % joueurs (jamais la presse), IGDB seul suffit -- benchmark 200 jeux, couverture excellente même sur le rétro.

**Vulnérabilités Dependabot corrigées** -- tar ≥ 7.5.19 (DoS critique), js-yaml ≥ 4.3.0 borné < 5 (la leçon vite 8 : jamais de floor sans plafond sur une transitive), shell-quote ≥ 1.9.0. Se fermeront au passage sur main.

**MVP COMPLET (milestone 6/6 fermé)** -- La fermeture de #58 (moteur de reco : profil de goût, candidats IGDB, scoring, swipe, écran Next Quest) clôt le dernier lot du MVP, onze mois avant la soutenance. Restent des issues post-MVP (queue de jobs #68, re-sync #70, notifications #71, keywords #72) et deux petites (#40 device_name, #108 accepter-la-quête → collection).

---

**Backend "sorties de jeux" (timeline)** -- 5 routes : référentiel des genres, recherche IGDB avec `scope=upcoming`, suivi de sortie (follow/unfollow/liste), le tout persistant en BDD (table `user_followed_games`, hydratation du jeu au moment du follow donc pas de dépendance IGDB à la lecture). `igdbId` exposé dans les recommandations (#110), pour que le front puisse rebrancher `RecoCard.goToGame` sur la fiche jeu.

**Précision des dates de sortie** -- IGDB donne parfois une date floue (ex. "2027" = fin de période) : nouvel enum `release_date_precision` (day/month/quarter/year/tbd) calculé depuis `release_dates.date_format`, pour que le front affiche "2027" ou "T4 2027" plutôt qu'une fausse date exacte.

**Refresh quotidien** -- Cron in-process (pas d'infra en plus au stade actuel) avec verrou Redis pour garantir un seul run même à plusieurs instances API, migration vers un worker BullMQ documentée en commentaire si besoin futur. Rafraîchit date/précision/hype des jeux à venir du catalogue, trace les changements de date/statut dans `game_updates`.

**Légalité IGDB** -- Vérifié les CGU : usage non-commercial actuel OK sans démarche particulière, mais accord explicite du côté IGDB/Twitch et attribution visible seront requis avant toute mise en ligne commerciale de NextQuest.

**Validation E2E réelle** -- API branchée sur la vraie BDD + vrai IGDB (compte jetable créé puis supprimé) : les 23 genres seedés matchent IGDB live, follow/unfollow (idempotent), 404 sur un igdbId inexistant, refresh manuel (62 jeux vérifiés/mis à jour), recommandations avec `igdbId` sur toutes les cartes. Suppression du compte jetable vérifiée : la cascade RGPD purge bien `user_followed_games` avec le reste. 495 tests API verts.

---

## 23 juillet 2026

**Jeux annoncés sans date visibles dans la Timeline (#114)** -- Découvert en testant la #107 : les requêtes IGDB filtraient `first_release_date > now`, or null ne matche jamais une comparaison IGDB — The Witcher 4 et ses 400+ hypes (et TES VI, 492 !) étaient invisibles du feed et de la recherche upcoming. Fix : branche `= null` avec garde-fou `hypes >= 1` sur le feed trié par hype (le tri par date reste chronologique pur), recherche élargie sans garde (le nom filtre déjà), précision forcée à `tbd` par construction. E2E réel : TES VI 2e du feed, TW4 dans feed + recherche, follow d'un jeu TBD propre (stocké date null / precision tbd).

---

## 24 juillet 2026

**Upload d'avatar + profil étendu** -- Stockage objet S3-compatible : MinIO rejoint le docker-compose (portable S3/R2 en prod par simple config, SDK AWS officiel). Upload multipart validé par magic bytes puis re-encodé systématiquement via sharp (WebP 512x512, clé fixe par user) : les pixels servis ne sortent jamais du fichier d'origine.

**Profil enrichi** -- `country`, `birthdate`, `favorite_platform`, `social_links` (jsonb whitelisté https) éditables via PATCH /users/me. Loreleï branche ce qu'elle veut côté front (KAN-71), le reste sera nettoyé plus tard.

**RGPD storage** -- La cascade BDD ne couvre pas le bucket : `purgeUserStorage(userId)` livré et testé, le futur hard delete de compte devra l'appeler avant le DELETE FROM users (documenté dans schema.dbml).

**Validation E2E réelle** -- Chaîne complète contre le MinIO du PC : upload JPEG 951 Ko -> WebP 512x512 servi publiquement, PATCH persisté, DELETE 204 puis objet 404. 539 tests API verts.

**Suppression et restauration de compte (RGPD)** -- `DELETE /users/me` demande le mot de passe pour les comptes locaux, puis place le compte en grace de 30 jours (sessions révoquées, compte invisible). Un login sur ce compte renvoie 403 `accountPendingDeletion` avec un token de restauration (JWT 15 min) plutôt que le 401 habituel. `POST /auth/restore` vérifie ce token, annule le soft delete et rouvre une session complète.

**Purge quotidienne** -- Le cron traite les comptes dont la grace est expirée dans un ordre strict : `purgeUserStorage` (bucket) d'abord, puis la demande RGPD passée à `completed`, puis le `DELETE FROM users` qui déclenche la cascade. Si le stockage objet est injoignable, le compte est sauté et retenté au run suivant -- jamais de purge BDD sans purge du bucket.

**Pas d'anonymisation pendant la grace** -- Décision : les données restent intactes pendant les 30 jours, juste invisibles via les guards `deleted_at`. Anonymiser partiellement aurait compliqué une restauration fidèle pour rien. La purge est totale (bucket + BDD) à l'expiration de la grace, pas une anonymisation différée.

---

## 25 aout 2026

**21 des 23 alertes Dependabot corrigées** -- Dont une critique (`@nuxt/devtools` < 3.3.1 : RPC non authentifié permettant l'exécution de commandes arbitraires) et une RCE serveur Nuxt via compilation de template runtime. Bump de `nuxt` en 3.21.11 et des transitives `postcss`, `nanoid`, `js-yaml`, `undici`, `brace-expansion`, `fast-uri`, `tar`, `find-my-way`.

**Cause racine des récidives** -- Les overrides étaient écrits en floor nu (`postcss: ">=8.5.10"`) : un floor déjà satisfait n'invalide pas la résolution figée du lockfile, donc pnpm gardait la version vulnérable (jusqu'à 4 versions de `postcss` cohabitaient). Désormais chaque override porte le floor de la version patchée **et** un plafond de majeure (`">=8.5.23 <9"`), ce qui force la re-résolution sans risquer la majeure suivante (leçon vite 8 / js-yaml 5).

**@fastify/swagger-ui passé en 6.1.1** -- `@fastify/static` n'est patché qu'à partir de la 10.1.2 (contournement de garde de route par path traversal) et swagger-ui 5 le pinne en `^9`. La majeure 6 ne retire que le paramètre déprécié `useUnsafeMarkdown`, qu'on n'utilise pas.

**2 vulnérabilités de plus trouvées par `pnpm audit`** -- Dependabot ne voit pas tout : `nanoid` demande en réalité la 3.3.18 (avis GHSA-2v37-7h3g-55p8) et non la 3.3.16 annoncée, et `qs` (DoS `qs.stringify`, tiré par `supertest`) n'était pas remonté du tout. Les deux corrigés. `pnpm audit` ne laisse plus que les 2 `image-size`.

**Non corrigeable : image-size** -- 2 alertes DoS (parsers ICNS/JXL/HEIF) sur `image-size` 1.2.1, tiré par `metro`, le bundler d'Expo. Aucune version patchée n'existe encore en amont, et la dépendance est de développement mobile uniquement (jamais exposée à une image tierce en production). À re-vérifier au prochain bump d'Expo.

## 2 novembre 2026

**Alertes Dependabot : toutes traitées** -- Les 60 alertes ouvertes au 30/10 (+ 10 arrivées le week-end) sont corrigées par overrides pnpm, floor patché + plafond de majeure : `fast-jwt` (dont une critique), `fastify`, `undici`, `fast-uri`, `@xmldom/xmldom`, `devalue`, `vite`, `vitest`, `sharp`, `compression`, `svgo`, `browserslist`, `happy-dom` 21, etc. `image-size` passe en 2.x : metro ne l'appelle qu'avec un Buffer, signature inchangée.

**Vite 8.1.6 et le crash HMR de juillet** -- Le pin `vite 8.0.16` bloquait trois alertes. Cause réelle du crash `handleUpgrade() was called more than once` : Nuxt 3 coupe le websocket du serveur Vite SSR avec `server.hmr: false`, mais Vite 8.1 ne regarde plus que `server.ws`. Le SSR branchait donc un second listener sur le même serveur HTTP. Contourné par un hook `vite:extendConfig` dans `nuxt.config.ts`, vérifié avec un vrai navigateur. À retirer avec Nuxt 4.

**Nuxt : 6 alertes rejetées, migration Nuxt 4 planifiée (#161)** -- Pas de correctif en 3.x. Aucune ne nous expose : notre seule route rule (`/timeline` en `ssr: false`) ne protège rien, on n'utilise ni server islands ni `useHeadSafe`, et le routeur `pages/` est actif. L'issue #161 dit quand ça cesse d'être vrai.

**`pnpm audit` : 25 failles hors radar corrigées sur 37** -- Dont 3 critiques (`shell-quote`, `simple-git` via les devtools Nuxt) et `node-forge` (via Expo). Famille `vue` alignée en 3.5.44, `vue-i18n` 11.4.16, `zod` 4.6.7. Restent 12 low/moderate : Nuxt 3 (#161), `glob` et `minimatch` (majeure suivante uniquement), `deepmerge` (pas de patch).

## 16 novembre 2026

**5 nouvelles alertes Dependabot traitées** -- `node-forge` (4 avis, 3 medium + 1 low, tiré par `@expo/cli`, outillage de dev mobile) : override pnpm relevé à `>=1.4.3 <2`. `@nuxt/schema` (GHSA-mjrq-cffv-q4qc, serveur de dev uniquement) : Nuxt 3 est en fin de vie, pas de correctif en 3.x. On applique le contournement officiel, `workspaceDir` fixé à la racine du monorepo dans `nuxt.config.ts`, pour que Nuxt ne retienne jamais un dossier parent contenant un lockfile oublié. Alerte rejetée ensuite, suivie dans la migration Nuxt 4 (#161).

## 17 novembre 2026

**Backlog de user stories (`docs/user-stories.md`)** -- 56 stories en 11 épics, alignées sur le cahier des charges v1.1 et ses trois personas (Maxime, Émilie, Lucas). Chaque story a son rôle, son besoin, son bénéfice, des critères d'acceptation vérifiables, une priorité MoSCoW et un état. Priorité et état sont deux axes séparés : 17 faites, 7 en cours, 32 à faire, « fait » voulant dire faisable de bout en bout sur le web.

**Suivi sur Trello** -- Une carte par story (critères en liste à cocher) et une carte par livraison passée, rangées en Backlog produit, Backlog JB, Backlog Loreleï, En cours, En revue, Fait. Les anciennes cartes sont archivées, pas supprimées.

**Diaporama des user stories (`presentation/user-stories/`)** -- Support de la présentation du 20/11 : le parcours d'une joueuse en cinq stories (inscription, import Steam, statut, suivi des sorties, recommandations) avec les écrans réels, la carte des épics et le backlog complet en annexe. Même design system que le web, scène 1920x1080 mise à l'échelle, export PDF possible.

**Migration Nuxt 3 vers Nuxt 4 (#161)** -- `nuxt` passe en `^4.6.4` et `vue-router` en `^5.4.0` ; Nuxt 4.6 exige `vite ^8.3.5`, l'override est donc figé en exact 8.3.8. Je retire les deux contournements Nuxt 3 de `nuxt.config.ts` (`workspaceDir` et le hook `vite:extendConfig`) : le HMR vérifié dans un vrai navigateur ne produit plus l'erreur `handleUpgrade`. Les 8 alertes Dependabot visant `nuxt` < 4 disparaissent.

**Ce que Nuxt 4 a cassé côté code** -- `noUncheckedIndexedAccess` est actif dans son tsconfig (des `!` dans 13 fichiers de tests, un `?.` dans `useFocusTrap`), et `$fetch` est désormais un auto-import de `#build/fetch` : `vi.stubGlobal('$fetch')` ne l'atteint plus, `useAuth.test.ts` passe par `mockNuxtImport('$fetch')`. Les tests de stores ont besoin de l'environnement `nuxt`. Reste un avertissement `useLayout` (Vuetify entre en collision avec l'auto-import natif), sans effet.

## 10 decembre 2026

**Pourquoi les failles revenaient malgre l'auto-merge Dependabot** -- Les 27 alertes ouvertes visaient toutes des dependances indirectes, que les PR Dependabot de version ne touchent pas ; nos overrides plafonnes et le refus des majeures bloquaient aussi ses PR de securite. Les deux PR groupees (#179, #180) etaient rouges : react-native monte seul hors du SDK Expo (TS7016 au typecheck mobile).

**Dependabot recadre** -- react-native, react et `@types/react` ne montent plus qu'avec le SDK Expo, `expo`/`expo-*` en correctifs seulement, et le groupe `minor-and-patch` exclut explicitement les paquets sensibles (vuetify ressortait dans les deux groupes).

**pnpm 12 + 18 alertes corrigees** -- Passage de pnpm 10 a 12 (`.npmrc` replie dans `pnpm-workspace.yaml`, `allowBuilds` remplace `onlyBuiltDependencies`, `pnpm/action-setup` v6.1.1). Overrides releves avec plafond de majeure : cross-spawn, ws, terser, node-forge, minimatch, vue-i18n/@intlify, tar 7.x. Restent tar 8 et glob 14, que seule une montee du SDK Expo debloquera.

**Audit quotidien automatique** -- Nouveau workflow : `pnpm audit --fix=update` corrige dans les plages declarees et ouvre une PR qui ne touche que le lockfile (fusion seule si pas de majeure, pas de nouveau paquet, versions de plus de 3 jours). Le reste va dans une issue suivie. Fusion sans humain si on branche une GitHub App, procedure dans `docs/setup-github.md`.

**SDK Expo 58 et fin des alertes tar** -- L'app mobile passe du SDK 52 au 58 (react-native 0.88.2, React 19.3) : react-native 0.86 tournait hors SDK depuis une montée isolée de Dependabot, et `main` pointait vers `expo-router`, absent. `tar` passe en 8.x pour son seul parent `@mapbox/node-pre-gyp` (n'utilise que `extract`/`create`, build CJS conservé), prouvé par le build Nitro. `@vue/test-utils` 2.6 sort glob de la plage vulnérable. Restent 2 avis modérés sur glob, sans correctif hors majeure, suivis dans l'issue de l'audit quotidien.

---

## 18 decembre 2026

**Timeline : filtres côté API (TIM-02, TIM-03, TIM-05)** -- `GET /games/upcoming` accepte `genre`, `platform`, `company` (ids IGDB, répétables, « au moins un ») et une période `from` / `to`. Les filtres partent dans la requête IGDB, pas en mémoire : la pagination reste juste. Chaque jeu porte ses studios et éditeurs (`companies`), d'où une clé de cache `v3`.

**Jeux courts (REC-04)** -- `maxPlaytime` (minutes) sur `GET /recommendations` et sur le refresh. Seuls les jeux à durée connue et inférieure ou égale sont gardés : une durée inconnue n'est jamais présentée comme courte. En mode groupé, un bucket vide de jeux courts n'est pas rechargé pour autant.

**Accepter une quête ajoute le jeu (#108)** -- Le feedback `added` met le jeu dans la collection en « à faire », ou réactive le jeu ignoré, dans la même transaction. Un verrou consultatif par joueur et par jeu empêche le doublon que la contrainte unique laisse passer (lignes sans plateforme).

**Filtre multi-statut (STA-02)** -- `status` est répétable sur `GET /collection` (union des statuts). Côté web, cocher deux statuts ne filtrait plus rien : corrigé dans `useGameList`.

**Règles du CDC appliquées** -- Le temps de jeu d'un jeu importé est en lecture seule (409 sur `PATCH`). `@fastify/helmet` est enfin enregistré (en-têtes de sécurité). Nouvelle route `GET /users/:userId` : la visibilité du profil (PRO-01) s'applique, avec un 404 identique pour un compte inexistant, supprimé ou non visible, pour ne rien révéler.

**Epic Compte, stories indispensables (CPT-02, CPT-05, CPT-07)** -- Validation d'email par lien, mot de passe oublie et suppression de compte fiabilisee. Les jetons sont aleatoires, stockes hashes (SHA-256), a usage unique, a duree limitee, et un seul jeton actif par type et par adresse. La demande de reinitialisation repond pareil pour une adresse connue ou inconnue (anti-enumeration), et un reset revoque toutes les sessions.

**Service d'email generique** -- Module `lib/mail` (transport Nodemailer, gabarits FR/EN, Mailpit en dev) sans rien de specifique a l'auth : les futures notifications le reutiliseront. Aucune donnee saisie par l'utilisateur dans les gabarits de compte, liens construits depuis `WEB_APP_URL` et jamais depuis l'en-tete Host.

**Suppression de compte (CPT-07)** -- Reprise de la branche #119 apres audit. Confirmation par mot de passe (ou par pseudo pour un compte sans mot de passe), grace de 30 jours, purge en une transaction par compte sous verrou Redis a jeton, restore token lie a la date exacte de la suppression (un jeton ancien ne peut plus annuler une suppression ulterieure).

**Jetons d'acces et revocation** -- Les JWT d'acces passent en liste blanche (`typ: "access"`) : restore token et state Steam ne passent plus `requireAuth`. Une cle Redis par utilisateur invalide les jetons emis avant une suppression ou un reset. `TRUST_PROXY` pilote `trustProxy` (absent = adresse du socket), pour qu'un `X-Forwarded-For` forge ne change pas la cle de limitation.

**Limites de debit inactives, corrigees** -- `preHandler: app.rateLimit()` est ignore quand le plugin est enregistre en global (4 requetes sur 4 passaient avec max 2). Login et OAuth passent en `config: { rateLimit }`, avec un test qui prouve le 429. Steam, follow et igdb ont la meme faille, hors de ce chantier.

**OAuth** -- Microsoft n'est jamais considere verifie (faille nOAuth : `mail` et `userPrincipalName` ne prouvent rien en multi-tenant), Google l'est si `verified_email` vaut `true`. Un profil n'est lie par email a un compte local, ou ne recoit un restore token, que si l'email est verifie des deux cotes, sinon `error=account_exists`. La migration 0015 repasse en non verifies les comptes Microsoft existants. Toutes les erreurs du callback redirigent vers `/auth/callback`, et lier un provider a un compte en grace est refuse en 403 (#118).

**Secret JWT obligatoire en production** -- Le repli de developpement est lisible dans le depot. L'API refuse de demarrer en production si `JWT_SECRET` est absent ou egal a la valeur d'exemple.

**Limites assumees** -- Le mot-cle (pseudo) n'est pas une re-authentification : la securite d'une suppression sans mot de passe vient de l'email de demande et de la grace de 30 jours. Si Redis est en panne, les jetons d'acces deja emis restent acceptes 15 min au plus. Les emails sont compares a la casse pres.

**Plateformes externes : etude de faisabilite** -- PSN n'a pas d'API officielle : import via la librairie communautaire `psn-api` (jeton colle par le joueur, consentement explicite, seul le refresh token est garde, chiffre). Xbox : connexion Microsoft officielle, a confirmer par un essai. Epic et Nintendo : aucune API ouverte, seulement de la retro-ingenierie, donc ajout manuel par la recherche IGDB.

**Pattern Adapter + Registry pour les plateformes** -- Chaque plateforme implemente `PlatformAdapter` (recuperer la bibliotheque, rapprocher les jeux, statut initial) et s'enregistre dans un registre. L'import commun ne connait que l'interface : ajouter PSN ou Xbox revient a ecrire un adaptateur. Steam est passe le premier, sans changer son contrat HTTP.

**File de jobs BullMQ (#68)** -- L'enrichissement IGDB quitte le fire-and-forget pour une file sur le Redis existant : jobs persistes, 3 essais avec backoff, worker dans un processus separe. Deduplication par utilisateur tant que le job attend ; la cle est retiree au demarrage pour ne jamais perdre un jeu ajoute pendant l'execution. Limite connue : un seul worker a la fois (limite IGDB globale), un limiteur partage viendra si on en lance plusieurs.

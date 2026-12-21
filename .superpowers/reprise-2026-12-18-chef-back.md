# Reprise : Chef de chantiers NextQuest, plan du back (18/12/2026 au soir)

## Rôle de cette session

Session « Chef de chantiers » de NextQuest, dans le dossier principal (détaché sur `origin/develop`). Elle ne code pas :
elle lance, coordonne et fusionne les chantiers (skill `chef-de-chantiers`). Messages des agents :
`orca orchestration check --terminal <mon terminal>` (le handle change à chaque redémarrage d'Orca : `orca terminal list | grep NextQuest`).

## Documents

- Plan du back : `docs/specs/2026-12-18-plan-back.md` (vagues, règles, ordre des migrations).
- Audit de départ : `docs/specs/2026-12-18-audit-etat-projet.md`.
- Backlog : `docs/user-stories.md` (sur develop depuis #195).

## État au départ de JB

- develop = d6647d5. Fusionnées aujourd'hui : #195 (backlog), #196 (retrait du nom de machine), #198 (Finitions du socle, #108 fermée), #197 (socle plateformes + BullMQ, #68 fermée).
- PR #149 de Loreleï (profil, avatar par défaut) ROUVERTE (fermée par erreur le 30/10) : à remettre à jour par elle (Nuxt 4, pnpm 12, CI rouge). Chevauche la purge de stockage du chantier Compte.
- Chantiers (worktrees sous `/Volumes/SSD-JB/DevEnv/orca-workspaces/NextQuest/`), arrêtés le 18/12 au soir, chacun avec `docs/specs/reprise-<slug>.md` dans son worktree :
  - `compte-indispensables` (branche feature/compte-indispensables) : API finie (CPT-02, 05, 07, #118, rate limit auth/oauth), écrans web en cours. Migration 0015 générée. Prochaine étape : écrans web, puis PR. Choix JB : page avec bouton « Valider mon adresse ».
  - `finitions-socle` (branche feature/visibilite-amis-defaut) : visibilité par défaut friends_only + rate limit follow. Migration NON générée : feu vert après la fusion de Compte (elle sera la 0016). Base locale nextquest_finitions_test à supprimer à la fin.
  - `plateformes` (branche feature/plateformes-sync, empilée sur #197 fusionnée) : synchro, succès, PSN, rate limit steam/igdb. Migration après Compte et Finitions. Signalera un correctif du gestionnaire d'erreurs commun (fuite de error.message sur les 500).
- Conteneurs Colima `nextquest-postgres` et `nextquest-redis` ARRÊTÉS (pas supprimés, données gardées). Relance : `docker start nextquest-postgres nextquest-redis` (Postgres en 5433 via l'override local).

## Étapes à la reprise

1. Relancer chaque agent sur SA session, dans le terminal de son workspace, avec le message « reprise, lis docs/specs/reprise-<slug>.md » :
   - Compte : `claude --resume 66d0f9da-0ee5-4a1e-80ce-e481683ee114` (bb32c2a poussé ; écrans web en wip, 33 tests du profil rouges)
   - Finitions : `claude --resume 1b7b4826-f02b-4a0f-885a-1ffb6a6bc940` (e72e719 poussé ; attend le feu vert 0016 après Compte)
   - Plateformes : `claude --resume 78253e81-4e17-4e3a-a55e-0de444875f8e` (bfb3388 poussé)
2. Ordre des fusions et migrations : Compte (0015), puis Finitions (0016), puis Plateformes. Feu vert de génération à chacun, une fois la précédente dans develop.
3. Après Compte : lancer le chantier « Collection étendue » (vague 2). Puis « Déploiement » (démo en local : images Docker de prod, compose de prod, CI qui construit les images, procédure écrite).

## Pièges

- Les agents écrivaient au chef de Jay (rapports.md visait /Users/jayb/DEV/Jay/jay) : corrigé le 18/12. Le chef de Jay a gardé environ 8 messages NextQuest non lus, à ignorer.
- Fusion : `gh pr merge <N> --squash --admin`, sans attendre Loreleï (règle du 18/12), SANS --delete-branch tant que le worktree du chantier vit ; vérifier que la base de la PR contient develop.
- Vérifier le préfixe Conventional Commits du titre de PR avant fusion (#198 est entrée sans).
- Zsh : `git show "$B:chemin"` entre guillemets (sinon `:a` est un modificateur zsh).

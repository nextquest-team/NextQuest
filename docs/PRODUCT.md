# NextQuest : le produit

Résumé des principes. Le détail est dans [les user stories](user-stories.md) (backlog et état), la
[roadmap du MVP](roadmap-mvp.md) et le [README](../README.md).

## Pour qui

Les joueurs de jeux vidéo dont la ludothèque est répartie entre plusieurs plateformes. Trois profils de référence
dans les user stories : occasionnel, passionné et collectionneur, social.

## Quel problème

Une bibliothèque éparpillée, un retard de jeux accumulé et la question « à quoi jouer ensuite ? ».

## Ce qu'il fait

- Compte par email ou par Google et Microsoft.
- Liaison du compte Steam et import des jeux et des heures.
- Collection : recherche, ajout, statut et progression.
- Recommandations expliquées, ajustées par les retours du joueur.
- Calendrier des sorties et suivi de jeux.

L'état exact de chaque fonction est dans les user stories : ne pas le déduire de ce résumé.

## Ce qui n'est pas encore là

Social, alertes, fil d'actualité, autres plateformes (PSN, Xbox, Nintendo, Epic), application mobile (écran de
démarrage seulement dans `apps/mobile`).

## Principes de décision

1. La connexion au compte et la liaison d'une plateforme de jeu sont deux choses distinctes.
2. La note d'un jeu vient des joueurs (IGDB), jamais de la presse.
3. La recommandation repose sur un algorithme ancré dans le catalogue réel ; elle ne doit pas inventer de jeu.
4. Accessibilité WCAG 2.1 AA, français et anglais, chargement de page sous 3 secondes.
5. Données personnelles : suppression possible en une action (voir [sécurité](SECURITY.md)).
6. Projet de certification : les choix d'architecture doivent rester explicables par l'équipe.

## À confirmer par l'équipe

- La roadmap prévoit un modèle de langage local pour reclasser les recommandations : toujours d'actualité ?
- Que devient la roadmap du MVP, dont l'échéance est passée ?
- Le mobile est-il prioritaire avant la soutenance ?

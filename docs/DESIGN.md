# NextQuest : principes d'interface

Tirés du code de `apps/web`. L'application mobile n'a pas encore de design propre.

## Univers

Aventure et parchemin : quête, boussole, sac d'aventurier, boutons façon écussons cousus.

## Couleurs

- Un seul thème clair, `nextquest`, défini dans `apps/web/nuxt.config.ts` : brun `#5C3317` (principal), crème
  `#F8F4EA` (surfaces), beige `#EDE8DC` (fond), or `#C8A44A` (notes), rouge `#8B1F1F` (erreurs).
- Les mêmes couleurs sont dupliquées en variables `--nq-*` dans `apps/web/assets/css/main.css` : modifier les deux.
- Focus : `--nq-focus` (vert foncé).

## Typographie

`--nq-font` : Knights Quest (polices locales dans `public/fonts`), repli Georgia.

## Composants

- Vuetify et icônes Material Design (`mdi`).
- Composants maison dans `components/ui/` : `PatchButton`, `PatchInput`, `SocialButton`, `BackButton`,
  `PageHeader`, `AppToast`, `ScreenshotModal`. Les réutiliser.
- La plupart des écrans ont une version bureau et une version mobile (`*Desktop.vue`, `*Mobile.vue`) : un
  changement se vérifie dans les deux.

## Ton et langue

- L'interface tutoie, avec un vocabulaire de quête.
- Français et anglais (`i18n/locales/`), langue détectée puis mémorisée. Toute chaîne passe par ces fichiers.

## Accessibilité

- Cible WCAG 2.1 AA, contrôlée par axe dans `tests-e2e/`.
- Focus clavier visible ; tout `outline: none` doit restaurer `:focus-visible`.
- `prefers-reduced-motion` coupe les animations.
- Modales : `role="dialog"` et piège de focus (`useFocusTrap`).

## À confirmer par l'équipe

- Des emojis figurent dans des textes de l'accueil guidé : les garde-t-on ?
- L'application mobile reprendra-t-elle le même univers visuel ?

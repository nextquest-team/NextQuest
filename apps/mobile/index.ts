import { registerRootComponent } from "expo";

import App from "./App";

// Point d'entree explicite : "expo/AppEntry" cherche App.tsx par un chemin relatif a
// node_modules/expo, ce qui ne marche pas dans un monorepo pnpm.
registerRootComponent(App);

import type { PlatformAdapter } from "./platform-adapter.js";

export class UnknownPlatformError extends Error {
  constructor(public readonly code: string) {
    super(`Plateforme "${code}" non geree`);
    this.name = "UnknownPlatformError";
  }
}

// Registre : code de service -> adaptateur. Chaque adaptateur s'y enregistre
// a l'import de son module.
const adapters = new Map<string, PlatformAdapter>();

export function registerAdapter(adapter: PlatformAdapter): void {
  adapters.set(adapter.serviceCode, adapter);
}

export function getAdapter(code: string): PlatformAdapter {
  const adapter = adapters.get(code);
  if (!adapter) throw new UnknownPlatformError(code);
  return adapter;
}

export function listAdapters(): PlatformAdapter[] {
  return [...adapters.values()];
}

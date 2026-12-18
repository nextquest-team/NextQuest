// Travaux lances sans attendre (envoi d'email apres une reponse). On les suit
// pour que l'arret du serveur et les tests puissent attendre leur fin, et on
// absorbe leurs erreurs : un echec d'envoi ne doit ni planter le process ni
// changer la reponse deja partie (anti-enumeration).

interface BackgroundLogger {
  error(obj: unknown, msg?: string): void;
}

const pending = new Set<Promise<void>>();

export function runInBackground(
  name: string,
  job: () => Promise<unknown>,
  log?: BackgroundLogger,
): void {
  const tracked = (async () => {
    // On cede la main avant de commencer : meme la partie synchrone du job
    // (hachage, construction de requete) doit tourner apres l'envoi de la
    // reponse, pour que son temps ne trahisse rien (anti-enumeration).
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      await job();
    } catch (err) {
      // Pas de donnees du job dans le journal : un email ou un lien est sensible.
      if (log) log.error({ err, job: name }, "tache d'arriere-plan en echec");
      else console.error(`tache d'arriere-plan en echec : ${name}`, err);
    }
  })().finally(() => pending.delete(tracked));
  pending.add(tracked);
}

// Attend tous les travaux en cours, y compris ceux lances pendant l'attente. Ne rejette jamais.
export async function drainBackgroundJobs(): Promise<void> {
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
}

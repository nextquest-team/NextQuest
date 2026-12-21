// Erreurs communes aux adaptateurs : la file de jobs s'en sert pour decider
// d'un nouvel essai ou d'un statut visible par le joueur.

// Acces refuse ou donnees inaccessibles (profil prive, cle refusee) : reessayer
// ne changera rien tant que le joueur n'a pas agi. Le message est lisible par lui.
export class PlatformAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlatformAccessError";
  }
}

// Panne passagere (reseau, 5xx, limite de debit) : la file doit rejouer le job.
export class RetryablePlatformError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryablePlatformError";
  }
}

// Jeton expire ou revoque (PSN, Xbox) : le joueur doit relier son compte, rien ne
// sert de reessayer. Le statut de synchro passe a `reauth_required`.
export class ReauthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReauthRequiredError";
  }
}

// Le compte externe est deja lie a un AUTRE utilisateur (unicite service + compte
// externe). Le message ne dit jamais a qui : ce serait reveler un lien entre comptes.
export class ExternalAccountAlreadyLinkedError extends Error {
  constructor() {
    super("Ce compte est deja lie a un autre profil NextQuest");
    this.name = "ExternalAccountAlreadyLinkedError";
  }
}

// Vrai si l'erreur vient de la contrainte d'unicite (service, compte externe).
// Drizzle met l'erreur postgres dans `cause` (ou la renvoie telle quelle selon la version).
export function isExternalAccountConflict(err: unknown): boolean {
  const pg = (err as { cause?: unknown })?.cause ?? err;
  const { code, constraint_name } = (pg ?? {}) as {
    code?: string;
    constraint_name?: string;
  };
  return (
    code === "23505" &&
    constraint_name === "connected_services_service_id_external_user_id_unique"
  );
}

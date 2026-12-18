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

// Contrat du module d'email. Le transport ne connait ni gabarit ni concept
// d'authentification : il envoie un message deja rendu (Adapter). Les
// notifications futures reutilisent ce meme contrat.

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}

export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}

export type MailLocale = "fr" | "en";

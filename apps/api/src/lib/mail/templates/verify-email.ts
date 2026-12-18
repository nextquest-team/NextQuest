import { htmlLayout, type RenderedMail } from "./layout.js";

export interface VerifyEmailData {
  link: string;
}

// Aucune donnee saisie par l'utilisateur dans les gabarits d'authentification : salutation generique.
export const verifyEmail = {
  fr: ({ link }: VerifyEmailData): RenderedMail => {
    const intro = "Bienvenue sur NextQuest. Confirme ton adresse email pour finir la creation de ton compte.";
    const footer = "Si tu n'es pas a l'origine de cette inscription, ignore simplement ce message.";
    return {
      subject: "Confirme ton adresse email",
      text: `${intro}\n\n${link}\n\n${footer}`,
      html: htmlLayout({
        title: "Confirme ton adresse email",
        paragraphs: [intro],
        action: { label: "Confirmer mon adresse", url: link },
        footer,
      }),
    };
  },
  en: ({ link }: VerifyEmailData): RenderedMail => {
    const intro = "Welcome to NextQuest. Confirm your email address to finish creating your account.";
    const footer = "If you did not sign up, simply ignore this message.";
    return {
      subject: "Confirm your email address",
      text: `${intro}\n\n${link}\n\n${footer}`,
      html: htmlLayout({
        title: "Confirm your email address",
        paragraphs: [intro],
        action: { label: "Confirm my address", url: link },
        footer,
      }),
    };
  },
};

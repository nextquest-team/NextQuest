import { htmlLayout, type RenderedMail } from "./layout.js";

export interface PasswordResetData {
  link: string;
  ttlMinutes: number;
}

export const passwordReset = {
  fr: ({ link, ttlMinutes }: PasswordResetData): RenderedMail => {
    const intro = `Tu as demandé à réinitialiser ton mot de passe NextQuest. Ce lien est valable ${ttlMinutes} minutes et ne peut servir qu'une fois.`;
    const footer = "Si tu n'es pas à l'origine de cette demande, ignore ce message : ton mot de passe reste inchangé.";
    return {
      subject: "Réinitialisation de ton mot de passe",
      text: `${intro}\n\n${link}\n\n${footer}`,
      html: htmlLayout({
        title: "Réinitialisation de ton mot de passe",
        paragraphs: [intro],
        action: { label: "Choisir un nouveau mot de passe", url: link },
        footer,
      }),
    };
  },
  en: ({ link, ttlMinutes }: PasswordResetData): RenderedMail => {
    const intro = `You asked to reset your NextQuest password. This link is valid for ${ttlMinutes} minutes and can be used only once.`;
    const footer = "If you did not request this, ignore this message: your password is unchanged.";
    return {
      subject: "Reset your password",
      text: `${intro}\n\n${link}\n\n${footer}`,
      html: htmlLayout({
        title: "Reset your password",
        paragraphs: [intro],
        action: { label: "Choose a new password", url: link },
        footer,
      }),
    };
  },
};

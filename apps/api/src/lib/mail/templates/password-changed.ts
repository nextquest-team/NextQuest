import { htmlLayout, type RenderedMail } from "./layout.js";

export interface PasswordChangedData {
  resetLink: string;
}

export const passwordChanged = {
  fr: ({ resetLink }: PasswordChangedData): RenderedMail => {
    const intro = "Le mot de passe de ton compte NextQuest vient d'être modifié et toutes tes sessions ont été déconnectées.";
    const warn = "Si ce n'était pas toi, réinitialise-le immédiatement :";
    return {
      subject: "Ton mot de passe a été modifié",
      text: `${intro}\n\n${warn}\n${resetLink}`,
      html: htmlLayout({
        title: "Ton mot de passe a été modifié",
        paragraphs: [intro, warn],
        action: { label: "Réinitialiser mon mot de passe", url: resetLink },
      }),
    };
  },
  en: ({ resetLink }: PasswordChangedData): RenderedMail => {
    const intro = "The password of your NextQuest account was just changed and all your sessions were signed out.";
    const warn = "If this was not you, reset it right away:";
    return {
      subject: "Your password was changed",
      text: `${intro}\n\n${warn}\n${resetLink}`,
      html: htmlLayout({
        title: "Your password was changed",
        paragraphs: [intro, warn],
        action: { label: "Reset my password", url: resetLink },
      }),
    };
  },
};

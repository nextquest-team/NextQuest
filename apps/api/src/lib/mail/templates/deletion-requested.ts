import { htmlLayout, type RenderedMail } from "./layout.js";

export interface DeletionRequestedData {
  purgeAfter: Date;
  loginLink: string;
}

// Date au format ISO court (UTC) : lisible dans les deux langues et sans dependance a la locale du serveur.
function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export const deletionRequested = {
  fr: ({ purgeAfter, loginLink }: DeletionRequestedData): RenderedMail => {
    const intro = `Ta demande de suppression de compte NextQuest est enregistree. Tes donnees seront definitivement effacees apres le ${day(purgeAfter)}.`;
    const restore = "Tu peux annuler d'ici la en te reconnectant.";
    return {
      subject: "Suppression de ton compte NextQuest",
      text: `${intro}\n\n${restore}\n${loginLink}`,
      html: htmlLayout({
        title: "Suppression de ton compte",
        paragraphs: [intro, restore],
        action: { label: "Me reconnecter", url: loginLink },
      }),
    };
  },
  en: ({ purgeAfter, loginLink }: DeletionRequestedData): RenderedMail => {
    const intro = `Your NextQuest account deletion request is recorded. Your data will be permanently erased after ${day(purgeAfter)}.`;
    const restore = "You can cancel until then by signing in again.";
    return {
      subject: "Deletion of your NextQuest account",
      text: `${intro}\n\n${restore}\n${loginLink}`,
      html: htmlLayout({
        title: "Account deletion",
        paragraphs: [intro, restore],
        action: { label: "Sign in again", url: loginLink },
      }),
    };
  },
};

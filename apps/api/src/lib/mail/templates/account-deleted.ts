import { htmlLayout, type RenderedMail } from "./layout.js";

export type AccountDeletedData = Record<string, never>;

export const accountDeleted = {
  fr: (_data: AccountDeletedData): RenderedMail => {
    const intro = "Ton compte NextQuest et toutes ses données ont été définitivement supprimés.";
    return {
      subject: "Ton compte NextQuest a été supprimé",
      text: intro,
      html: htmlLayout({ title: "Compte supprimé", paragraphs: [intro] }),
    };
  },
  en: (_data: AccountDeletedData): RenderedMail => {
    const intro = "Your NextQuest account and all its data have been permanently deleted.";
    return {
      subject: "Your NextQuest account was deleted",
      text: intro,
      html: htmlLayout({ title: "Account deleted", paragraphs: [intro] }),
    };
  },
};

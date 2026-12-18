import type { MailLocale } from "../types.js";
import type { RenderedMail } from "./layout.js";
import { verifyEmail, type VerifyEmailData } from "./verify-email.js";
import { passwordReset, type PasswordResetData } from "./password-reset.js";
import { passwordChanged, type PasswordChangedData } from "./password-changed.js";
import { deletionRequested, type DeletionRequestedData } from "./deletion-requested.js";
import { accountDeleted, type AccountDeletedData } from "./account-deleted.js";

// Nom du gabarit -> donnees attendues. Les notifications ajouteront leurs
// entrees ici, sans toucher au transport (Registry).
export interface TemplateMap {
  "auth.verify-email": VerifyEmailData;
  "auth.password-reset": PasswordResetData;
  "auth.password-changed": PasswordChangedData;
  "account.deletion-requested": DeletionRequestedData;
  "account.deleted": AccountDeletedData;
}

type TemplateSet<D> = Record<MailLocale, (data: D) => RenderedMail>;

const templates: { [K in keyof TemplateMap]: TemplateSet<TemplateMap[K]> } = {
  "auth.verify-email": verifyEmail,
  "auth.password-reset": passwordReset,
  "auth.password-changed": passwordChanged,
  "account.deletion-requested": deletionRequested,
  "account.deleted": accountDeleted,
};

export function renderTemplate<K extends keyof TemplateMap>(
  name: K,
  locale: MailLocale,
  data: TemplateMap[K],
): RenderedMail {
  return templates[name][locale](data);
}

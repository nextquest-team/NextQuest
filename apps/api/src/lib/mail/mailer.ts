import { MemoryMailTransport } from "./memory.transport.js";
import { SmtpMailTransport } from "./smtp.transport.js";
import { resolveMailTransportName } from "./config.js";
import { renderTemplate, type TemplateMap } from "./templates/registry.js";
import type { MailLocale, MailTransport } from "./types.js";

let transport: MailTransport | null = null;

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return value.trim().toLowerCase() === "true";
}

function buildTransport(): MailTransport {
  if (resolveMailTransportName() === "memory") return new MemoryMailTransport();
  return new SmtpMailTransport({
    host: process.env.SMTP_HOST ?? "localhost",
    port: Number(process.env.SMTP_PORT) || 587,
    secure: envFlag(process.env.SMTP_SECURE, false),
    requireTLS: envFlag(process.env.SMTP_REQUIRE_TLS, true),
    from: process.env.MAIL_FROM ?? "NextQuest <no-reply@localhost>",
    user: process.env.SMTP_USER || undefined,
    pass: process.env.SMTP_PASS || undefined,
  });
}

export function getMailTransport(): MailTransport {
  transport ??= buildTransport();
  return transport;
}

// Pour les tests : injecte un transport (ou null pour revenir au choix par l'environnement).
export function setMailTransportForTests(next: MailTransport | null): void {
  transport = next;
}

export function normalizeLocale(locale: string | undefined | null): MailLocale {
  return locale === "en" ? "en" : "fr";
}

// Rend le gabarit dans la langue demandee (repli fr) puis le confie au transport.
export async function sendTemplate<K extends keyof TemplateMap>(
  name: K,
  recipient: { to: string; locale?: string | null },
  data: TemplateMap[K],
): Promise<void> {
  const rendered = renderTemplate(name, normalizeLocale(recipient.locale), data);
  await getMailTransport().send({ to: recipient.to, ...rendered });
}

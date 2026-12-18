import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryMailTransport } from "../mail/memory.transport.js";
import { sendTemplate, setMailTransportForTests } from "../mail/mailer.js";
import { assertProductionMailConfig, resolveMailTransportName } from "../mail/config.js";
import { escapeHtml } from "../mail/templates/escape.js";

const link = "https://app.example.test/auth/verify-email?token=abc&x=<b>";

describe("sendTemplate", () => {
  let transport: MemoryMailTransport;
  beforeEach(() => {
    transport = new MemoryMailTransport();
    setMailTransportForTests(transport);
  });
  afterEach(() => setMailTransportForTests(null));

  it.each([
    ["fr", "Confirme ton adresse email"],
    ["en", "Confirm your email address"],
    ["de", "Confirme ton adresse email"],
    [undefined, "Confirme ton adresse email"],
    [null, "Confirme ton adresse email"],
  ])("locale %s : sujet %s", async (locale, subject) => {
    await sendTemplate("auth.verify-email", { to: "a@example.test", locale }, { link });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({ to: "a@example.test", subject });
  });

  // Casse attrapee : lien interpole sans echappement dans le HTML (injection par une valeur dans l'URL).
  it("echappe le lien dans le HTML et le laisse tel quel dans la version texte", async () => {
    await sendTemplate("auth.verify-email", { to: "a@example.test", locale: "fr" }, { link });
    const mail = transport.sent[0]!;
    expect(mail.html).toContain("token=abc&amp;x=&lt;b&gt;");
    expect(mail.html).not.toContain("<b>");
    expect(mail.text).toContain(link);
  });

  it.each([
    ["auth.password-reset", { link, ttlMinutes: 30 }, "30"],
    ["auth.password-changed", { resetLink: link }, "modifie"],
    ["account.deletion-requested", { purgeAfter: new Date("2027-03-05T10:00:00Z"), loginLink: link }, "2027-03-05"],
    ["account.deleted", {}, "supprimes"],
  ] as const)("le gabarit %s se rend en fr et contient ses donnees", async (name, data, expected) => {
    await sendTemplate(name, { to: "a@example.test", locale: "fr" }, data as never);
    const mail = transport.sent[0]!;
    expect(mail.text).toContain(expected);
    expect(mail.html).toContain(expected);
    expect(mail.subject.length).toBeGreaterThan(0);
  });

  it("le gabarit d'expiration annonce la duree donnee en anglais", async () => {
    await sendTemplate("auth.password-reset", { to: "a@example.test", locale: "en" }, { link, ttlMinutes: 45 });
    expect(transport.sent[0]!.text).toContain("valid for 45 minutes");
  });
});

describe("escapeHtml", () => {
  it("echappe les cinq caracteres sensibles", () => {
    expect(escapeHtml(`<script>alert("x")</script>&'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;",
    );
  });
});

describe("controle de configuration au demarrage", () => {
  const full = {
    NODE_ENV: "production",
    MAIL_TRANSPORT: "smtp",
    SMTP_HOST: "smtp.example.test",
    MAIL_FROM: "NextQuest <no-reply@example.test>",
    WEB_APP_URL: "https://app.example.test",
  };

  it("accepte une configuration de production complete", () => {
    expect(() => assertProductionMailConfig(full)).not.toThrow();
  });

  it("refuse MAIL_TRANSPORT=memory en production", () => {
    expect(() => assertProductionMailConfig({ ...full, MAIL_TRANSPORT: "memory" })).toThrow(/memory/);
  });

  it.each(["SMTP_HOST", "MAIL_FROM", "WEB_APP_URL"])("refuse l'absence de %s en production", (name) => {
    expect(() => assertProductionMailConfig({ ...full, [name]: "" })).toThrow(name);
  });

  it("n'impose rien hors production", () => {
    expect(() => assertProductionMailConfig({ NODE_ENV: "development" })).not.toThrow();
  });

  it("choisit memory par defaut en test et smtp sinon", () => {
    expect(resolveMailTransportName({ NODE_ENV: "test" })).toBe("memory");
    expect(resolveMailTransportName({ NODE_ENV: "development" })).toBe("smtp");
    expect(resolveMailTransportName({ NODE_ENV: "test", MAIL_TRANSPORT: "smtp" })).toBe("smtp");
  });
});

describe("transport SMTP", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("nodemailer");
  });

  // Casse attrapee : requireTLS oublie (liens a jeton en clair) ou auth envoyee sans utilisateur (Mailpit refuserait).
  it.each([
    [{ user: undefined, requireTLS: true }, false],
    [{ user: "u", pass: "p", requireTLS: false }, true],
  ])("configure nodemailer avec %o", async (opts, hasAuth) => {
    const createTransport = vi.fn(() => ({ sendMail: vi.fn() }));
    vi.resetModules();
    vi.doMock("nodemailer", () => ({ default: { createTransport } }));
    const { SmtpMailTransport } = await import("../mail/smtp.transport.js");
    new SmtpMailTransport({ host: "h", port: 25, secure: false, from: "f@example.test", ...opts });
    const arg = (createTransport.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(arg.requireTLS).toBe(opts.requireTLS);
    expect("auth" in arg).toBe(hasAuth);
  });
});

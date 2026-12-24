import nodemailer, { type Transporter } from "nodemailer";
import type { MailMessage, MailTransport } from "./types.js";

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  // STARTTLS obligatoire : sans lui, un serveur qui ne l'annonce pas (ou un
  // attaquant qui le masque) ferait partir les liens a jeton en clair.
  requireTLS: boolean;
  from: string;
  user?: string;
  pass?: string;
}

export class SmtpMailTransport implements MailTransport {
  private readonly transporter: Transporter;

  constructor(private readonly options: SmtpTransportOptions) {
    this.transporter = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.secure,
      requireTLS: options.requireTLS,
      // Authentification seulement si un utilisateur est configure (Mailpit n'en a pas).
      ...(options.user ? { auth: { user: options.user, pass: options.pass ?? "" } } : {}),
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.options.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: message.headers,
    });
  }
}

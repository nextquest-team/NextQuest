import type { MailMessage, MailTransport } from "./types.js";

// Transport en memoire : garde les messages pour que les tests puissent les lire.
export class MemoryMailTransport implements MailTransport {
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }

  clear(): void {
    this.sent.length = 0;
  }
}

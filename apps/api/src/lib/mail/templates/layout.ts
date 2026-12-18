import { escapeHtml } from "./escape.js";

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

// Gabarit HTML minimal commun : titre, paragraphes, bouton optionnel.
// Les textes viennent des gabarits ; les liens sont echappes ici.
export function htmlLayout(opts: {
  title: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer?: string;
}): string {
  const paragraphs = opts.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
  const action = opts.action
    ? `<p><a href="${escapeHtml(opts.action.url)}">${escapeHtml(opts.action.label)}</a></p>` +
      `<p>${escapeHtml(opts.action.url)}</p>`
    : "";
  const footer = opts.footer ? `<p><small>${escapeHtml(opts.footer)}</small></p>` : "";
  return (
    `<!doctype html><html><body style="font-family:sans-serif;line-height:1.5">` +
    `<h1>${escapeHtml(opts.title)}</h1>${paragraphs}${action}${footer}</body></html>`
  );
}

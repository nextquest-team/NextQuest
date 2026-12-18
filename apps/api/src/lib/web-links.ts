// Base unique des liens vers le web : WEB_APP_URL, avec repli sur
// OAUTH_REDIRECT_URL (ancien nom, conserve pour compatibilite), puis le web local.
// Jamais l'en-tete Host, que le client peut forger pour detourner un lien de reinitialisation.
export function webAppUrl(): string {
  const raw =
    process.env.WEB_APP_URL?.trim() ||
    process.env.OAUTH_REDIRECT_URL?.trim() ||
    "http://localhost:3001";
  return raw.replace(/\/+$/, "");
}

export function webLink(path: string, params: Record<string, string> = {}): string {
  const url = new URL(`${webAppUrl()}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

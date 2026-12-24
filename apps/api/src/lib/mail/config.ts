// Controle de configuration des emails au demarrage. En production, mieux vaut
// refuser de demarrer que perdre des emails (verification, reinitialisation)
// en silence parce que le transport est en memoire ou qu'un lien pointerait ailleurs.

export type MailTransportName = "smtp" | "memory";

export function resolveMailTransportName(env: NodeJS.ProcessEnv = process.env): MailTransportName {
  const configured = env.MAIL_TRANSPORT?.trim();
  if (configured === "smtp" || configured === "memory") return configured;
  return env.NODE_ENV === "test" ? "memory" : "smtp";
}

export function assertProductionMailConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== "production") return;

  const problems: string[] = [];
  if (resolveMailTransportName(env) === "memory") {
    problems.push("MAIL_TRANSPORT=memory est interdit en production");
  }
  for (const name of ["SMTP_HOST", "MAIL_FROM", "WEB_APP_URL"]) {
    if (!env[name]?.trim()) problems.push(`${name} est obligatoire en production`);
  }
  if (problems.length > 0) {
    throw new Error(`Configuration des emails invalide : ${problems.join(" ; ")}`);
  }
}

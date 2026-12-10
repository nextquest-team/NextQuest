// Compare le lockfile avant/après `pnpm audit --fix=update` et décide si la
// correction automatique peut devenir une PR. Aucune dépendance : le script
// tourne dans le job d'audit, qui lit du code non fiable (le lockfile), donc on
// reste sur Node nu.
//
// Usage : node audit-lockfile.mjs <avant.lock> <apres.lock> <avant.json> <apres.json> <dossier-sortie>
// Écrit dans <dossier-sortie> : verdict, resume-pr.md, resume-issue.md.
//
// Les fonctions pures sont exportées (et testées) ; l'I/O est tout en bas.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Une version résolue il y a moins de 3 jours est refusée : une version
// malveillante est le plus souvent retirée du registre dans ce délai.
export const AGE_MINIMUM_MS = 3 * 24 * 60 * 60 * 1000;

// --- Lecture du lockfile (v9) -------------------------------------------------

// Les clés de la section `packages:` ressemblent à `  'name@1.2.3':` ou
// `  name@1.2.3:` (quotes si le nom commence par @). Les suffixes de peers
// `(react@19)` n'apparaissent que dans `snapshots:`, mais on les retire quand
// même par prudence.
export function parsePackages(lockText) {
  const paquets = new Map();
  let dedans = false;
  for (const ligne of lockText.split("\n")) {
    if (/^\S/.test(ligne)) {
      dedans = ligne.startsWith("packages:");
      continue;
    }
    if (!dedans) continue;
    const m = /^ {2}(['"]?)(\S.*?)\1:\s*$/.exec(ligne);
    if (!m) continue;
    const cle = m[2].replace(/\(.*$/, "");
    const arobase = cle.indexOf("@", 1);
    if (arobase === -1) continue;
    const nom = cle.slice(0, arobase);
    const version = cle.slice(arobase + 1);
    if (!paquets.has(nom)) paquets.set(nom, new Set());
    paquets.get(nom).add(version);
  }
  return paquets;
}

// Lignes présentes après et absentes avant (comparaison de multi-ensembles :
// un lockfile contient beaucoup de lignes identiques).
export function lignesAjoutees(avantText, apresText) {
  const compte = new Map();
  for (const l of avantText.split("\n")) compte.set(l, (compte.get(l) ?? 0) + 1);
  const ajoutees = [];
  for (const l of apresText.split("\n")) {
    const n = compte.get(l) ?? 0;
    if (n > 0) compte.set(l, n - 1);
    else ajoutees.push(l);
  }
  return ajoutees;
}

// Une dépendance qui ne vient pas du registre : tarball, dépôt git, URL.
// On vise les lignes de résolution et les valeurs, pas le texte libre
// (`deprecated: '... https://...'` est fréquent et inoffensif).
const LIGNE_SUSPECTE = new RegExp(
  [
    String.raw`^\s*resolution:.*(tarball:|git\+|github:|https?://|commit:|repo:)`,
    String.raw`^\s*['"]?\S*@(git\+|github:|https?:)`,
    String.raw`^\s*['"]?[^\s:]+['"]?:\s+['"]?(git\+|github:|https?://)`,
  ].join("|"),
);

export function lignesSuspectes(lignes) {
  return lignes.filter((l) => LIGNE_SUSPECTE.test(l));
}

// --- Règles de refus ----------------------------------------------------------

// `1.2.3` -> "1", `0.4.1` -> "0.4" (en 0.x, la mineure joue le rôle de majeure).
export function lignee(version) {
  const m = /^(\d+)\.(\d+)\./.exec(version);
  if (!m) return null;
  return m[1] === "0" ? `0.${m[2]}` : m[1];
}

// Compare les paquets avant/après. Renvoie les changements lisibles et les
// motifs de refus qui ne demandent pas le réseau.
export function comparerPaquets(avant, apres) {
  const refus = [];
  const changements = []; // { nom, retirees, ajoutees }
  const nouvelles = []; // { nom, version } à vérifier côté âge

  for (const [nom, versions] of apres) {
    const avantVersions = avant.get(nom);
    const ajoutees = [...versions].filter((v) => !avantVersions?.has(v));
    if (ajoutees.length === 0) continue;

    if (!avantVersions) {
      refus.push(`paquet apparu : ${nom}@${ajoutees.join(", ")}`);
      continue;
    }
    const lignees = new Set([...avantVersions].map(lignee));
    for (const v of ajoutees) {
      const l = lignee(v);
      if (l === null) {
        refus.push(`version non reconnue : ${nom}@${v}`);
      } else if (!lignees.has(l)) {
        refus.push(
          `changement de majeure : ${nom}@${v} (avant : ${[...avantVersions].join(", ")})`,
        );
      } else {
        nouvelles.push({ nom, version: v });
      }
    }
    const retirees = [...avantVersions].filter((v) => !versions.has(v));
    changements.push({ nom, retirees, ajoutees });
  }
  return { refus, changements, nouvelles };
}

// `temps` : Map "nom@version" -> date ISO de publication (ou undefined si inconnue).
export function versionsTropRecentes(nouvelles, temps, maintenant) {
  const refus = [];
  for (const { nom, version } of nouvelles) {
    const date = temps.get(`${nom}@${version}`);
    const t = date ? Date.parse(date) : NaN;
    if (Number.isNaN(t)) {
      refus.push(`date de publication introuvable : ${nom}@${version}, nouvel essai demain`);
    } else if (maintenant - t < AGE_MINIMUM_MS) {
      refus.push(`trop récente (moins de 3 jours) : ${nom}@${version}, nouvel essai demain`);
    }
  }
  return refus;
}

// --- Avis de sécurité ---------------------------------------------------------

// `pnpm audit --json` : { advisories: { <id>: { module_name, severity,
// github_advisory_id, patched_versions, title, findings: [{ version, paths }] } } }
export function listerAvis(auditJson) {
  const avis = [];
  for (const a of Object.values(auditJson?.advisories ?? {})) {
    const chemins = (a.findings ?? []).flatMap((f) => f.paths ?? []);
    avis.push({
      ghsa: a.github_advisory_id ?? String(a.id),
      paquet: a.module_name,
      severite: a.severity,
      titre: a.title,
      corrige: a.patched_versions,
      chemin: chemins[0] ?? "",
      nbChemins: chemins.length,
    });
  }
  return avis;
}

export function comparerAvis(avantJson, apresJson) {
  const avant = listerAvis(avantJson);
  const restantsIds = new Set(listerAvis(apresJson).map((a) => a.ghsa));
  return {
    avant,
    corriges: avant.filter((a) => !restantsIds.has(a.ghsa)),
    restants: listerAvis(apresJson),
  };
}

// --- Verdict et rendu ---------------------------------------------------------

export function decider({ avis, refus }) {
  if (avis.avant.length === 0) return "rien";
  // Une PR qui ne corrige aucun avis (simple dédoublonnage du lockfile) n'a pas d'intérêt.
  if (refus.length > 0 || avis.corriges.length === 0) return "aucune-pr";
  return "pr";
}

// Antislash echappe en premier, sinon un "\|" deja present casserait la cellule.
const cellule = (s) =>
  String(s ?? "").replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

export function rendrePr({ changements, avis }) {
  const l = [];
  l.push("Mise à jour automatique du lockfile par l'audit quotidien (`pnpm audit --fix=update`).");
  l.push("Seul `pnpm-lock.yaml` change : aucune plage de `package.json`, aucun override.");
  l.push("");
  l.push("### Paquets mis à jour");
  l.push("");
  l.push("| Paquet | Avant | Après |");
  l.push("| --- | --- | --- |");
  for (const c of changements) {
    l.push(`| ${cellule(c.nom)} | ${cellule(c.retirees.join(", ") || "-")} | ${cellule(c.ajoutees.join(", "))} |`);
  }
  l.push("");
  l.push(`### Avis corrigés (${avis.corriges.length})`);
  l.push("");
  for (const a of avis.corriges) {
    l.push(`- ${a.ghsa} (${a.severite}) : ${a.paquet}, corrigé en ${a.corrige}`);
  }
  return l.join("\n") + "\n";
}

export function rendreIssue({ avis, refus, verdict }) {
  const l = [];
  l.push("Mis à jour par l'audit quotidien des dépendances. Ces avis demandent un choix humain");
  l.push("(montée de majeure ou override), aucune PR automatique n'est ouverte pour eux.");
  l.push("");
  if (refus.length > 0) {
    l.push("### Correction automatique refusée");
    l.push("");
    for (const r of refus) l.push(`- ${r}`);
    l.push("");
  }
  if (avis.restants.length === 0) {
    l.push(verdict === "pr" ? "Plus aucun avis ne reste après la PR automatique." : "Aucun avis restant.");
    return l.join("\n") + "\n";
  }
  const motif =
    refus.length > 0
      ? "correction automatique refusée (voir ci-dessus)"
      : "aucune version corrigée dans les plages déclarées : majeure ou override à décider";
  l.push(`### Avis restants (${avis.restants.length})`);
  l.push("");
  l.push("| Paquet | Sévérité | Avis | Version corrigée | Chemin (exemple) | Motif |");
  l.push("| --- | --- | --- | --- | --- | --- |");
  for (const a of avis.restants) {
    const chemin = a.chemin ? `${a.chemin}${a.nbChemins > 1 ? ` (+${a.nbChemins - 1})` : ""}` : "-";
    l.push(
      `| ${cellule(a.paquet)} | ${cellule(a.severite)} | ${cellule(a.ghsa)} | ${cellule(a.corrige)} | ${cellule(chemin)} | ${motif} |`,
    );
  }
  return l.join("\n") + "\n";
}

// Assemble tout sans toucher au disque ni au réseau (`temps` est déjà résolu).
export function analyser({ lockAvant, lockApres, auditAvant, auditApres, temps, maintenant }) {
  const avis = comparerAvis(auditAvant, auditApres);
  const { refus, changements, nouvelles } = comparerPaquets(parsePackages(lockAvant), parsePackages(lockApres));
  const suspectes = lignesSuspectes(lignesAjoutees(lockAvant, lockApres));
  for (const s of suspectes) refus.push(`source hors registre : ${s.trim().slice(0, 120)}`);
  refus.push(...versionsTropRecentes(nouvelles, temps, maintenant));
  const verdict = decider({ avis, refus });
  return {
    verdict,
    nouvelles,
    refus,
    resumePr: rendrePr({ changements, avis }),
    resumeIssue: rendreIssue({ avis, refus, verdict }),
  };
}

// --- I/O ----------------------------------------------------------------------

// Dates de publication via le registre npm. Une réponse manquante donne une
// date inconnue, que la règle d'âge traite comme un refus.
async function chargerTemps(nouvelles) {
  const temps = new Map();
  const parNom = new Map();
  for (const { nom, version } of nouvelles) {
    if (!parNom.has(nom)) parNom.set(nom, []);
    parNom.get(nom).push(version);
  }
  for (const [nom, versions] of parNom) {
    try {
      const rep = await fetch(`https://registry.npmjs.org/${encodeURIComponent(nom)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!rep.ok) continue;
      const doc = await rep.json();
      for (const v of versions) temps.set(`${nom}@${v}`, doc.time?.[v]);
    } catch {
      // Laissé vide : refus « date introuvable ».
    }
  }
  return temps;
}

async function main() {
  const [lockAvantPath, lockApresPath, auditAvantPath, auditApresPath, sortie] = process.argv.slice(2);
  if (!sortie) {
    console.error("usage : audit-lockfile.mjs <avant.lock> <apres.lock> <avant.json> <apres.json> <sortie>");
    process.exit(2);
  }
  const lockAvant = readFileSync(lockAvantPath, "utf8");
  const lockApres = readFileSync(lockApresPath, "utf8");
  const auditAvant = JSON.parse(readFileSync(auditAvantPath, "utf8"));
  const auditApres = JSON.parse(readFileSync(auditApresPath, "utf8"));

  // Premier passage sans réseau : inutile d'interroger le registre si un refus
  // ou un « rien à faire » est déjà acquis.
  let r = analyser({ lockAvant, lockApres, auditAvant, auditApres, temps: new Map(), maintenant: Date.now() });
  const sansAge = r.refus.filter((x) => !x.startsWith("date de publication introuvable"));
  if (sansAge.length === 0 && r.verdict !== "rien" && r.nouvelles.length > 0) {
    const temps = await chargerTemps(r.nouvelles);
    r = analyser({ lockAvant, lockApres, auditAvant, auditApres, temps, maintenant: Date.now() });
  }

  mkdirSync(sortie, { recursive: true });
  writeFileSync(`${sortie}/verdict`, r.verdict + "\n");
  writeFileSync(`${sortie}/resume-pr.md`, r.resumePr);
  writeFileSync(`${sortie}/resume-issue.md`, r.resumeIssue);
  console.log(`verdict : ${r.verdict}`);
  for (const x of r.refus) console.log(`refus : ${x}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

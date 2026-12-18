// Tests des règles de refus de l'audit quotidien. Lancer : node --test .github/scripts/audit-lockfile.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyser, parsePackages, lignee } from "./audit-lockfile.mjs";

const lock = (paquets, extra = "") =>
  `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      x: 1.0.0\n\npackages:\n\n` +
  paquets.map((k) => `  '${k}':\n    resolution: {integrity: sha512-abc}\n${extra}\n`).join("") +
  `snapshots:\n\n  foo@1.0.0: {}\n`;

const avisJson = (ids) => ({
  advisories: Object.fromEntries(
    ids.map((g, i) => [
      i,
      {
        github_advisory_id: g,
        module_name: "tar",
        severity: "high",
        title: "t",
        patched_versions: ">=7.5.8",
        findings: [{ version: "7.5.1", paths: ["a>tar"] }],
      },
    ]),
  ),
});

const MAINTENANT = Date.parse("2026-12-10T00:00:00Z");
const ANCIEN = "2026-11-01T00:00:00Z";
const RECENT = "2026-12-09T00:00:00Z";

function essai({ avant, apres, extraApres = "", temps = {}, restants = [] }) {
  return analyser({
    lockAvant: lock(avant),
    lockApres: lock(apres, extraApres),
    auditAvant: avisJson(["GHSA-aaaa", ...restants]),
    auditApres: avisJson(restants),
    temps: new Map(Object.entries(temps)),
    maintenant: MAINTENANT,
  });
}

test("cas nominal : montée de patch, PR", () => {
  const r = essai({ avant: ["tar@7.5.1"], apres: ["tar@7.5.8"], temps: { "tar@7.5.8": ANCIEN } });
  assert.equal(r.verdict, "pr");
  assert.deepEqual(r.refus, []);
  assert.match(r.resumePr, /tar \| 7\.5\.1 \| 7\.5\.8/);
  assert.match(r.resumePr, /GHSA-aaaa/);
});

test("paquet apparu : refus", () => {
  const r = essai({ avant: ["tar@7.5.1"], apres: ["tar@7.5.8", "nouveau@1.0.0"], temps: { "tar@7.5.8": ANCIEN } });
  assert.equal(r.verdict, "aucune-pr");
  assert.ok(r.refus.some((x) => x.includes("paquet apparu : nouveau")));
});

test("changement de majeure : refus", () => {
  const r = essai({ avant: ["tar@6.2.0"], apres: ["tar@7.5.8"], temps: { "tar@7.5.8": ANCIEN } });
  assert.equal(r.verdict, "aucune-pr");
  assert.ok(r.refus.some((x) => x.includes("changement de majeure")));
});

test("0.x : une nouvelle mineure compte comme une majeure", () => {
  assert.equal(lignee("0.4.1"), "0.4");
  const r = essai({ avant: ["tar@0.4.1"], apres: ["tar@0.5.0"], temps: { "tar@0.5.0": ANCIEN } });
  assert.ok(r.refus.some((x) => x.includes("changement de majeure")));
  const ok = essai({ avant: ["tar@0.4.1"], apres: ["tar@0.4.3"], temps: { "tar@0.4.3": ANCIEN } });
  assert.equal(ok.verdict, "pr");
});

test("ligne tarball ou git ajoutée : refus", () => {
  const r = essai({
    avant: ["tar@7.5.1"],
    apres: ["tar@7.5.8"],
    extraApres: "    resolution: {tarball: https://exemple.invalid/tar.tgz}",
    temps: { "tar@7.5.8": ANCIEN },
  });
  assert.equal(r.verdict, "aucune-pr");
  assert.ok(r.refus.some((x) => x.includes("source hors registre")));
});

test("texte deprecated avec une URL : pas de faux refus", () => {
  const r = essai({
    avant: ["tar@7.5.1"],
    apres: ["tar@7.5.8"],
    extraApres: "    deprecated: 'voir https://exemple.invalid'",
    temps: { "tar@7.5.8": ANCIEN },
  });
  assert.equal(r.verdict, "pr");
});

test("version trop récente (ou date inconnue) : refus", () => {
  const r = essai({ avant: ["tar@7.5.1"], apres: ["tar@7.5.8"], temps: { "tar@7.5.8": RECENT } });
  assert.equal(r.verdict, "aucune-pr");
  assert.ok(r.refus.some((x) => x.includes("trop récente")));
  const inconnue = essai({ avant: ["tar@7.5.1"], apres: ["tar@7.5.8"] });
  assert.ok(inconnue.refus.some((x) => x.includes("introuvable")));
});

test("aucun avis corrigé : pas de PR, avis restants dans l'issue", () => {
  const r = analyser({
    lockAvant: lock(["tar@7.5.1"]),
    lockApres: lock(["tar@7.5.1"]),
    auditAvant: avisJson(["GHSA-aaaa"]),
    auditApres: avisJson(["GHSA-aaaa"]),
    temps: new Map(),
    maintenant: MAINTENANT,
  });
  assert.equal(r.verdict, "aucune-pr");
  assert.match(r.resumeIssue, /GHSA-aaaa/);
});

test("aucun avis au départ : rien", () => {
  const r = analyser({
    lockAvant: lock(["tar@7.5.1"]),
    lockApres: lock(["tar@7.5.1"]),
    auditAvant: avisJson([]),
    auditApres: avisJson([]),
    temps: new Map(),
    maintenant: MAINTENANT,
  });
  assert.equal(r.verdict, "rien");
});

test("clés scopées et suffixes de peers", () => {
  const p = parsePackages(lock(["@scope/pkg@1.2.3", "tar@7.5.1(react@19.0.0)"]));
  assert.deepEqual([...p.get("@scope/pkg")], ["1.2.3"]);
  assert.deepEqual([...p.get("tar")], ["7.5.1"]);
});

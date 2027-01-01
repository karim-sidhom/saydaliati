// Récupère les pharmacies de NUIT (elles sont fixes) avec téléphone et GPS.
// Node 18+ : node nuits.mjs  -> nuits.json
// À lancer une fois par semaine, et le 1er juin / 1er septembre (changement d'horaires).
import { readFile, writeFile, rename } from "node:fs/promises";

const BASE = "https://www.pharmaciedegarde.tn/";
const GOUVERNORATS = [
  "ariana", "beja", "ben-arous", "bizerte", "gabes", "gafsa", "jendouba", "kairouan",
  "kasserine", "kebili", "le-kef", "mahdia", "manouba", "medenine", "monastir", "nabeul",
  "sfax", "sidi-bouzid", "siliana", "sousse", "tataouine", "tozeur", "tunis", "zaghouan",
];

function extraire(html, gouvernorat) {
  for (const [, json] of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    const donnees = JSON.parse(json);
    for (const liste of donnees["@graph"] ?? [donnees]) {
      if (liste["@type"] !== "ItemList" || !/pharmacies? de nuit/i.test(liste.name ?? "")) continue;
      const items = liste.itemListElement.map(({ item: p }) => ({
        nom: p.name,
        adresse: p.address?.streetAddress ?? null,
        ville: p.address?.addressLocality ?? null,
        gouvernorat,
        tel: p.telephone ?? null,
        lat: p.geo?.latitude ?? null,
        lon: p.geo?.longitude ?? null,
        ouvre: p.openingHoursSpecification?.opens ?? null,
        ferme: p.openingHoursSpecification?.closes ?? null,
      }));
      if (items.length !== liste.numberOfItems) throw new Error(`${items.length} lues, ${liste.numberOfItems} annoncées`);
      return items;
    }
  }
  throw new Error("aucune liste de nuit sur la page");
}

// Si un gouvernorat n'a pas pu être lu cette fois, on garde ce qu'on avait déjà pour lui.
async function completer(fichier, pharmacies, erreurs, valable) {
  let avant; try { avant = JSON.parse(await readFile(fichier, "utf8")); } catch { return; }
  if (!valable(avant)) return;
  for (let i = erreurs.length - 1; i >= 0; i--) {
    const l = avant.pharmacies.filter((p) => p.gouvernorat === erreurs[i].gouvernorat);
    if (l.length) { pharmacies.push(...l); erreurs.splice(i, 1); }
  }
}

// Numéro tunisien valable = +216 et 8 chiffres. Un numéro partagé par deux gouvernorats est faux quelque part : on l'enlève.
function nettoyerTel(liste) {
  const ou = {};
  for (const p of liste) {
    if (!/^\+216[2-9]\d{7}$/.test(p.tel ?? "")) p.tel = null;
    else (ou[p.tel] ??= new Set()).add(p.gouvernorat);
  }
  for (const p of liste) if (p.tel && ou[p.tel].size > 1) p.tel = null;
}

const pharmacies = [], erreurs = [];
for (const g of GOUVERNORATS) {
  try {
    const r = await fetch(`${BASE}${g}/`, { headers: { "User-Agent": "Saydaliati/1.0" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const l = extraire(await r.text(), g);
    pharmacies.push(...l);
    console.log(`${g} : ${l.length}`);
  } catch (e) {
    erreurs.push({ gouvernorat: g, erreur: e.message });
    console.error(`${g} : ERREUR ${e.message}`);
  }
  await new Promise((ok) => setTimeout(ok, 2000)); // on ménage leur serveur
}
if (pharmacies.length) await completer("nuits.json", pharmacies, erreurs, () => true);
nettoyerTel(pharmacies);
if (!pharmacies.length) { console.error("Rien récupéré : l'ancien nuits.json est conservé."); process.exit(1); }
await writeFile("nuits.json.tmp", JSON.stringify({
  releve: new Date().toISOString(), type: "nuit",
  source: "pharmaciedegarde.tn / Apothicare (CNOPT)", erreurs, pharmacies,
}, null, 2));
await rename("nuits.json.tmp", "nuits.json");
console.log(`Total : ${pharmacies.length}, ${erreurs.length} erreur(s)`);
if (erreurs.length) process.exitCode = 1;

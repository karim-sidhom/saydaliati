// Pharmacies de GARDE : samedi après-midi, dimanche et jours fériés, avec téléphone et GPS.
// Source : pharmaciedegarde.tn, qui publie la liste le jour même.
// Node 18+ : node gardes.mjs  -> gardes.json
// À lancer chaque jour à 9 h, 11 h, 14 h et 16 h (heure de Tunis).
// S'il n'y a pas de garde ce jour-là, le script n'écrit rien.
import { writeFile, rename } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const BASE = "https://www.pharmaciedegarde.tn/";
const GOUVERNORATS = [
  "ariana", "beja", "ben-arous", "bizerte", "gabes", "gafsa", "jendouba", "kairouan",
  "kasserine", "kebili", "le-kef", "mahdia", "manouba", "medenine", "monastir", "nabeul",
  "sfax", "sidi-bouzid", "siliana", "sousse", "tataouine", "tozeur", "tunis", "zaghouan",
];
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç" };
const texte = (h) => h.replace(/<[^>]+>/g, " ")
  .replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
  .replace(/&#(\d+);/g, (_, x) => String.fromCodePoint(+x))
  .replace(/&(\w+);/g, (m, n) => ENT[n] ?? m).replace(/\s+/g, " ").trim();

// null = la page ne publie pas de garde en ce moment
export function extraire(html, gouvernorat) {
  const nuit = new Set([...html.matchAll(/#nuit-(\d+)/g)].map((m) => m[1])); // à ne pas mélanger
  for (const bloc of html.split(/(?=<h2\b)/i).slice(1)) {
    const titre = texte(bloc.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ?? "");
    if (!/^pharmacies? de garde\b/i.test(titre) || /voisins/i.test(titre)) continue;
    const vues = new Map();
    for (const [, id, li] of bloc.matchAll(/<li class="ph[^"]*"[^>]*\bdata-ph="(\d+)"[^>]*>([\s\S]*?)<\/li>/g)) {
      if (nuit.has(id)) continue;
      const gps = li.match(/destination=(-?[\d.]+)(?:%2C|,)(-?[\d.]+)/i);
      vues.set(id, {
        nom: texte(li.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? ""),
        adresse: texte(li.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "") || null,
        gouvernorat,
        tel: li.match(/href="tel:([^"]+)"/)?.[1] ?? null,
        lat: gps ? +gps[1] : null, lon: gps ? +gps[2] : null,
      });
    }
    if (!vues.size) continue;
    const annonce = titre.match(/(\d+)$/);
    if (annonce && +annonce[1] !== vues.size) throw new Error(`${vues.size} lues, ${annonce[1]} annoncées`);
    return [...vues.values()];
  }
  return null;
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

async function main() {
  const date = new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
  const pharmacies = [], erreurs = [];
  for (const g of GOUVERNORATS) {
    try {
      const r = await fetch(`${BASE}${g}/`, { headers: { "User-Agent": "Saydaliati/1.0" }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const l = extraire(await r.text(), g);
      if (!l) throw new Error("pas de garde publiée");
      pharmacies.push(...l);
      console.log(`${g} : ${l.length}`);
    } catch (e) {
      erreurs.push({ gouvernorat: g, erreur: e.message });
      console.log(`${g} : ${e.message}`);
    }
    await new Promise((ok) => setTimeout(ok, 2000)); // on ménage leur serveur
  }
  nettoyerTel(pharmacies);
  if (!pharmacies.length) { console.log("Aucune garde publiée : gardes.json n'est pas modifié."); return; }
  await writeFile("gardes.json.tmp", JSON.stringify({
    date, releve: new Date().toISOString(), type: "garde",
    source: "pharmaciedegarde.tn / Apothicare (CNOPT)", erreurs, pharmacies,
  }, null, 2));
  await rename("gardes.json.tmp", "gardes.json");
  console.log(`Total : ${pharmacies.length} pharmacies, ${erreurs.length} gouvernorat(s) sans liste`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

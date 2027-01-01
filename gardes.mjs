// Pharmacies de GARDE : samedi après-midi, dimanche et jours fériés, avec téléphone et GPS.
// Source : pharmaciedegarde.tn, qui publie la liste le jour même.
// Node 18+ : node gardes.mjs  -> gardes.json
// À lancer chaque jour à 9 h, 11 h, 14 h et 16 h (heure de Tunis).
// S'il n'y a pas de garde ce jour-là, le script n'écrit rien.
import { readFile, writeFile, rename } from "node:fs/promises";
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
    if (!/^(pharmacies? )?de garde\b/i.test(titre) || /voisins|demain/i.test(titre)) continue;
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

// Jours où seules les pharmacies de garde ouvrent (heure de Tunis). Fêtes religieuses : ajouter les dates ici.
const FERIES = ["01-01", "03-20", "04-09", "05-01", "07-25", "08-13", "10-15", "12-17"], FERIES_MOBILES = [];
export function jourDeGarde(t) {
  const iso = t.toISOString().slice(0, 10), j = t.getUTCDay();
  return j === 0 || (j === 6 && t.getUTCHours() >= 13) || FERIES.includes(iso.slice(5)) || FERIES_MOBILES.includes(iso);
}

// Deuxième source : la liste « Garde de jour » de Tunisie Numérique.
// EN PAUSE : le 1er janvier 2027, elle montrait encore la liste de la veille. Mettre true pour la réactiver.
const SECOURS_TN = false;
export function extraireTN(html, gouvernorat, date) {
  for (const [, bloc] of html.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/gi)) {
    const m = texte(bloc.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? "")
      .match(/Garde de jour prévue le (\d{2})\/(\d{2})\/(\d{4})\s*\((\d+)\)/i);
    if (!m) continue;
    if (`${m[3]}-${m[2]}-${m[1]}` !== date) throw new Error("liste d'un autre jour");
    const l = [...bloc.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(([, li]) => {
      const [nom, ...reste] = texte(li).split(" · ");
      return { nom, adresse: reste.join(" · ") || null, gouvernorat, tel: null, lat: null, lon: null };
    });
    if (l.length !== +m[4]) throw new Error(`${l.length} lues, ${m[4]} annoncées`);
    return l.length ? l : null;
  }
  return null;
}

// Mémoire des fiches (téléphone, GPS), pour compléter la deuxième source qui n'en a pas
export const cle = (n) => n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, " ").split(" ").filter((m) => m && !["pharmacie", "ep", "epouse"].includes(m)).sort().join(" ");
function memoriser(memoire, html, g) {
  const m = (memoire[g] ??= {}), vus = new Set();
  for (const [, li] of html.matchAll(/<li class="ph[^"]*"[^>]*>([\s\S]*?)<\/li>/g)) {
    const k = cle(texte(li.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? ""));
    const gps = li.match(/destination=(-?[\d.]+)(?:%2C|,)(-?[\d.]+)/i);
    if (!k || !gps) continue;
    if (vus.has(k)) { delete m[k]; continue; } // deux pharmacies du même nom : on ne devine pas
    vus.add(k);
    m[k] = { tel: li.match(/href="tel:([^"]+)"/)?.[1] ?? null, lat: +gps[1], lon: +gps[2] };
  }
}
async function page(url) {
  const r = await fetch(url, { headers: { "User-Agent": "Saydaliati/1.0" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
const pause = () => new Promise((ok) => setTimeout(ok, 2000)); // on ménage leurs serveurs

async function main() {
  const t = new Date(Date.now() + 3600e3), date = t.toISOString().slice(0, 10), garde = jourDeGarde(t);
  const fiches = process.argv.includes("fiches"); // « node gardes.mjs fiches » : met seulement à jour la mémoire
  const pharmacies = [], erreurs = [], sources = new Set();
  const memoire = JSON.parse(await readFile("annuaire.json", "utf8").catch(() => "{}"));
  // Les deux plus grandes villes d'abord : hors jour de garde connu, si aucune n'en publie, on s'arrête
  for (const g of ["tunis", "sfax", ...GOUVERNORATS.filter((x) => x !== "tunis" && x !== "sfax")]) {
    if (!garde && !fiches && erreurs.length === 2 && !pharmacies.length) break;
    let l = null, src = "pharmaciedegarde.tn", raison = "";
    try { const h = await page(`${BASE}${g}/`); memoriser(memoire, h, g); l = fiches ? null : extraire(h, g); if (!l) raison = "pas de garde publiée"; }
    catch (e) { raison = e.message; }
    await pause();
    if (!l && garde && !fiches && SECOURS_TN) {
      try {
        l = extraireTN(await page(`https://www.tunisienumerique.com/pharmacies-de-garde/${g}/`), g, date); src = "Tunisie Numérique";
        if (l) l = l.map((p) => ({ ...p, ...memoire[g]?.[cle(p.nom)] })); else raison += " ; Tunisie Numérique : pas de liste";
      } catch (e) { raison += ` ; Tunisie Numérique : ${e.message}`; }
      await pause();
    }
    if (l) { pharmacies.push(...l); sources.add(src); console.log(`${g} : ${l.length} (${src})`); }
    else if (!fiches) { erreurs.push({ gouvernorat: g, erreur: raison }); console.log(`${g} : ${raison}`); }
  }
  await writeFile("annuaire.json", JSON.stringify(memoire));
  if (fiches) { console.log("Mémoire :", Object.values(memoire).reduce((n, m) => n + Object.keys(m).length, 0), "fiches"); return; }
  if (!pharmacies.length) { console.log("Aucune garde publiée : gardes.json n'est pas modifié."); return; }
  await completer("gardes.json", pharmacies, erreurs, (a) => a.date === date && a.source === "pharmaciedegarde.tn");
  nettoyerTel(pharmacies);
  await writeFile("gardes.json.tmp", JSON.stringify({
    date, releve: new Date().toISOString(), type: "garde",
    source: [...sources].join(" + "), erreurs, pharmacies,
  }, null, 2));
  await rename("gardes.json.tmp", "gardes.json");
  console.log(`Total : ${pharmacies.length} pharmacies, ${erreurs.length} gouvernorat(s) sans liste`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

// Récupère les pharmacies de GARDE DE JOUR publiées par Tunisie Numérique.
// Node 18+ : node gardes.mjs            -> les 24 gouvernorats, dans gardes.json
//            node gardes.mjs tunis sfax -> seulement ceux-là
// À lancer chaque jour à 8 h (la liste) et à 10 h (complète téléphones et GPS), heure de Tunis. L'appli lit ensuite gardes.json.
import { readFile, writeFile, rename } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const BASE = "https://www.tunisienumerique.com/pharmacies-de-garde/";
const GOUVERNORATS = [
  "ariana", "beja", "ben-arous", "bizerte", "gabes", "gafsa", "jendouba", "kairouan",
  "kasserine", "kebili", "le-kef", "mahdia", "manouba", "medenine", "monastir", "nabeul",
  "sfax", "sidi-bouzid", "siliana", "sousse", "tataouine", "tozeur", "tunis", "zaghouan",
];

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", rsquo: "’", eacute: "é", egrave: "è", agrave: "à", ecirc: "ê", ccedil: "ç" };
const texte = (html) => html
  .replace(/<[^>]+>/g, " ")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&(\w+);/g, (m, n) => ENT[n] ?? m)
  .replace(/\s+/g, " ").trim();

export const dateTunis = (d = new Date()) => new Date(d.getTime() + 3600e3).toISOString().slice(0, 10);

export function extraire(html, gouvernorat) {
  for (const [, bloc] of html.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/gi)) {
    const titre = texte(bloc.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? "");
    const m = titre.match(/Garde de jour prévue le (\d{2})\/(\d{2})\/(\d{4})\s*\((\d+)\)/i);
    if (!m) continue;
    const pharmacies = [...bloc.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(([, li]) => {
      const [nom, ...reste] = texte(li).split(" · ");
      return { nom, adresse: reste.join(" · ") || null, gouvernorat };
    });
    if (pharmacies.length !== +m[4]) throw new Error(`${pharmacies.length} pharmacies lues, ${m[4]} annoncées`);
    return { date: `${m[3]}-${m[2]}-${m[1]}`, pharmacies };
  }
  throw new Error("liste de garde introuvable (la page a peut-être changé)");
}

async function lire(gouvernorat) {
  const r = await fetch(`${BASE}${gouvernorat}/`, {
    headers: { "User-Agent": "Saydaliati/1.0" },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return extraire(await r.text(), gouvernorat);
}

// Téléphone et GPS : annuaire de pharmaciedegarde.tn, rapproché par nom dans le gouvernorat.
export const cle = (n) => n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, " ").split(" ").filter((m) => m && !["pharmacie", "ep", "epouse"].includes(m)).sort().join(" ");

async function annuaire(gouvernorat) {
  const r = await fetch(`https://www.pharmaciedegarde.tn/${gouvernorat}/`, {
    headers: { "User-Agent": "Saydaliati/1.0" }, signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const fiches = new Map();
  for (const [, li] of (await r.text()).matchAll(/<li class="ph"[^>]*>([\s\S]*?)<\/li>/g)) {
    const nom = texte(li.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? "");
    const gps = li.match(/destination=(-?[\d.]+)(?:%2C|,)(-?[\d.]+)/i);
    const f = { tel: li.match(/href="tel:([^"]+)"/)?.[1] ?? null, lat: gps ? +gps[1] : null, lon: gps ? +gps[2] : null };
    const k = cle(nom);
    // Deux pharmacies du même nom : on ne devine pas laquelle est la bonne.
    if (k) fiches.set(k, fiches.has(k) && JSON.stringify(fiches.get(k)) !== JSON.stringify(f) ? {} : f);
  }
  return fiches;
}

async function main() {
  const choix = process.argv.slice(2);
  // Le site masque l'annuaire de jour la nuit, le week-end et les jours fériés :
  // on garde donc en mémoire toutes les fiches déjà vues dans annuaire.json.
  const memoire = JSON.parse(await readFile("annuaire.json", "utf8").catch(() => "{}"));
  const jour = dateTunis(), pharmacies = [], erreurs = [];
  for (const g of choix.length ? choix : GOUVERNORATS) {
    try {
      const res = await lire(g);
      // Une vieille liste est pire que pas de liste.
      if (res.date !== jour) throw new Error(`liste du ${res.date}, pas du ${jour}`);
      const fiches = await annuaire(g).catch((e) => (console.error(`${g} : sans téléphones (${e.message})`), new Map()));
      const connues = (memoire[g] = { ...memoire[g], ...Object.fromEntries([...fiches].filter(([, f]) => f.lat != null)) });
      for (const p of res.pharmacies) pharmacies.push({ ...p, tel: null, lat: null, lon: null, ...connues[cle(p.nom)] });
      console.log(`${g} : ${res.pharmacies.length}`);
    } catch (e) {
      erreurs.push({ gouvernorat: g, erreur: e.message });
      console.error(`${g} : ERREUR ${e.message}`);
    }
    await new Promise((ok) => setTimeout(ok, 2000)); // on ménage leur serveur
  }
  await writeFile("annuaire.json", JSON.stringify(memoire));
  const sortie = {
    date: jour, releve: new Date().toISOString(), type: "garde de jour", 
    source: "Tunisie Numérique, pharmaciedegarde.tn / Apothicare (CNOPT)", erreurs, pharmacies,
  };
  await writeFile("gardes.json.tmp", JSON.stringify(sortie, null, 2));
  await rename("gardes.json.tmp", "gardes.json");
  console.log(`Total : ${pharmacies.length} pharmacies, ${erreurs.length} erreur(s)`);
  if (erreurs.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

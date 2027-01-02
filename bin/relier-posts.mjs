// Relie les articles aux posts Mastodon et Bluesky qui les partagent.
// Lit les derniers posts publics de Greg et note dans data/echanges.json
// ceux qui contiennent le lien d'un article. N'écrit dans aucun autre fichier.
//
//   node bin/relier-posts.mjs            met à jour data/echanges.json
//   node bin/relier-posts.mjs --essai    affiche le résultat sans rien écrire
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FICHIER = 'data/echanges.json';
const SITE = /^(www\.)?gregorymignard\.com$/;
const INSTANCE = 'https://mastodon.social';
const COMPTE_MASTODON = 'gregmignard';
const COMPTE_BLUESKY = 'gregorymignard.com';

async function json(url) {
  // Une adresse différente à chaque passage, pour ne pas recevoir une ancienne liste gardée en cache.
  const frais = `${url}&_=${Date.now()}`;
  const r = await fetch(frais, { signal: AbortSignal.timeout(20000), headers: { 'Cache-Control': 'no-cache' } });
  if (!r.ok) throw new Error(`${r.status} sur ${new URL(url).host}`);
  return r.json();
}

// Adresse de chaque article publié, avec son en-tête.
export function articles(dossier = 'content/posts') {
  const liste = new Map();
  for (const nom of readdirSync(dossier)) {
    const f = `${dossier}/${nom}/index.md`;
    if (!existsSync(f)) continue;
    const entete = readFileSync(f, 'utf8').split(/^[ \t]*---\s*$/m)[1] || '';
    if (/^draft:\s*true/m.test(entete)) continue;
    const slug = (entete.match(/^slug:\s*["']?([^"'\s#]+)/m) || [])[1] || nom;
    liste.set(slug.toLowerCase(), entete);
  }
  return liste;
}

// L'article visé par un post. Un post qui en cite plusieurs est ignoré :
// impossible de savoir duquel parlent les réponses.
export function articleVise(liens, connus) {
  const vus = new Set();
  for (const l of liens) {
    let u;
    try { u = new URL(l); } catch { continue; }
    if (!SITE.test(u.hostname)) continue;
    const morceaux = u.pathname.split('/').filter(Boolean);
    const slug = (morceaux[0] || '').toLowerCase();
    if (morceaux.length === 1 && connus.has(slug)) vus.add(slug);
  }
  return vus.size === 1 ? [...vus][0] : null;
}

export function liensMastodon(s) {
  const liens = [...(s.content || '').matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  if (s.card?.url) liens.push(s.card.url);
  return liens;
}

export function liensBluesky(post) {
  const r = post.record || {};
  const liens = (r.facets || []).flatMap((f) => f.features || []).map((f) => f.uri).filter(Boolean);
  const carte = r.embed?.external?.uri || r.embed?.media?.external?.uri;
  if (carte) liens.push(carte);
  return liens;
}

async function mastodon() {
  const compte = await json(`${INSTANCE}/api/v1/accounts/lookup?acct=${COMPTE_MASTODON}`);
  const posts = await json(`${INSTANCE}/api/v1/accounts/${compte.id}/statuses?limit=40&exclude_replies=true&exclude_reblogs=true`);
  return posts
    .filter((s) => !s.in_reply_to_id && !s.reblog && ['public', 'unlisted'].includes(s.visibility))
    .map((s) => ({ lien: s.url, liens: liensMastodon(s) }));
}

async function bluesky() {
  const r = await json(`https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${COMPTE_BLUESKY}&limit=100&filter=posts_no_replies`);
  return r.feed
    .filter((e) => !e.reason && !e.post.record?.reply)
    .map((e) => ({ lien: `https://bsky.app/profile/${COMPTE_BLUESKY}/post/${e.post.uri.split('/').pop()}`, liens: liensBluesky(e.post) }));
}

// Ajoute les nouveaux posts, du plus récent au plus ancien. Ne retire jamais rien.
export function completer(donnees, reseau, posts, connus) {
  const ajouts = [];
  for (const p of [...posts].reverse()) {
    const slug = articleVise(p.liens, connus);
    if (!slug || connus.get(slug).includes(p.lien)) continue;
    const deja = donnees[slug]?.[reseau] || [];
    if (deja.includes(p.lien)) continue;
    donnees[slug] = { ...donnees[slug], [reseau]: [p.lien, ...deja] };
    ajouts.push(`${slug} : ${p.lien}`);
  }
  return ajouts;
}

async function lancer() {
  const essai = process.argv.includes('--essai');
  const donnees = existsSync(FICHIER) ? JSON.parse(readFileSync(FICHIER, 'utf8')) : {};
  const connus = articles();
  const ajouts = [];
  let pannes = 0;
  for (const [reseau, lire] of [['mastodon', mastodon], ['bluesky', bluesky]]) {
    try {
      const posts = await lire();
      const nouveaux = completer(donnees, reseau, posts, connus);
      console.log(`${reseau} : ${posts.length} posts lus, le dernier est ${posts[0]?.lien}, ${nouveaux.length} à ajouter`);
      ajouts.push(...nouveaux);
    } catch (e) {
      pannes += 1;
      console.log(`::warning::${reseau} indisponible (${e.message}), nouvel essai au prochain passage`);
    }
  }
  ajouts.forEach((a) => console.log(`  + ${a}`));
  if (pannes === 2) process.exitCode = 1;
  if (!ajouts.length || essai) return;
  const trie = Object.fromEntries(Object.entries(donnees).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(FICHIER, JSON.stringify(trie, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await lancer();

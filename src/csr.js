// What a company says about its social spending on its own website. The law makes larger companies publish it (Companies CSR Rules 2014, rule 9), so a proposal can answer their own words.
// Everything here is text from outside: it is stored and shown word for word, never followed or run. A site that does not want robots is not read.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { readFileSync } from 'node:fs';
import { all, get, run, setting, saveSetting, istDay } from './db.js';
import { numbers } from './text.js';
import { lines } from './website.js';
import { readCsrPage } from './ai.js';

const NAME = 'site-reader', DAY = 864e5, A_NIGHT = 5, AGAIN = 90; // companies in one night, and days until a page is read again
const inside = new BlockList(); // never an address inside our own network
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) inside.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16]]) inside.addSubnet(net, bits, 'ipv6');
// "https://www.example.co.in/x" -> "example.co.in"
const base = (host) => { const p = host.toLowerCase().split('.'), two = p.length > 2 && p.at(-1).length === 2 && /^(?:co|com|org|net|gov|nic|ac|edu|res)$/.test(p.at(-2)); return p.slice(two ? -3 : -2).join('.'); };
export function publicUrl(text) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  return u.port || u.username || isIP(u.hostname.replace(/[[\]]/g, '')) || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname) || /\.(?:local|internal|lan|home|arpa|localhost|test|example|invalid|demo)$/i.test(u.hostname) ? null : u;
}
export const companySite = { // tests replace this
  // shortcut: the name is looked up once here and once more by fetch; a server that changes its address in between would pass. https with a valid certificate is asked for, so an inside address would still refuse.
  async get(url) {
    const found = await lookup(new URL(url).hostname, { all: true });
    if (found.some((a) => inside.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) throw new Error('is not a public address');
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), headers: { 'user-agent': `Mozilla/5.0 (compatible; ${NAME}/1.0)` } });
    if (r.status >= 300 && r.status < 400) return { status: r.status, to: r.headers.get('location') };
    if (!r.ok || !/text\/|xhtml/.test(r.headers.get('content-type') ?? '')) { await r.body?.cancel(); return { status: r.ok ? 415 : r.status }; }
    const parts = []; let size = 0;
    for await (const part of r.body) { size += part.length; if (size > 3e6) throw new Error('is too long'); parts.push(part); }
    return { status: r.status, text: Buffer.concat(parts).toString('utf8') };
  },
};
class Refused extends Error {}

// ---------- robots.txt ----------
// The longest rule that fits decides, and "allow" wins a draw (RFC 9309).
export function mayRead(robots, path) {
  const groups = []; let g = null, open = false;
  for (const raw of robots.split(/\r?\n/)) {
    const [, k, v] = raw.replace(/#.*/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i) ?? [], key = k?.toLowerCase();
    if (key === 'user-agent') { if (!open) groups.push(g = { who: [], rules: [] }); g.who.push(v.toLowerCase()); open = true; } else if (key === 'allow' || key === 'disallow') { open = false; if (g && v) g.rules.push([key === 'allow', v]); }
  }
  const own = groups.filter((x) => x.who.includes(NAME)), rules = (own.length ? own : groups.filter((x) => x.who.includes('*'))).flatMap((x) => x.rules);
  const fits = (rule) => { // by hand, not as a regular expression: the text comes from outside
    const end = rule.endsWith('$'), parts = (end ? rule.slice(0, -1) : rule).split('*');
    if (!path.startsWith(parts[0])) return false;
    let at = parts[0].length;
    for (const [i, part] of parts.slice(1).entries()) { const last = end && i === parts.length - 2, n = last ? path.length - part.length : path.indexOf(part, at); if (n < at || (last && !path.endsWith(part))) return false; at = n + part.length; }
    return !end || at === path.length;
  };
  const best = rules.filter(([, rule]) => fits(rule)).sort((a, b) => b[1].length - a[1].length || b[0] - a[0])[0];
  return !best || best[0];
}
// Reads pages of one company. Redirects are followed by hand, so each new address is checked like the first, and robots.txt is asked once for each host.
function reader(home) {
  const rules = new Map(), own = base(home.hostname), theirs = (host) => base(host) === own || OWN_FOUNDATION.test(base(host));
  async function follow(url, checked) {
    for (let i = 0; i < 5; i++) {
      if (url && /captcha|challenge|perfdrive|validate/i.test(url.hostname)) throw new Refused('checks that visitors are people'); // so it does not want programs
      if (!url || !theirs(url.hostname)) throw new Error('leads to another website');
      if (checked) {
        if (!rules.has(url.hostname)) { const r = await follow(new URL('/robots.txt', url), false).catch(() => ({ status: 599 })); if (r.status >= 500) throw new Error('does not answer at the moment'); rules.set(url.hostname, r.status === 200 ? r.text : [401, 403, 429].includes(r.status) ? 'User-agent: *\nDisallow: /' : ''); } // who hides the rules is left alone
        if (!mayRead(rules.get(url.hostname), url.pathname + url.search)) throw new Refused('does not want programs to read this page');
      }
      const r = await companySite.get(url.href);
      if (!r.to) return { ...r, url };
      url = publicUrl(new URL(r.to, url).href);
    }
    throw new Error('sends us in a circle');
  }
  return async (url) => { const r = await follow(url, true); if ([401, 403, 429].includes(r.status)) throw new Refused(`answered ${r.status}`); if (r.status !== 200) throw new Error(`answered ${r.status}`); return r; };
}

// ---------- What the page says ----------
const WORDS = [/\b(?:educat|school|student|literac|learning|teach)\w*/i, /\b(?:skill|vocational|livelihood|employab)\w*/i, /\b(?:health|nutrition|malnutrition|medical|hospital|sanitation)\w*/i, /\b(?:women|girls?|gender)\b/i];
const wordsOf = (cause) => WORDS.find((re) => re.test(cause)) ?? null, STATE = { maharashtra: 'nagpur mumbai pune nashik wardha amravati chandrapur mouda thane aurangabad', haryana: 'gurgaon gurugram faridabad panipat', karnataka: 'bangalore bengaluru mysuru mysore hubli', 'madhya pradesh': 'bhopal indore jabalpur gwalior', chhattisgarh: 'raipur bhilai bilaspur korba', 'uttar pradesh': 'noida lucknow varanasi kanpur agra prayagraj ghaziabad', telangana: 'hyderabad warangal', 'tamil nadu': 'chennai coimbatore madurai', gujarat: 'ahmedabad surat vadodara rajkot', rajasthan: 'jaipur jodhpur udaipur kota', 'west bengal': 'kolkata howrah durgapur', odisha: 'bhubaneswar cuttack rourkela', jharkhand: 'ranchi jamshedpur dhanbad', bihar: 'patna gaya', punjab: 'ludhiana amritsar', kerala: 'kochi thiruvananthapuram', assam: 'guwahati', goa: 'panaji', delhi: 'delhi' };
const capital = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase()), has = (text, word) => new RegExp(`\\b${word.replace(/[^\p{L}\s]/gu, '.')}\\b`, 'iu').test(text);
// Our cities and their states: { "Nagpur": ["Nagpur"], "Maharashtra": ["Nagpur", "Pune"] }
function ourPlaces() {
  const cities = all("SELECT DISTINCT city FROM centre WHERE city IS NOT NULL AND length(city) > 2").map((c) => c.city), out = new Map(cities.map((c) => [c, [c]]));
  for (const c of cities) for (const [state, list] of Object.entries(STATE)) if (list.split(' ').includes(c.toLowerCase())) { const name = capital(state); if (name !== c) out.set(name, [...(out.get(name) ?? []), c]); }
  return out;
}
export function matches(text) {
  return { causes: setting('causes').filter((c) => wordsOf(c)?.test(text)), places: [...ourPlaces().keys()].filter((p) => has(text, p)) };
}
export const centresIn = (places) => { const map = ourPlaces(), cities = [...new Set(places.flatMap((p) => map.get(p) ?? []))]; return cities.length ? all('SELECT id, name, city, children FROM centre WHERE city IN (SELECT value FROM json_each(?)) ORDER BY children DESC', JSON.stringify(cities)) : []; };
const ABOUT = /\bcsr\b|social(?:ly)?[\s-]responsib|corporate[\s-]citizen/i, NEAR = /\bfoundation\b|\bcommunit|\bsustainab|\besg\b/i;
const OWN_FOUNDATION = /foundation|csr/, OTHER = /\/(?:blogs?|news|media|press|careers?|client\S*|case-stud\S*|products?|insights?)\//i; // many companies give through a foundation with its own website
const linksIn = (html, url) => [...html.matchAll(/<a\b[^>]*?\shref\s*=\s*["']([^"'#]+)[^>]*>([\s\S]{0,300}?)<\/a>/gi)].flatMap(([, href, inner]) => {
  try { const u = publicUrl(new URL(href.replace(/&amp;/g, '&'), url).href), text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), say = `${text} ${u.pathname.replace(/[-_/]/g, ' ')}`; return u && !OTHER.test(u.pathname) && (base(u.hostname) === base(url.hostname) || OWN_FOUNDATION.test(base(u.hostname))) ? [{ url: u, text, pdf: /\.pdf$/i.test(u.pathname), points: ABOUT.test(say) ? 2 : NEAR.test(say) ? 1 : 0 }] : []; } catch { return []; }
}).filter((l, i, list) => l.points && list.findIndex((o) => o.url.href === l.url.href) === i).sort((a, b) => b.points - a.points || a.url.pathname.length - b.url.pathname.length);
// Sentences about giving count; those about the company's own staff, customers and products do not.
const GIVES = /\b(?:csr|foundation|communit\w*|underprivileged|marginali[sz]ed|villages?|rural|children|beneficiar\w*|lives|societ\w*|impact\w*|ngos?|donat\w*|initiatives?|programmes?|programs?)\b/i, OWN_STAFF = /\b(?:employees?|careers?|jobs?|talent|your|clients?|customers?|shareholders?|investors?|workforce|colleagues|hiring|cookies?)\b/i;
const CONTACT = /\b(?:csr|foundation|sustainability|communit(?:y|ies)|info|contact|enquiry|corpcomm|communications?)[\w.-]{0,20}@(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi; // an office, never one person's address

// Reads one company: its home page, then at most two pages about CSR.
export async function readCompany(site) {
  const home = publicUrl(site), out = { site: home?.hostname ?? String(site), read: istDay(), causes: [], places: [], quote: null, page: null, mail: null, papers: [], problem: null, refused: false };
  try {
    if (!home) throw new Error('is not a public web address');
    const read = reader(home), first = await read(home), links = linksIn(first.text, first.url), pages = [], docs = links.filter((l) => l.pdf && l.points > 1);
    let refused = false;
    for (const l of links.filter((x) => !x.pdf).slice(0, 2)) try { const p = await read(l.url); pages.push(p); docs.push(...linksIn(p.text, p.url).filter((d) => d.pdf && d.points > 1)); } catch (e) { if (e instanceof Refused) refused = true; out.problem = e.message; }
    if (!pages.length && (OWN_FOUNDATION.test(base(first.url.hostname)) || lines(first.text).some((t) => ABOUT.test(t)))) pages.push(first);
    if (!pages.length) throw new (refused ? Refused : Error)(out.problem ?? 'has no page about CSR that I can find');
    out.problem = null;
    const say = pages.flatMap((p) => lines(p.text).filter((t) => t.length > 39 && t.length < 400 && GIVES.test(t) && !OWN_STAFF.test(t) && (p !== first || OWN_FOUNDATION.test(base(first.url.hostname)) || ABOUT.test(t))).map((text) => ({ text, page: p.url.href }))).filter((s, i, list) => list.findIndex((o) => o.text === s.text) === i), text = say.map((s) => s.text).join('\n');
    Object.assign(out, matches(text));
    const good = say.filter((s) => out.causes.some((c) => wordsOf(c).test(s.text))).map((s) => ({ ...s, points: (ABOUT.test(s.text) ? 2 : 0) + (out.places.some((p) => has(s.text, p)) ? 2 : 0) + out.causes.filter((c) => wordsOf(c).test(s.text)).length - (/[.!]$/.test(s.text) ? 0 : 2) - (numbers(s.text).length > 3 ? 1 : 0) })).sort((a, b) => b.points - a.points).slice(0, 30);
    const seen = good.length ? await readCsrPage(good.map((s) => s.text), { causes: setting('causes').filter(wordsOf), places: [...ourPlaces().keys()] }) : null;
    // AI may only make the list shorter: what it names must also stand on the page.
    if (seen) { out.causes = out.causes.filter((c) => seen.causes.includes(c)); out.places = out.places.filter((p) => seen.places.includes(p)); }
    const best = good.find((s) => s.text === seen?.best) ?? good.find((s) => /[.!]$/.test(s.text));
    if (best && out.causes.length) Object.assign(out, { quote: best.text.length > 300 ? `${best.text.slice(0, 300).replace(/\s+\S*$/, '')} …` : best.text, page: best.page });
    if (out.quote) out.causes.sort((a, b) => wordsOf(b).test(out.quote) - wordsOf(a).test(out.quote)); // the proposal is about the first one, so it answers the sentence it quotes
    out.page ??= pages[0].url.href;
    const mails = [...new Set([...pages, first].flatMap((p) => p.text.match(CONTACT) ?? []).map((m) => m.toLowerCase()))].filter((m) => [first, ...pages].some((p) => base(m.split('@')[1]) === base(p.url.hostname)));
    out.mail = mails.find((m) => /csr|foundation/.test(m.split('@')[0])) ?? mails[0] ?? null;
    out.papers = [...new Set(docs.map((d) => d.url.href))].slice(0, 5);
  } catch (e) { Object.assign(out, { problem: e.name === 'TimeoutError' ? 'gave no answer in 20 seconds' : e.cause?.code ? `did not answer (${e.cause.code})` : e.message, refused: e instanceof Refused }); }
  return out;
}

const data = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8')), SITES = data('partners').sites, WATCHED = Object.entries(data('companies').companies);
// A lead found from work addresses is named after its web address; for past partners the address was looked up once; for others staff can add it.
export const siteOf = (l) => (l.csr && JSON.parse(l.csr).site) || SITES[l.name] || (publicUrl(l.name) && !/\s/.test(l.name) ? l.name : null);
const listed = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);
export const reasonOf = (c) => (c.causes.length ? `Their CSR page names ${listed([...c.causes, ...c.places])}.` : null);
// A few companies each night, those with the best reasons first. A site that refused is never asked again.
export async function readCompanies(keep, found) {
  const due = all("SELECT * FROM lead WHERE status != 'no' AND name NOT LIKE '“%' ORDER BY csr IS NOT NULL, points DESC, id").filter((l) => { const c = l.csr && JSON.parse(l.csr); return siteOf(l) && (!c || (!c.refused && Date.parse(c.read ?? 0) < Date.now() - AGAIN * DAY)); }).slice(0, A_NIGHT);
  for (const l of due) keep(l.id, await readCompany(siteOf(l)));
  // Companies nobody here has met yet: one becomes a lead only when its own page fits our work.
  const seen = setting('companiesSeen') ?? {}, fresh = WATCHED.filter(([, site]) => Date.now() - Date.parse(seen[site] ?? 0) > AGAIN * DAY).slice(0, Math.max(0, A_NIGHT - due.length));
  for (const [name, site] of fresh) { const c = await readCompany(site); seen[site] = c.refused ? '9999-12-31' : istDay(); if (c.causes.length) found(name, c); }
  if (fresh.length) saveSetting('companiesSeen', seen);
  return due.length + fresh.length;
}
export const csrOf = (id) => { const l = get('SELECT csr FROM lead WHERE id = ?', id); return l?.csr ? JSON.parse(l.csr) : null; };
export const keepCsr = (id, c) => run('UPDATE lead SET csr = ? WHERE id = ?', JSON.stringify(c), id);

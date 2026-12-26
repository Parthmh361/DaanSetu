// Reads what the NGO already publishes, so nobody types it again: posts become sentences for the reports, centre pages say how many children there are.
// Everything here is text from outside. It is stored and shown word for word, never followed or run.
import { all, get, run, tx, audit, setting, saveSetting, istDay } from './db.js';
import { numbers, possibleNames, checkSentence, redact, readCause } from './text.js';
import { childNames, keepPublicPhoto } from './activities.js';
import { centreReader } from './ledger.js';
import { pickSentences } from './ai.js';

const ORG = process.env.ORG_NAME || 'UPAY', LOOK_BACK = 200; // days: this quarter's report and the one before it

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' };
const decode = (s) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, x, name) => (name ? NAMED[name.toLowerCase()] ?? m : String.fromCodePoint(Math.min(Number(d ?? parseInt(x, 16)), 0x10ffff))));
const bare = (html) => String(html).replace(/<(style|script|noscript|figcaption)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ');
const tidy = (s) => decode(s).replace(/[\s\u00a0\u2009\u200b]+/g, ' ').trim();
export const lines = (html) => bare(html).split(/<\/?(?:p|li|ul|ol|h[1-6]|div|br|td|tr|table|blockquote|figure|section|hr)\b[^>]*>/i).map((s) => tidy(s.replace(/<[^>]+>/g, ''))).filter(Boolean);

// ---------- Posts ----------
const DID = /\b(?:start|open|launch|complet|distribut|organi[sz]|conduct|celebrat|receiv|train|enrol|join|inaugurat|built|taught|provid|host|held|reach|establish|support|onboard|represent|clear|pass|secur|appear|appl)(?:t?ed|led|t|ing)?\b/i;
const AMOUNT = /\d|\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakh)\b/i;
// Never taken: one person's life or health, even without a name, and sentences that only make sense after the one before.
const PRIVATE = /\b(?:he|she|his|hers?|him)\b|\b(?:tubercul|cancer|illness|disease|disab|suffer|amputat|surger|hospital|alcohol|abus|addict|orphan|died|death|divorc|slum-dwell|HIV)/i, HANGS = /^(?:this|these|that|those|it|they|their|but|and|yet|so|then|today|once again|such)\b|\bthem\b/i;
const sentencesIn = new Intl.Segmenter('en', { granularity: 'sentence' });
// The sentences that state a fact and could stand in a report on their own, best first: a number counts most, then something done, then who did it.
export function factSentences(html) {
  const out = [], places = all('SELECT name FROM centre').map((c) => c.name.toLowerCase());
  for (const line of lines(html)) for (const { segment } of sentencesIn.segment(line)) {
    const text = segment.trim(), low = text.toLowerCase();
    if (text.length < 40 || text.length > 300 || !/[.!]["”’]?$/.test(text) || PRIVATE.test(text) || HANGS.test(text)) continue;
    if (redact(text) !== text || checkSentence(text, new Set(numbers(text).map((n) => n.value)), [], false, true).length) continue; // phone numbers, money, "your donation"
    const score = (AMOUNT.test(text) ? 2 : 0) + (DID.test(text) ? 1 : 0) + (low.includes(ORG.toLowerCase()) || /\b(?:our|we|centres?|centers?|volunteers|interns)\b/.test(low) || places.some((p) => low.includes(p)) ? 1 : 0);
    if (score > 2 && !out.some((o) => o.text === text)) out.push({ text, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 12).map((o) => o.text);
}
// Every word of the post that may be a name, also where it starts a sentence. A word that is written small elsewhere in the post is no name.
// It rather finds one too many: that costs one sentence, but a missed name could be a child's.
function namesIn(html) {
  const all = lines(String(html).replace(/<(h[1-6])\b[\s\S]*?<\/\1>/gi, ' ')).flatMap((l) => [...sentencesIn.segment(l)].map((s) => `x ${s.segment}`)).join('\n'), small = new Set(all.match(/(?<!\p{L})\p{Ll}+/gu));
  return possibleNames(all, `${knownNames()} ${STARTERS}`).filter((n) => !small.has(n.toLowerCase()));
}
const STARTERS = 'our we at in on over under between with without from for one two three four five six seven eight nine ten when while since after before during through every each all many some most more several there here what how where who why as if by to both together among along across around within until though although even now today every however since last next this that these those their they it its his her he she education volunteers interns students parents families';
export const knownNames = () => `${ORG} ${all('SELECT name, city FROM centre').map((c) => `${c.name} ${c.city ?? ''}`).join(' ')} ${setting('causes').join(' ')} Programme Internship Social Foundation Trust University College Institute Library Government Maharashtra Nagpur Pune Mumbai Delhi Bengaluru Bangalore Kolkata Gurugram Gurgaon Noida Mouda Mauda Meghalaya Footpathshala Reach Teach Samarth Impact Report Class Annual Certificate`;

// ---------- Centre pages ----------
const COUNT = /^(?:total\s+)?(children|students?|women|beneficiaries)(?:\s+(?:serving|enrolled))?\s*:?$/i, NOT_A_NAME = /^(?:contact|phone|mobile|email|address)\b|^[\d\s()+/-]+$|^reach\s*(?:&|and)\s*teach\s*cent/i, NO_NAME = /^(?:footpath\s?shaa?la|samarth|sdc|library)$/i;
// "Kumbhari Center | Total Children Serving | 79" -> { name: 'Kumbhari', children: 79 }
export function readCentres({ title, link, content }) {
  const parts = bare(content).split(/<[^>]+>/).map(tidy).filter(Boolean), city = tidy(title.replace(/<[^>]+>/g, '')).replace(/\s*\b(?:cent(?:re|er)|zone)\b\s*/gi, ' ').trim(), out = [];
  parts.forEach((p, i) => {
    const what = p.match(COUNT)?.[1].toLowerCase(), n = Number(parts[i + 1]?.replace(/,/g, '')), at = what && Number.isInteger(n) ? parts.slice(0, i).findLastIndex((x) => !NOT_A_NAME.test(x)) : -1;
    if (at < 0 || i - at > 4) return;
    const name = parts[at].replace(/\s+cent(?:re|er)$/i, '').slice(0, 60);
    out.push({ name: NO_NAME.test(name) ? `${name} ${city}` : name, city, children: /child|student/.test(what) ? n : null, url: link });
  });
  return out;
}

// ---------- Reading ----------
// A WordPress site offers its pages and posts as data. Sites on wordpress.com do it at another address.
export function feed(site, kind) {
  let u;
  try { u = new URL(site); } catch { return null; }
  if (u.protocol !== 'https:' || u.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname) || /\.(?:local|internal|lan|home|arpa)$/i.test(u.hostname)) return null; // never an address inside our own network
  const base = u.hostname.endsWith('.wordpress.com') ? `https://public-api.wordpress.com/wp/v2/sites/${u.hostname}` : `${u.origin}/wp-json/wp/v2`;
  return `${base}/${kind}?per_page=100&_fields=id,date,link,title,content${kind === 'posts' ? `&after=${istDay(Date.now() - LOOK_BACK * 864e5)}T00:00:00` : ''}`;
}
const fetched = (url) => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; site-reader/1.0)' } }).then((r) => { if (!r.ok) throw new Error(`answered ${r.status}`); return r; });
export const web = { // tests replace this
  async page(url) { const text = await (await fetched(url)).text(); if (text.length > 3e6) throw new Error('is too long'); return text; },
  async image(url) { const data = Buffer.from(await (await fetched(url)).arrayBuffer()); if (data.length > 10e6) throw new Error('is too big'); return data; },
  async read(url) {
    const items = await (await fetched(url)).json();
    if (!Array.isArray(items)) throw new Error('did not answer with a list');
    return items.filter((x) => /^https:\/\//.test(x.link) && x.content?.rendered).map((x) => ({ link: x.link, date: String(x.date).slice(0, 10), title: x.title?.rendered ?? '', content: x.content.rendered }));
  },
};

// Without AI: up to three sentences, each with numbers the others have not told yet, so one post does not say the same thing twice.
function pickByNumbers(facts) {
  const told = new Set(), mine = [], fresh = (s) => new Set(numbers(s).map((n) => n.value).filter((n) => !told.has(n) && !(n > 1989 && n < 2060))).size; // a year is no news
  while (mine.length < 3) {
    const next = facts.filter((s) => !mine.includes(s)).sort((a, b) => fresh(b) - fresh(a))[0];
    if (!next || (mine.length && !fresh(next))) break;
    mine.push(next);
    for (const n of numbers(next)) told.add(n.value);
  }
  return mine;
}
// Nobody ticks anything: a sentence that states a fact and holds no possible name becomes a record with its web address. People approve the finished report.
export async function savePost(p) {
  const old = get('SELECT decided_by, sentences FROM web_item WHERE url = ?', p.link), title = tidy(p.title.replace(/<[^>]+>/g, '')) || 'Without a title', facts = factSentences(p.content), found = JSON.stringify(facts);
  if (old ? old.decided_by || old.sentences === found : !facts.length) return 0; // chosen by staff in an older version, unchanged, or nothing a report could use
  const names = [...namesIn(p.content), ...childNames(null, true)], safe = facts.filter((s) => redact(s, names) === s), picks = safe.length ? await pickSentences(title, safe) : [], mine = picks ? safe.filter((_, i) => picks.includes(i)) : pickByNumbers(safe), centre = centreReader();
  return tx(() => {
    run(`INSERT INTO web_item(url, title, published_on, sentences, status) VALUES (?,?,?,?,'used') ON CONFLICT(url) DO UPDATE SET title = excluded.title, sentences = excluded.sentences, status = 'used', read_at = datetime('now')`, p.link, title, p.date, found);
    const known = all('SELECT id, summary FROM activity WHERE source_url = ?', p.link);
    for (const a of known) if (!facts.includes(a.summary)) run("UPDATE activity SET status = 'void' WHERE id = ?", a.id); // the NGO took it off its page, so no report says it either
    const fresh = mine.filter((s) => !known.some((a) => a.summary === s));
    for (const s of fresh) run(`INSERT INTO activity(centre_id, date, type, cause, summary, raw_text, source_url, status, confirmed_at) VALUES (?,?,'news',?,?,?,?,'confirmed',datetime('now'))`, centre(s) ?? null, p.date, readCause(s, setting('causes')).cause, s, s, p.link);
    return fresh.length ? 1 : 0;
  });
}
// The pictures of the posts whose sentences we use. A web address inside a post is text from outside, so only the site itself and WordPress's own picture servers are asked.
const PICTURES = 8, EACH = 2; // new ones in one night, and per post
const pictureIn = (html, link) => [...String(html).matchAll(/<img\b[^>]*?\ssrc="([^"]+)"/gi)].map((m) => { try { return new URL(decode(m[1]), link); } catch { return null; } })
  .filter((u) => u?.protocol === 'https:' && !u.port && /\.(?:jpe?g|png)$/i.test(u.pathname) && (u.hostname === new URL(link).hostname || /\.(?:wp\.com|files\.wordpress\.com)$/.test(u.hostname))).map((u) => u.href);
export async function savePictures(posts) {
  let kept = 0;
  for (const p of posts) {
    const a = get("SELECT id FROM activity WHERE source_url = ? AND status = 'confirmed' ORDER BY id LIMIT 1", p.link);
    if (a) for (const url of [...new Set(p.pictures ?? pictureIn(p.content, p.link))].slice(0, EACH)) {
      if (kept >= PICTURES) return kept;
      const from = p.pictures ? p.link : url;
      if (get('SELECT 1 FROM media WHERE source_url = ?', from)) continue;
      try { await keepPublicPhoto(a.id, await web.image(url), from); kept++; } catch (e) { console.warn('Picture not kept:', e.message); }
    }
  }
  return kept;
}
const same = (s) => s.toLowerCase().replace(/[^\p{L}\d]/gu, '');
function saveCentres(found, add) {
  const mine = all('SELECT id, name, children FROM centre'), out = { centres: found.length, added: 0, changed: 0 };
  for (const c of found) {
    const own = mine.find((m) => same(m.name) === same(c.name));
    if (!own && !add) continue;
    if (own) { out.changed += own.children !== c.children ? 1 : 0; run('UPDATE centre SET children = ?, city = coalesce(city, ?), source_url = ?, read_on = ? WHERE id = ?', c.children, c.city, c.url, istDay(), own.id); }
    else { out.added++; run('INSERT INTO centre(name, city, children, source_url, read_on) VALUES (?,?,?,?,?) ON CONFLICT(name) DO NOTHING', c.name, c.city, c.children, c.url, istDay()); }
  }
  return out;
}
// Reads every site once. One site that does not answer changes nothing and does not stop the others.
export async function readWebsite({ add = false } = {}, by = 'system') {
  const out = { at: new Date().toISOString(), posts: 0, centres: 0, added: 0, changed: 0, problems: [] }, posts = [];
  for (const site of setting('websites')) for (const kind of ['pages', 'posts']) {
    try {
      const url = feed(site, kind);
      if (!url) throw new Error('is not a public https address');
      const items = await web.read(url);
      if (kind === 'posts') posts.push(...items);
      if (kind === 'posts') for (const p of items) out.posts += await savePost(p);
      else for (const [k, n] of Object.entries(tx(() => saveCentres(items.flatMap(readCentres), add)))) out[k] += n;
    } catch (e) { out.problems.push(`${site} (${kind}): ${e.name === 'TimeoutError' ? 'no answer in 30 seconds' : e.message}`); }
  }
  out.photos = await savePictures(posts);
  saveSetting('websiteRead', out);
  if (out.posts || out.added || out.changed) audit(by, 'website.read', null, out);
  return out;
}

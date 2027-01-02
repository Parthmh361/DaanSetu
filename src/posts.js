// Finding new donors: UPAY's real news becomes a post with its own photo, on a day that fits; what reached people decides what comes next.
import { readFileSync } from 'node:fs';
import { all, get, run, audit, istDay, setting, DEMO } from './db.js';
import { clean, UserError } from './payments.js';
import { checkSentence, numbers, possibleNames } from './text.js';
import { knownNames } from './website.js';
import { childNames } from './activities.js';
import { writeCaption } from './ai.js';
import { dayName } from './notice.js';
import { opt, putOff } from './cards.js';
import { queue, whyNot } from './outbox.js';
import { signLink } from './secure.js';
import { instagramOn, publish } from './instagram.js';

const ORG = process.env.ORG_NAME || 'UPAY', DAY = 864e5, A_WEEK = 3, plural = (n, word) => `${n.toLocaleString('en-IN')} ${word}${n === 1 ? '' : 's'}`;
const on = () => instagramOn() || !!DEMO;

// ---------- The right day ----------
// Giving days that begin within so many days, the nearest first.
export function occasions(from, to) {
  const today = istDay(), end = (n) => istDay(Date.now() + n * DAY), year = Number(today.slice(0, 4));
  return JSON.parse(readFileSync(new URL('../data/occasions.json', import.meta.url), 'utf8')).days.flatMap((o) => (Array.isArray(o.on) ? o.on : [`${year}-${o.on}`, `${year + 1}-${o.on}`]).map((day) => ({ ...o, day })))
    .filter((o) => o.day >= end(from) && o.day <= end(to)).sort((a, b) => a.day.localeCompare(b.day));
}

// ---------- What reached people ----------
const hourOf = (at) => { const h = new Date(Date.parse(`${at.replace(' ', 'T')}Z`) + 330 * 60e3).getUTCHours(); return h < 6 ? 'at night' : h < 12 ? 'in the morning' : h < 17 ? 'in the afternoon' : 'in the evening'; };
const KIND = { IMAGE: 'a photo', VIDEO: 'a video', CAROUSEL_ALBUM: 'several photos' }, ENOUGH = 8, SURE = 3;
// Reach differs a hundredfold between posts, so the logarithm is compared. A group is named only if chance hardly explains the difference; with a few posts nothing is said.
export function whatWorks() {
  const posts = all("SELECT theme, kind, posted_at, reach FROM post WHERE status = 'posted' AND reach > 0 AND posted_at > datetime('now', '-365 days')").map((p) => ({ ...p, y: Math.log(p.reach), hour: hourOf(p.posted_at) })), found = [];
  const of = (l) => { const m = l.reduce((n, p) => n + p.y, 0) / l.length; return { m, v: l.reduce((n, p) => n + (p.y - m) ** 2, 0) / (l.length - 1) }; };
  for (const [by, name] of [['theme', (v) => `Posts about ${v}`], ['kind', (v) => `Posts with ${KIND[v] ?? v}`], ['hour', (v) => `Posts ${v}`]]) for (const [value, group] of Map.groupBy(posts, (p) => p[by])) {
    const others = posts.filter((p) => p[by] !== value);
    if (!value || group.length < ENOUGH || others.length < ENOUGH) continue;
    const a = of(group), b = of(others);
    if (a.m - b.m > SURE * Math.sqrt(a.v / group.length + b.v / others.length)) found.push({ by, value, n: group.length, times: Math.exp(a.m - b.m), text: `${name(value)} reach about ${Math.round(Math.exp(a.m - b.m) * 10) / 10} times as many people as the others (${plural(group.length, 'post')}).` });
  }
  return found.sort((a, b) => b.times - a.times);
}

// ---------- Writing a post ----------
const words = (list) => [...new Set(list.map((c) => c && `#${c.replace(/[^\p{L}\p{N}]/gu, '')}`).filter(Boolean))].join(' ');
const site = () => (process.env.PUBLIC_URL?.startsWith('https://') ? `${new URL(process.env.PUBLIC_URL).hostname}/donate` : null);
// Facts of one event that have a photo we may show. News that is on Instagram already is not posted there again.
function news() {
  const liked = whatWorks().find((w) => w.by === 'theme')?.value;
  return all(`SELECT a.id, a.summary, a.cause, a.date, a.source_url, m.id AS media FROM activity a JOIN media m ON m.id = (SELECT max(m.id) FROM media m JOIN activity b ON b.id = m.activity_id WHERE m.approved = 1 AND m.mime = 'image/jpeg' AND (b.id = a.id OR b.source_url = a.source_url))
      WHERE a.status = 'confirmed' AND a.concern IS NULL AND a.summary IS NOT NULL AND a.type != 'monthly report' AND a.date > ? AND coalesce(a.source_url, '') NOT LIKE '%instagram.com/%'
        AND NOT EXISTS (SELECT 1 FROM post WHERE source_url = coalesce(a.source_url, 'activity:' || a.id) OR media_id = m.id) ORDER BY a.date DESC, a.id LIMIT 60`, istDay(Date.now() - 90 * DAY)).sort((a, b) => (b.cause === liked && !!liked) - (a.cause === liked && !!liked));
}
export async function preparePosts() {
  if (!on() || get("SELECT 1 FROM post WHERE status = 'draft'") || get("SELECT count(*) AS n FROM post WHERE media_id IS NOT NULL AND status IN ('posting','posted') AND posted_at > datetime('now', '-7 days')").n >= A_WEEK) return 0;
  const list = news(), [first] = list;
  if (!first) return 0;
  const key = first.source_url ?? `activity:${first.id}`, facts = (first.source_url ? list.filter((a) => a.source_url === first.source_url) : [first]).slice(0, 3).map((a) => a.summary), occasion = occasions(0, 10)[0];
  const allowed = new Set(facts.flatMap((f) => numbers(f).map((n) => n.value))), written = await writeCaption({ facts, occasion: occasion?.name ?? null });
  const good = (t) => t && !checkSentence(t, allowed, childNames(null, true)).length && !possibleNames(t, `${knownNames()} ${facts.join(' ')} ${occasion?.name ?? ''}`).length;
  const own = good(written), quote = facts.filter((f) => good(f) || !checkSentence(f, allowed, childNames(null, true), false, true).length); // a sentence of our own page may be repeated word for word
  if (!own && !quote.length) { run("INSERT INTO post(caption, source_url, status) VALUES ('', ?, 'no')", key); return 0; }
  const caption = [own ? written : quote.join(' '), !own && occasion && `${occasion.name[0].toUpperCase()}${occasion.name.slice(1)} is on ${dayName(occasion.day)}.`, `If you would like to support this work${site() ? `: ${site()}` : ', the link is on our page.'}`, words([ORG, first.cause, 'India'])].filter(Boolean).join('\n\n');
  const id = Number(run("INSERT INTO post(caption, source_url, media_id, theme, kind, status) VALUES (?,?,?,?,'IMAGE','draft')", caption, key, first.media, first.cause).lastInsertRowid);
  audit(own ? 'AI' : 'Sahayogi', 'post.draft', `post:${id}`, { facts });
  return id;
}

// ---------- Cards ----------
const short = (text) => { const s = text.replace(/\s+/g, ' '); return s.length > 70 ? `${s.slice(0, 70).replace(/\s+\S*$/, '')} …` : s; };
export function postCards() {
  const set = (id, status) => run('UPDATE post SET status = ? WHERE id = ?', status, id);
  return all("SELECT p.*, m.source_url AS public FROM post p JOIN media m ON m.id = p.media_id WHERE p.status = 'draft' OR (p.status = 'posting' AND p.posted_at < datetime('now', '-10 minutes')) ORDER BY p.id LIMIT 3").map((p) => (p.status === 'posting'
    ? { id: `post:${p.id}`, text: 'The connection broke while I was posting on Instagram. Is this post there?', more: p.caption, options: [opt('yes', 'Yes, it is there', () => { set(p.id, 'posted'); return 'Good.'; }), opt('no', 'No, post it', async () => { set(p.id, 'draft'); await publish(p.id); return 'It is on Instagram now.'; })] }
    : { id: `post:${p.id}`, text: 'Shall I put this on Instagram?', sample: p.caption, photo: signLink(`/media/${p.media_id}`), url: p.public ?? undefined, auto: { news: `a post on our Instagram: “${short(p.caption)}”`, words: [p.caption, p.media_id] }, options: [
      opt('send', 'Post it', async (_x, by) => { await publish(p.id); audit(by, 'post.publish', `post:${p.id}`); return `It is on Instagram now.${!instagramOn() && DEMO ? ' (Demo: nothing was really posted.)' : ''}`; }),
      opt('words', 'Change the words', ({ text }, by) => { const t = clean(text, 2000); if (!t) throw new UserError('Please write the post.'); run('UPDATE post SET caption = ? WHERE id = ?', t, p.id); audit(by, 'post.edit', `post:${p.id}`); return 'Saved.'; }, { need: 'text', long: true, hint: 'The post', value: p.caption }),
      opt('no', 'Do not post it', (_x, by) => { set(p.id, 'no'); audit(by, 'post.no', `post:${p.id}`); return 'Not posted.'; })] }));
}

// A donation camp needs a place where people know us and a day on which they like to give. Both come from our own records.
const CROWD = 50;
export function campCards() {
  const [day] = occasions(21, 60);
  if (!day) return [];
  const cities = all("SELECT d.city, count(DISTINCT d.id) AS n FROM donor d WHERE d.city IS NOT NULL AND d.merged_into IS NULL AND EXISTS (SELECT 1 FROM donation g WHERE g.donor_id = d.id AND g.status = 'received') GROUP BY d.city COLLATE NOCASE HAVING n >= ? ORDER BY n DESC LIMIT 3", CROWD), key = `camp:${day.day}`;
  if (!cities.length) return [];
  const firms = all("SELECT name FROM lead WHERE status != 'no' AND name NOT LIKE '“%' AND instr(lower(coalesce(csr, '') || ' ' || why), lower(?)) LIMIT 5", cities[0].city).map((l) => l.name);
  const invited = (city) => all('SELECT id, name FROM donor WHERE city = ? COLLATE NOCASE AND merged_into IS NULL', city).filter((d) => !whyNot(d.id, 'update'));
  return [{ id: key, text: `${day.name[0].toUpperCase()}${day.name.slice(1)} is on ${dayName(day.day)}. ${plural(cities[0].n, 'of our donors').replace(/s$/, '')} live in ${cities[0].city}. Shall we meet people there?`,
    more: [`A stall or a donation camp works best where people already know us${cities[1] ? `. After ${cities[0].city} come ${cities.slice(1).map((c) => `${c.city} (${c.n.toLocaleString('en-IN')})`).join(' and ')}` : ''}.`, firms.length && `Companies to ask for a place: ${firms.join(', ')}.`].filter(Boolean).join(' '), options: [
      opt('yes', 'Yes, invite them', ({ text }, by) => {
        const where = clean(text, 300), list = invited(cities[0].city);
        if (!where) throw new UserError('Where and when is it?');
        for (const d of list) queue({ donorId: d.id, category: 'update', body: `Namaste${d.name ? ` ${d.name}` : ''},\n\nYou are invited: ${where}\n\nCome and meet the people of ${ORG}, and bring a friend who may like to know us.\n\n_You get this because you agreed to news from us. Send STOP to end it._` });
        putOff(key, 90); audit(by, 'camp.invite', key, { city: cities[0].city, invited: list.length });
        return `${list.length ? `The invitation is on its way to ${plural(list.length, 'donor')} in ${cities[0].city}` : `No donor in ${cities[0].city} has agreed to news yet, so nobody is invited`}.`;
      }, { need: 'text', long: true, hint: 'Where and when? Donors read exactly these words' }),
      opt('no', 'Not this time', () => { putOff(key, 90); return 'All right.'; })] }];
}

// Everything somebody needs to set up a paid advert by hand. The app never spends money.
export function advert() {
  const best = get("SELECT caption, reach, permalink FROM post WHERE status = 'posted' AND reach > 0 ORDER BY reach DESC LIMIT 1"), rows = all("SELECT d.city AS name, count(DISTINCT d.id) AS n, sum(g.paise) AS paise FROM received_donation g JOIN donor d ON d.id = g.donor_id WHERE d.city IS NOT NULL AND g.received_at > ? GROUP BY d.city COLLATE NOCASE ORDER BY n DESC LIMIT 5", istDay(Date.now() - 730 * DAY));
  const cause = get("SELECT cause, count(*) AS n FROM received_donation WHERE cause IN (SELECT value FROM json_each(?)) AND cause NOT LIKE '%needed most%' GROUP BY cause ORDER BY n DESC LIMIT 1", JSON.stringify(setting('causes')))?.cause;
  return { rows, cause, best, day: occasions(0, 60)[0] ?? null };
}

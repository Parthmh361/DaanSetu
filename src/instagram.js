// The NGO's own Instagram, through Meta's official API and the account's own login. Instagram forbids scraping, so no other account is read.
// Posts are read like the website: a sentence that states a fact becomes a record. Our own new posts leave through publish().
import { all, get, run, setting, saveSetting, istDay, DEMO } from './db.js';
import { savePost, savePictures } from './website.js';
import { readCause } from './text.js';
import { signLink } from './secure.js';
import { UserError } from './payments.js';

const env = process.env, HOST = 'https://graph.instagram.com', API = `${HOST}/v27.0`, DAY = 864e5;
const token = () => setting('instagramLogin')?.token ?? env.IG_TOKEN; // the login ends after 60 days unless it is renewed, so the renewed one is kept
export const instagramOn = () => !!env.IG_TOKEN;
export const instagram = { // tests put a stand-in here
  pause: 3000,
  async call(path, { post, ...query } = {}) {
    const r = await fetch(`${API}/${path}${post ? '' : `?${new URLSearchParams(query)}`}`, { method: post ? 'POST' : 'GET', signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${token()}`, ...(post && { 'content-type': 'application/json' }) }, body: post && JSON.stringify(post) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Instagram ${r.status}: ${data.error?.message ?? 'no details'}`);
    return data;
  },
  async renew() {
    const r = await fetch(`${HOST}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token() })}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`Instagram login not renewed: ${r.status}`);
    return (await r.json()).access_token;
  },
};
// Another login in .env replaces the kept one.
async function renew() {
  const kept = setting('instagramLogin'), mark = env.IG_TOKEN.slice(-8);
  if (kept && kept.mark !== mark) { run("DELETE FROM setting WHERE key = 'instagramLogin'"); return; }
  if (kept && Date.now() - kept.at < 7 * DAY) return;
  try { saveSetting('instagramLogin', { token: await instagram.renew(), mark, at: Date.now() }); } catch (e) { console.warn(e.message); } // a login younger than a day cannot be renewed yet
}

const x = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// Hashtags, mentions and small pictures say nothing in a report.
const plain = (caption) => caption.replace(/[#@][\p{L}\p{N}_.]+/gu, ' ').replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, ' ').split('\n').map((l) => `<p>${x(l.trim())}</p>`).join('');
export async function readInstagram() {
  if (!instagramOn()) return null;
  const out = { at: Date.now(), posts: 0, facts: 0, photos: 0, problem: null }, pictures = [];
  try {
    await renew();
    const me = await instagram.call('me', { fields: 'user_id,username' }), { data } = await instagram.call(`${me.user_id}/media`, { fields: 'id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count', limit: 50 });
    out.name = me.username;
    for (const p of data) {
      const caption = p.caption ?? '', at = new Date(p.timestamp).toISOString().slice(0, 19).replace('T', ' ');
      run(`INSERT INTO post(ig_id, caption, theme, kind, permalink, status, posted_at, likes, comments) VALUES (?,?,?,?,?,'posted',?,?,?) ON CONFLICT(ig_id) DO UPDATE SET likes = excluded.likes, comments = excluded.comments, permalink = excluded.permalink, kind = excluded.kind, posted_at = excluded.posted_at`,
        p.id, caption, readCause(caption, setting('causes')).cause, p.media_type, p.permalink, at, p.like_count ?? null, p.comments_count ?? null);
      out.posts++;
      if (Date.now() - Date.parse(p.timestamp) < 60 * DAY) {
        const seen = await instagram.call(`${p.id}/insights`, { metric: 'reach,saved' }).catch(() => null), n = (name) => seen?.data?.find((m) => m.name === name)?.values?.[0]?.value ?? null;
        if (seen) run('UPDATE post SET reach = coalesce(?, reach), saved = coalesce(?, saved) WHERE ig_id = ?', n('reach'), n('saved'), p.id);
      }
      // What we wrote ourselves came from our records already; reading it again would count one event twice.
      if (get('SELECT source_url FROM post WHERE ig_id = ?', p.id).source_url || !/^https:\/\/www\.instagram\.com\//.test(p.permalink ?? '')) continue;
      const post = { link: p.permalink, date: istDay(Date.parse(p.timestamp)), title: 'Instagram', content: plain(caption), pictures: p.media_type === 'IMAGE' && /^https:\/\/[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net)\//.test(p.media_url ?? '') ? [p.media_url] : [] };
      if (post.date > istDay(Date.now() - 200 * DAY)) { out.facts += await savePost(post); pictures.push(post); }
    }
    out.photos = await savePictures(pictures);
  } catch (e) { out.problem = e.message; console.warn('Instagram not read:', e.message); }
  saveSetting('instagramRead', out);
  return out;
}

// One post with one photo. 'posting' is written first: if the connection breaks at the last step nobody knows whether it is out, and then a person looks instead of posting twice.
export async function publish(id) {
  const p = get("SELECT p.*, m.approved, m.mime FROM post p JOIN media m ON m.id = p.media_id WHERE p.id = ?", id);
  if (!p?.approved) throw new UserError('The photo may not be shown any more.');
  if (!run("UPDATE post SET status = 'posting', posted_at = datetime('now') WHERE id = ? AND status = 'draft'", id).changes) throw new UserError('This post is out already, or on its way.');
  if (!instagramOn() && DEMO) return run("UPDATE post SET status = 'posted' WHERE id = ?", id);
  let box, me;
  try {
    if (!env.PUBLIC_URL?.startsWith('https://')) throw new Error('Instagram fetches the photo from this app, so PUBLIC_URL must be a public https address');
    me = (await instagram.call('me', { fields: 'user_id' })).user_id;
    box = (await instagram.call(`${me}/media`, { post: { image_url: `${env.PUBLIC_URL}${signLink(`/media/${p.media_id}`)}`, caption: p.caption } })).id;
    for (let i = 0; ; i++) {
      const { status_code: s } = await instagram.call(box, { fields: 'status_code' });
      if (s === 'FINISHED') break;
      if (s === 'ERROR' || s === 'EXPIRED' || i > 8) throw new Error(`Instagram did not take the photo (${s})`);
      await new Promise((r) => setTimeout(r, instagram.pause));
    }
  } catch (e) { run("UPDATE post SET status = 'draft', posted_at = NULL WHERE id = ?", id); throw e; } // nothing is public yet, so it can be tried again
  const { id: igId } = await instagram.call(`${me}/media_publish`, { post: { creation_id: box } });
  run("UPDATE post SET status = 'posted', ig_id = ? WHERE id = ?", igId, id);
  const { permalink } = await instagram.call(igId, { fields: 'permalink' }).catch(() => ({}));
  if (permalink) run('UPDATE post SET permalink = ? WHERE id = ?', permalink, id);
}
export const instagramState = () => (instagramOn() ? { ...(setting('instagramRead') ?? {}), on: true, posts: all("SELECT id FROM post WHERE status = 'posted'").length } : null);

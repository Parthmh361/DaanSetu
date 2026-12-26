// What the centres report. Coordinators see only their own centre; the admin also checks photos and concerns.
import { h, api, can, app, btn, act, card, note, badge, day, plural, field, values, pager } from './ui.js';

const TYPES = ['class', 'test', 'meal', 'health check-up', 'event', 'sports session'];
const CONSENT = { unknown: ['Consent unknown', 'bad'], 'no child shown': ['No child in it', 'ok'], recorded: ['Consent on file', 'ok'] };

const check = (a) => act({
  title: 'Please check before saving', text: h('div', h('p.said', `“${a.raw_text}”`), a.concern && h('p.warnbox', `The office will be told about: ${a.concern}. This update stays out of donor reports until they clear it.`)), ok: 'Yes, save it', cancel: 'Later',
  fields: [{ name: 'date', label: 'Date', type: 'date', value: a.date, max: app.me.today, required: true }, { name: 'child_count', label: 'How many children came?', type: 'number', min: 1, max: 4999, value: a.child_count, required: true },
    { name: 'type', label: 'What did they do?', value: a.type, list: 'types', required: true, maxLength: 60 }, h('datalist', { id: 'types' }, TYPES.map((t) => h('option', { value: t }))),
    { name: 'summary', label: 'One or two sentences for donors (optional, without names of children)', type: 'textarea', rows: 3, value: a.summary, maxLength: 500 }],
  run: (v) => api(`/api/activities/${a.id}`, v),
}, 'Saved. You can add photos below.');

// Drawing the photo again removes hidden data such as the place it was taken, and makes it small enough to send.
async function redraw(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('This file cannot be read as a photo.'); }), k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((done) => { c.toBlob(done, 'image/jpeg', 0.85); });
}
const addPhoto = (a) => act({
  title: 'Add a photo', ok: 'Add', fields: [{ name: 'photo', label: 'Photo', type: 'file', accept: 'image/jpeg,image/png', required: true },
    { name: 'consent', type: 'radio', label: 'Can any child be recognised?', value: 'no child shown', options: [['no child shown', 'No', 'Only backs, hands, work or the room'], ['recorded', 'Yes, and written consent is on file']] }, note('Without consent, please do not upload it.')],
  run: async (v) => api(`/api/activities/${a.id}/photo?consent=${encodeURIComponent(v.consent)}`, await redraw(document.querySelector('dialog [name=photo]').files[0]), 'image/jpeg'),
}, 'Added. The office looks at it before any donor sees it.');

const photo = (p) => h('figure.photo', h('a', { href: p.url, target: '_blank', rel: 'noopener' }, h('img', { src: p.url, alt: 'Photo from the centre', loading: 'lazy' })),
  h('figcaption', badge(...CONSENT[p.consent]), p.approved ? badge('Approved for reports', 'ok') : can('child') && h('div.acts.left', ['no child shown', 'recorded'].includes(p.consent) && btn('Approve', async () => { await api(`/api/media/${p.id}`, { approved: true }); await app.refresh(); }, 'pri'),
    p.consent === 'unknown' && btn('Consent is on file', async () => { await api(`/api/media/${p.id}`, { consent: 'recorded' }); await app.refresh(); }),
    btn('Delete', () => act({ title: 'Delete this photo?', text: 'The picture is removed for good.', ok: 'Delete', run: () => api(`/api/media/${p.id}`, { consent: 'refused' }) }, 'Deleted.')))));

const item = (a) => h('li',
  h('div.bar', h('h3', `${a.date ? day(a.date) : 'Date missing'}, ${a.centre ?? 'all centres'}`), h('span', a.status === 'draft' ? badge('Not saved yet', 'warn') : a.concern ? badge('Kept out of reports', 'bad') : badge('Can be used in reports', 'ok'))),
  h('p', h('b', a.type ?? 'Activity missing'), a.child_count ? `, ${plural(a.child_count, 'child', 'children')}` : '', a.cause && `, ${a.cause}`), a.summary && h('p', a.summary), a.concern && h('p.warnbox', `${a.concern}.`), a.source_url ? h('p', h('a', { href: a.source_url, target: '_blank', rel: 'noopener' }, 'Read it on the website')) : a.raw_text && h('p.mute', `Sent${a.by ? ` by ${a.by}` : ''}: “${a.raw_text}”`),
  a.photos.length > 0 && h('div.photos', a.photos.map(photo)),
  h('div.acts.left', a.status === 'draft' ? btn('Check and save', () => check(a), 'pri') : !a.source_url && btn('Add a photo', () => addPhoto(a)),
    a.concern && a.status !== 'draft' && can('child') && btn('Clear for reports', () => act({ title: 'May donors see this update?', text: a.concern, ok: 'Yes, clear it', fields: [{ name: 'reason', label: 'Why is it fine to show?', required: true, maxLength: 200 }], run: (v) => api(`/api/activities/${a.id}/clear`, v) }, 'Cleared.')),
    (a.status === 'draft' || can('child')) && btn('Remove', () => act({ title: 'Remove this update?', text: 'It will not be used anywhere.', ok: 'Remove', run: () => api(`/api/activities/${a.id}/void`, {}) }, 'Removed.'))));

export default {
  title: 'Field updates',
  load: () => api('/api/activities'),
  view(rows) {
    const own = app.me.role === 'coordinator', list = h('ul.feed', rows.map(item));
    const form = h('form.view', { onsubmit: (e) => e.preventDefault() },
      !own && field({ name: 'centreId', label: 'Centre', type: 'select', options: app.me.centres.map((c) => [c.id, c.name]) }),
      field({ name: 'text', label: 'What happened?', type: 'textarea', rows: 3, maxLength: 2000, placeholder: 'aaj 42 bachche aaye, maths test hua', help: 'Write as you would on WhatsApp: how many children, what they did, which day. English, Hindi in English letters, or हिंदी.' }),
      h('div.acts.left', btn('Continue', async () => {
        const a = await api('/api/activities', values(form));
        form.elements.text.value = '';
        await check(a);
        await app.refresh();
      }, 'pri')));
    return [
      card('New update', note(own ? `For ${app.me.centres[0]?.name ?? 'your centre'}. You can also send this by WhatsApp.` : 'Only for things that are neither on the website nor in the expense sheet. Reports work without it.'), form),
      card('Updates so far', rows.length ? [list, pager(rows, 60, (offset) => api(`/api/activities?offset=${offset}`), (more) => list.append(...more.map(item)))] : h('p.empty', 'No updates yet.')),
    ];
  },
};

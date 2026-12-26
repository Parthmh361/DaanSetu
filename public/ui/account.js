// The signed-in person's own page.
import { h, api, app, btn, card, note, badge, ask, say } from './ui.js';

async function twoStep() {
  const { secret, qr } = await api('/api/me/two-step', {});
  const ok = await ask({
    title: 'Scan this with an authenticator app', text: h('div', h('p', 'For example Google Authenticator or Microsoft Authenticator. Then type the 6-digit code it shows.'), h('img.code', { src: qr, alt: 'Code for the authenticator app' }), h('p.mute.wrap', `Cannot scan? Type this key into the app: ${secret}`)),
    ok: 'Switch on', fields: [{ name: 'code', label: '6-digit code', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxLength: 6 }], run: (v) => api('/api/me/two-step', { secret, code: v.code }),
  });
  if (ok) { say('Two-step sign-in is on.'); await app.refresh(); }
}

export default {
  title: 'My account',
  load: () => api('/api/me'),
  view: (me) => [
    card(me.name, h('dl.facts', [['Login name', me.login], ['Role', me.role], me.role === 'coordinator' && ['Centre', me.centres[0]?.name]].filter(Boolean).map(([k, v]) => h('div', h('dt', k), h('dd', v))))),
    card('Two-step sign-in', me.twoStep ? h('p', badge('On', 'ok'), ' You need a code from your phone each time you sign in. Lost the phone? Ask the admin for a new password; that switches the code off.')
      : [note('A second lock: even someone who knows your password cannot sign in without your phone.'), h('div.acts.left', btn('Set it up', twoStep, 'pri'))]),
  ],
};

// Small charts in plain HTML. One colour carries the data; every value can also be read without the mouse.
import { h, count } from './ui.js';

const tip = h('div', { id: 'tip', role: 'tooltip', hidden: true });
document.body.append(tip);
function show(mark, value, label, more) {
  tip.replaceChildren(h('b', value), h('span', label), more && h('span', more));
  tip.hidden = false;
  const r = mark.getBoundingClientRect(), t = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), innerWidth - t.width - 8)}px`;
  tip.style.top = `${Math.max(8, r.top - t.height - 8)}px`;
}
const hide = () => { tip.hidden = true; };
addEventListener('scroll', hide, { passive: true });
addEventListener('hashchange', hide); // a bar that leaves with its page never says that the pointer left it
const hover = (mark, ...what) => { Object.assign(mark, { onpointerenter: () => show(mark, ...what), onfocus: () => show(mark, ...what), onpointerleave: hide, onblur: hide }); return mark; };

// The next round number above the largest value, close enough that the chart fills its space.
const ceiling = (max) => { if (max <= 0) return 1; const p = 10 ** Math.floor(Math.log10(max)); return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((v) => v >= max); };

// data: [{ label, tick, value, soft, more }]
export function columns(data, { format, axis = format, name }) {
  const top = ceiling(Math.max(...data.map((d) => d.value))), last = data.length - 1;
  const step = (e) => { const to = { ArrowLeft: 'previousSibling', ArrowRight: 'nextSibling' }[e.key]; if (to) document.activeElement[to]?.focus(); }; // one tab stop, then the arrow keys
  return h('div.columns', { role: 'group', 'aria-label': name },
    h('div.grid', { 'aria-hidden': 'true' }, [1, 0.5, 0].map((k) => h('div', { style: `bottom:${k * 100}%` }, h('span', axis(top * k))))),
    h('div.plot', { onkeydown: step }, data.map((d, i) => hover(h('button', { type: 'button', tabIndex: i === last ? 0 : -1, className: d.soft ? 'soft' : '', 'aria-label': `${d.label}: ${format(d.value)}${d.more ? `, ${d.more}` : ''}` }, h('i', { style: `height:${(d.value / top) * 100}%` }), d.tick && h('span', d.tick)), format(d.value), d.label, d.more))));
}

// rows: [{ name, value, text, more, soft }]; the number at the end of each bar is the value itself.
export function bars(rows, { format = count, max = Math.max(...rows.map((r) => r.value), 1) } = {}) {
  return h('ul.bars', rows.map((r) => h('li', h('span', r.name), h('span.track', { 'aria-hidden': 'true' }, h('i', { className: r.soft ? 'soft' : '', style: `width:${(Math.max(r.value, 0) / max) * 100}%` })), h('b.num', format(r.value)), r.more && h('small', r.more))));
}

// How much of a target is reached. The words carry the state, not only the colour.
export const meter = (share, label) => h('div.meter', { role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, Math.round(share * 100)), 'aria-label': label }, h('i', { style: `width:${Math.min(100, share * 100)}%` }));

// Share of donors who came back, darker = more. The number is always printed in the cell.
export const shade = (x) => (x === null ? h('span.mute', 'too early') : h('span.shade', { style: `--s:${Math.min(1, x / 0.6)}` }, `${Math.round(x * 100)}%`));

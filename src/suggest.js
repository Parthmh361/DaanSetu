// What could bring money next: a day for an event, a company or a call, and what our own records show. For the page Today, and on WhatsApp every Monday.
import { all, istDay } from './db.js';
import { cards } from './cards.js';
import { occasions } from './posts.js';
import { ideas, ideaText } from './ideas.js';
import { dayName } from './notice.js';

const AHEAD = 90, CLOSING = 45, OFFICE = { role: 'admin', centre_id: null };
const fits = (o) => (o.cause ? `Fits ${o.cause}: a good day for an event, a post or a request.` : o.companies ? 'CSR budgets end then: a good time to ask companies.' : 'Many people like to give then: a good time for an event or a request.');
// card: the open question that does it. go: the page where it can be done. Nothing here sends anything.
export function suggestions(open = cards(OFFICE)) {
  const today = istDay(), cardOf = (id) => open.find((c) => c.id === id), found = ideas().found, left = (day) => Math.round((Date.parse(day) - Date.parse(today)) / 864e5);
  const ready = (c) => ({ text: c.text, card: c.id });
  return {
    days: occasions(0, AHEAD).slice(0, 3).map((o) => { const camp = cardOf(`camp:${o.day}`); return camp ? ready(camp) : { text: `${o.name[0].toUpperCase()}${o.name.slice(1)} is on ${dayName(o.day)}.`, more: fits(o) }; }),
    funds: [
      ...all("SELECT name, giver, deadline FROM grant_call WHERE status IN ('open','applying') AND deadline BETWEEN ? AND date(?, ?) ORDER BY deadline LIMIT 2", today, today, `+${CLOSING} days`)
        .map((g) => ({ text: `“${g.name}” closes ${left(g.deadline) ? `in ${left(g.deadline)} ${left(g.deadline) === 1 ? 'day' : 'days'}` : 'today'}.`, more: `From ${g.giver}`, go: `funds?q=${encodeURIComponent(g.name)}` })),
      ...open.filter((c) => c.id.startsWith('company:')).map(ready),
      ...all("SELECT name, why FROM lead WHERE status = 'new' AND (next_on IS NULL OR next_on <= ?) AND name NOT LIKE '“%' ORDER BY points DESC, id LIMIT 2", today).map((l) => ({ text: `Ask ${l.name} for support.`, more: l.why.split('\n')[0], go: `funds?q=${encodeURIComponent(l.name)}` })),
    ],
    donors: [...new Set([found[0], found.find((i) => i.by === 'age')])].filter(Boolean).map((i) => { const { say, proof } = ideaText(i); return { text: say, more: proof }; }),
  };
}
// The first of each kind, short enough for a phone.
export const ideasInShort = () => Object.values(suggestions()).filter((l) => l.length).map(([s]) => s.text);

// Turns an uploaded table (CSV or Excel) into rows of text, and helps to find the columns in it.
import { unzip } from './zip.js';
import { UserError } from './payments.js';
import { istDay } from './db.js';
import { readDate } from './text.js';

export function parseCsv(text) {
  const rows = [];
  let row = [], f = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch !== '"') f += ch;
      else if (text[i + 1] === '"') { f += '"'; i++; }
      else q = false;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(f); rows.push(row); row = []; f = '';
    } else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const ENTITY = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const plain = (xml) => xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) => (name ? ENTITY[name] ?? m : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))));
const texts = (xml) => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => plain(m[1])).join('');
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const column = (ref) => [...ref.match(/^[A-Z]+/)[0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function readXlsx(data) {
  const files = unzip(data), part = (name) => files.get(name)?.() ?? '', book = part('xl/workbook.xml');
  const shared = [...part('xl/sharedStrings.xml').matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((m) => texts(m[1] ?? ''));
  const target = new Map([...part('xl/_rels/workbook.xml.rels').matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)].map(([t]) => [attr(t, 'Id'), attr(t, 'Target').replace(/^\/?(?:xl\/)?/, 'xl/')]));
  const sheets = [...book.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)].map(([t]) => t).filter((t) => !/\bstate="(?:very)?hidden"/i.test(t)); // a hidden sheet is usually an old copy
  return sheets.map((t) => {
    const xml = part(target.get(attr(t, 'r:id'))), rows = [];
    for (const [, tag, body = ''] of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      const at = Number(attr(tag, 'r') ?? rows.length + 1), row = [];
      if (at <= 200000) rows[at - 1] = row; // far more than a year of any NGO, and a wrong number cannot fill the memory
      for (const [, cell, inner = ''] of body.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const kind = attr(cell, 't'), v = inner.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? '', ref = attr(cell, 'r'), col = ref ? column(ref) : row.length;
        if (col < 500) row[col] = kind === 's' ? shared[v] ?? '' : kind === 'inlineStr' ? texts(inner) : kind || v === '' ? plain(v) : String(+Number(v).toFixed(6)); // 1250.4999999999998 is 1250.5
      }
    }
    // Cells merged downwards hold their text only in the first one.
    for (const [m] of xml.matchAll(/<(?:\w+:)?mergeCell\b[^>]*>/g)) {
      const [a, b = a] = attr(m, 'ref').split(':'), top = Number(a.replace(/\D/g, '')), col = column(a);
      for (let r = top + 1; r <= Math.min(Number(b.replace(/\D/g, '')), rows.length); r++) (rows[r - 1] ??= [])[col] = rows[top - 1]?.[col] ?? '';
    }
    return { name: plain(attr(t, 'name') ?? ''), rows: Array.from(rows, (r) => Array.from(r ?? [], (c) => c ?? '')).filter((r) => r.some((c) => c.trim())) };
  });
}

// The file as it was uploaded -> [{ name, rows: [[text, ...], ...] }], one entry per worksheet.
export function readTable(data) {
  if (typeof data === 'string') return [{ name: '', rows: parseCsv(data) }];
  if (data.subarray(0, 4).toString('latin1') === 'PK\x03\x04') {
    try { return readXlsx(data); } catch { throw new UserError('This Excel file cannot be read. Please open it in Excel, save it again as .xlsx or CSV, and upload that.'); }
  }
  if (data.subarray(0, 4).toString('hex') === 'd0cf11e0') throw new UserError('This is an old Excel file (.xls) or one with a password. Please save it as .xlsx or CSV without a password, and upload that.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { text = new TextDecoder('windows-1252').decode(data); } // older Excel versions save CSV like this
  return [{ name: '', rows: parseCsv(text) }];
}

// ---------- Finding and reading columns ----------
export const snake = (h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
// The first column whose heading fits; earlier patterns are better guesses.
export const pickColumn = (heads, tries) => { for (const re of tries) { const i = heads.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };

const SLASHED = /^\s*(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})\b/;
export const monthFirst = (dates) => dates.some((d) => { const m = d?.match(SLASHED); return m && +m[1] <= 12 && +m[3] > 12; });
export function day(v, americans) {
  if (!v) return null;
  if (/^[34]\d{4}(\.\d+)?$/.test(v)) return new Date(Math.floor(v - 25569) * 864e5).toISOString().slice(0, 10); // Excel counts days since 1900
  if (/^\d{10}$/.test(v)) return istDay(v * 1000);
  if (/T.*(Z|[+-]\d\d:?\d\d)$/.test(v)) return isNaN(Date.parse(v)) ? null : istDay(Date.parse(v));
  return readDate(americans ? v.replace(SLASHED, '$3$2$1$2$4') : v, istDay());
}

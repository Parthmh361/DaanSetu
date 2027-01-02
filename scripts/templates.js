// Sends the message texts of data/templates.json to Meta for approval and shows the state of each one. What is there already is left alone.
// Usage: npm run templates
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';

const { WHATSAPP_TOKEN: TOKEN, WHATSAPP_WABA_ID: WABA, WHATSAPP_APP_ID: APP, WHATSAPP_TEMPLATE_LANG: LANG = 'en' } = process.env, GRAPH = 'https://graph.facebook.com/v27.0';
if (!TOKEN || !WABA || !APP) { console.error('Set WHATSAPP_TOKEN, WHATSAPP_WABA_ID and WHATSAPP_APP_ID in .env'); process.exit(1); }
async function graph(path, body, headers = { authorization: `Bearer ${TOKEN}`, ...(body && { 'content-type': 'application/json' }) }) {
  const r = await fetch(`${GRAPH}/${path}`, { method: body ? 'POST' : 'GET', headers, body, signal: AbortSignal.timeout(30000) }), j = await r.json();
  if (!r.ok) throw new Error(j.error?.error_user_msg ?? j.error?.message ?? `Meta answered ${r.status}`);
  return j;
}
// Meta wants an example of the attached file, uploaded in two steps.
async function samplePdf() {
  const doc = new PDFDocument(), parts = [];
  const done = new Promise((ok) => { doc.on('data', (d) => parts.push(d)); doc.on('end', ok); });
  doc.fontSize(20).text('Example of a report').end();
  await done;
  const pdf = Buffer.concat(parts), { id } = await graph(`${APP}/uploads?file_name=report.pdf&file_length=${pdf.length}&file_type=application/pdf`, '{}');
  return (await graph(id, pdf, { authorization: `OAuth ${TOKEN}`, file_offset: '0' })).h;
}
const there = async () => new Map((await graph(`${WABA}/message_templates?fields=name,status,category,language,rejected_reason&limit=200`)).data.filter((t) => t.language === LANG).map((t) => [t.name, t]));

const texts = Object.entries(JSON.parse(readFileSync(new URL('../data/templates.json', import.meta.url), 'utf8'))), known = await there();
let handle, failed = 0;
for (const [name, t] of texts) {
  if (known.has(name)) continue;
  try {
    const components = [{ type: 'BODY', text: t.text, example: { body_text: [t.sample] } }];
    if (t.document) components.unshift({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: [handle ??= await samplePdf()] } });
    await graph(`${WABA}/message_templates`, JSON.stringify({ name, language: LANG, category: t.category, components }));
  } catch (e) { failed++; console.error(`${name}: ${e.message}`); }
}
const now = await there();
for (const [name] of texts) { const t = now.get(name); console.log(`${name.padEnd(18)} ${t ? `${t.status} ${t.category}${t.rejected_reason && t.rejected_reason !== 'NONE' ? ` (${t.rejected_reason})` : ''}` : 'not there'}`); }
process.exitCode = failed ? 1 : 0;

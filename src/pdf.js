// The donor's report as a one-page PDF. All text comes in ready; this file only lays it out.
import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { color } from './colors.js';

const font = (name) => fileURLToPath(new URL(`../assets/Anek-${name}.ttf`, import.meta.url));

export function reportPdf({ org, title, period, greeting, donationLine, story, glance, photos: files, note, footer }) {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: title, Author: org } }), chunks = [];
  const photos = files.flatMap((f) => { try { return [doc.openImage(f)]; } catch { return []; } }); // a damaged photo is left out, the report still goes
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  doc.registerFont('r', font('Regular')).registerFont('b', font('SemiBold'));
  const W = doc.page.width, w = W - 100;

  doc.rect(0, 0, W, 128).fill(color.navy);
  doc.fillColor(color.orange).font('b').fontSize(12).text(org, 50, 30, { width: w });
  doc.fillColor('white').fontSize(22).text(title, 50, 48, { width: w, lineGap: -4 });
  doc.font('r').fontSize(11).fillColor(color['on-navy']).text(period, 50, 102, { width: w });

  doc.fillColor(color.ink).font('b').fontSize(13).text(greeting, 50, 148, { width: w });
  doc.font('r').fontSize(12).text(donationLine, { width: w }).moveDown(0.6);
  for (const s of story) doc.fontSize(12).fillColor(color.ink).text(s, { width: w }).moveDown(0.35);

  const rows = Object.entries(glance);
  if (rows.length) {
    doc.moveDown(0.5);
    if (doc.y + rows.length * 24 + 140 > doc.page.height) doc.addPage();
    let y = doc.y;
    doc.roundedRect(50, y, w, rows.length * 24 + 40, 8).fill(color.tint);
    doc.fillColor(color.navy).font('b').fontSize(12).text('What the centre recorded', 66, y + 10);
    y += 34;
    for (const [k, v] of rows) {
      doc.fillColor(color.ink).font('r').fontSize(11).text(k, 66, y, { width: w / 2 });
      doc.font('b').text(v, 66 + w / 2, y, { width: w / 2 - 32, align: 'right' });
      y += 24;
    }
    doc.y = y + 14;
  }
  const room = doc.page.height - 110 - doc.y, h = Math.min(190, room - 10), each = (w - 12 * (photos.length - 1)) / photos.length;
  if (photos.length && h > 80) {
    const top = doc.y;
    photos.forEach((p, i) => doc.save().roundedRect(50 + i * (each + 12), top, each, h, 6).clip().image(p, 50 + i * (each + 12), top, { cover: [each, h], align: 'center', valign: 'center' }).restore());
  }
  doc.page.margins.bottom = 0; // the footer sits inside the margin
  doc.font('r').fontSize(9).fillColor(color.mute).text(note, 50, doc.page.height - 84, { width: w }).text(footer, { width: w });
  doc.end();
  return done;
}

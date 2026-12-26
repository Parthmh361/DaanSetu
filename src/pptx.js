// Writes PowerPoint slides from plain shapes, so staff can change every word and every bar. The colours sit in the theme: changing them there changes all slides.
import { zip } from './zip.js';
import { color } from './colors.js';

const x = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', PACK = 'http://schemas.openxmlformats.org/package/2006', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', TYPE = 'application/vnd.openxmlformats-officedocument.presentationml';
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const W = 13.333, H = 7.5, LEFT = 0.8, WIDE = W - 2 * LEFT, emu = (inch) => Math.round(inch * 914400); // everything below is in inches
const THEME = { dk1: 'ink', lt1: 'white', dk2: 'mute', lt2: 'tint', accent1: 'navy', accent2: 'orange', accent3: 'blue', accent4: 'mark', accent5: 'mark-soft', accent6: 'ok', hlink: 'blue', folHlink: 'blue' };
const [INK, WHITE, MUTE, TINT, NAVY, BAR] = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent4'], NAMES = { dk1: 'tx1', lt1: 'bg1', dk2: 'tx2', lt2: 'bg2' }; // on a slide these four go by another name
const fill = (c) => `<a:solidFill><a:schemeClr val="${NAMES[c] ?? c}"/></a:solidFill>`, at = (l, t, w, h) => `<a:xfrm><a:off x="${emu(l)}" y="${emu(t)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`;

// Width and height of a JPG or PNG, to cut it to its frame without stretching it.
export function sizeOf(b) {
  if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1])) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
  return null;
}

// slides: { title, dark, text } | { title, numbers: [[figure, label]] } | { title, lines, photo, note } | { title, parts: [[name, text]] } | { title, bars: [[label, share 0 to 1, amount]], note }
export function pptx({ title, org, foot, slides }) {
  const files = {}, kinds = new Set();
  let photos = 0;
  const draw = (s, n) => {
    let id = 1;
    const rels = [`<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`], shapes = [];
    const runs = (t, { size, bold, tone }) => `<a:r><a:rPr lang="en-IN" sz="${size * 100}"${bold ? ' b="1"' : ''}>${fill(tone)}</a:rPr><a:t>${x(t)}</a:t></a:r>`;
    const text = (name, lines, [l, t, w, h], { size = 18, bold = false, tone = INK, align = 'l', anchor = 't', gap = 0, back = null, pad = 0 } = {}) => shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="${x(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${at(l, t, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${back ? fill(back) : '<a:noFill/>'}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="${emu(pad)}" tIns="${emu(pad)}" rIns="${emu(pad)}" bIns="${emu(pad)}" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${[lines].flat().map((line) => `<a:p><a:pPr algn="${align}"><a:spcAft><a:spcPts val="${gap * 100}"/></a:spcAft></a:pPr>${runs(line, { size, bold, tone })}</a:p>`).join('')}</p:txBody></p:sp>`);
    const block = (name, box, tone) => shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="${x(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${at(...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill(tone)}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`);
    const heading = (box) => shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${box ? at(...box) : ''}</p:spPr><p:txBody><a:bodyPr${box ? ' anchor="b"' : ''}/><a:lstStyle/><a:p>${box ? runs(s.title, { size: 40, bold: true, tone: WHITE }) : `<a:r><a:rPr lang="en-IN"/><a:t>${x(s.title)}</a:t></a:r>`}</a:p></p:txBody></p:sp>`);
    const picture = (data, [l, t, w, h], alt) => {
      const [pw, ph] = sizeOf(data) ?? [w, h], kind = data[0] === 0x89 ? 'png' : 'jpg', cut = (part) => Math.round((1 - part) * 50000), wide = pw / ph > w / h, side = cut(wide ? (w / h) * (ph / pw) : 1), top = cut(wide ? 1 : (pw / ph) * (h / w));
      kinds.add(kind);
      files[`ppt/media/photo${++photos}.${kind}`] = data;
      rels.push(`<Relationship Id="rId${rels.length + 1}" Type="${REL}/image" Target="../media/photo${photos}.${kind}"/>`);
      shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${++id}" name="Photo" descr="${x(alt)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId${rels.length}"/><a:srcRect l="${side}" t="${top}" r="${side}" b="${top}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${at(l, t, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    };
    const width = s.photo ? 7.1 : WIDE;
    if (s.photo) picture(s.photo, s.dark ? [8.4, 0, W - 8.4, H] : [8.4, 1.75, W - 8.4 - LEFT, 4.5], 'From one of our centres');
    heading(s.dark && [LEFT, 1.6, width, 2.2]);
    if (s.dark) text('Subtitle', s.text, [LEFT, 4.05, width, 2.2], { size: 20, tone: WHITE, gap: 8 });
    if (s.numbers) s.numbers.slice(0, 6).forEach(([figure, label], i, all) => { const cols = all.length === 4 ? 2 : 3, w = (WIDE - 0.3 * (cols - 1)) / cols, l = LEFT + (i % cols) * (w + 0.3), t = 1.75 + Math.floor(i / cols) * 2.35; block('Tile', [l, t, w, 2.05], TINT); text('Figure', figure, [l + 0.3, t + 0.3, w - 0.6, 0.8], { size: 36, bold: true, tone: NAVY }); text('Label', label, [l + 0.3, t + 1.15, w - 0.6, 0.7], { size: 16, tone: MUTE }); });
    if (s.lines) text('Text', s.lines, [LEFT, 1.75, width, 4.6], { size: s.lines.join('').length > (s.photo ? 420 : 800) ? 16 : 20, gap: 12 });
    if (s.parts) s.parts.slice(0, 4).forEach(([name, words], i) => { const w = (WIDE - 0.4) / 2, l = LEFT + (i % 2) * (w + 0.4), t = 1.75 + Math.floor(i / 2) * 2.35; block('Tile', [l, t, w, 2.15], TINT); text('Centre', name, [l + 0.25, t + 0.18, w - 0.5, 0.4], { size: 18, bold: true, tone: NAVY }); text('What happened there', words, [l + 0.25, t + 0.62, w - 0.5, 1.4], { size: 14 }); });
    if (s.bars) s.bars.slice(0, 7).forEach(([label, share, amount], i) => { const t = 1.85 + i * 0.62; text('Label', label, [LEFT, t, 3.9, 0.42], { size: 16, anchor: 'ctr' }); block('Bar', [4.9, t, Math.max(0.04, share * 5.6), 0.42], BAR); text('Amount', amount, [4.9 + share * 5.6 + 0.12, t, 1.9, 0.42], { size: 16, bold: true, tone: NAVY, anchor: 'ctr' }); });
    if (s.note) text('Note', s.note, [LEFT, 6.3, WIDE, 0.5], { size: 12, tone: MUTE, anchor: 'b' });
    if (!s.dark) shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="Footer"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${at(LEFT, 6.95, WIDE, 0.3)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/><a:p>${runs(`${foot}, slide `, { size: 11, tone: MUTE })}<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-IN" sz="1100">${fill(MUTE)}</a:rPr><a:t>${n}</a:t></a:fld></a:p></p:txBody></p:sp>`);
    files[`ppt/slides/slide${n}.xml`] = `${XML}<p:sld ${NS}><p:cSld>${s.dark ? `<p:bg><p:bgPr>${fill(NAVY)}<a:effectLst/></p:bgPr></p:bg>` : ''}<p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = `${XML}<Relationships xmlns="${PACK}/relationships">${rels.join('')}</Relationships>`;
  };
  slides.forEach((s, i) => draw(s, i + 1));
  const part = (name, type) => `<Override PartName="/ppt/${name}.xml" ContentType="${TYPE}.${type}+xml"/>`, rel = (id, type, to) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${to}"/>`, rels = (...list) => `${XML}<Relationships xmlns="${PACK}/relationships">${list.join('')}</Relationships>`;
  return zip({
    '[Content_Types].xml': `${XML}<Types xmlns="${PACK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...kinds].map((k) => `<Default Extension="${k}" ContentType="image/${k === 'jpg' ? 'jpeg' : k}"/>`).join('')}${part('presentation', 'presentation.main')}${part('slideMasters/slideMaster1', 'slideMaster')}${part('slideLayouts/slideLayout1', 'slideLayout')}${slides.map((_, i) => part(`slides/slide${i + 1}`, 'slide')).join('')}<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    '_rels/.rels': rels(rel('rId1', 'officeDocument', 'ppt/presentation.xml'), `<Relationship Id="rId2" Type="${PACK}/relationships/metadata/core-properties" Target="docProps/core.xml"/>`),
    'docProps/core.xml': `${XML}<cp:coreProperties xmlns:cp="${PACK}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${x(title)}</dc:title><dc:creator>${x(org)}</dc:creator></cp:coreProperties>`,
    'ppt/presentation.xml': `${XML}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${emu(W)}" cy="${emu(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(rel('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'), rel('rId2', 'theme', 'theme/theme1.xml'), ...slides.map((_, i) => rel(`rId${i + 3}`, 'slide', `slides/slide${i + 1}.xml`))),
    'ppt/theme/theme1.xml': theme(org),
    'ppt/slideMasters/slideMaster1.xml': `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr>${fill(WHITE)}<a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}${TITLE}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" ${[1, 2, 3, 4, 5, 6].map((k) => `accent${k}="accent${k}"`).join(' ')} hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="95000"/></a:lnSpc><a:defRPr sz="3200" b="1">${fill(NAVY)}<a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels(rel('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'), rel('rId2', 'theme', '../theme/theme1.xml')),
    'ppt/slideLayouts/slideLayout1.xml': `${XML}<p:sldLayout ${NS} type="titleOnly" preserve="1"><p:cSld name="Title only"><p:spTree>${GROUP}${TITLE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels(rel('rId1', 'slideMaster', '../slideMasters/slideMaster1.xml')),
    ...files,
  });
}
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const TITLE = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${at(LEFT, 0.55, WIDE, 0.95)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="en-IN"/><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>`;
const theme = (org) => {
  const face = (tag) => `<a:${tag}><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`, flat = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>', line = (w) => `<a:ln w="${w}">${flat}<a:prstDash val="solid"/></a:ln>`, three = (s) => s + s + s;
  return `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${x(org)}"><a:themeElements><a:clrScheme name="${x(org)}">${Object.entries(THEME).map(([k, name]) => `<a:${k}><a:srgbClr val="${color[name].slice(1).toUpperCase()}"/></a:${k}>`).join('')}</a:clrScheme><a:fontScheme name="${x(org)}">${face('majorFont')}${face('minorFont')}</a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${three(flat)}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three(flat)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
};

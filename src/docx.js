// Writes Word documents, so staff can still change every word before one leaves the house.
import { zip } from './zip.js';
import { color } from './colors.js';
import { sizeOf } from './pptx.js';

const x = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', PACK = 'http://schemas.openxmlformats.org/package/2006', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}"`, TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const WIDTH = 9638, [NAVY, BLUE, TINT, LINE, GREY] = ['navy', 'blue', 'tint', 'line', 'mute'].map((name) => color[name].slice(1).toUpperCase()); // width of the text on A4 in twentieths of a point

const style = (id, name, { base = 'Normal', p = '', r = '' } = {}) => `<w:style w:type="paragraph" ${id === 'Normal' ? 'w:default="1" ' : ''}w:styleId="${id}"><w:name w:val="${name}"/>${id === 'Normal' ? '' : `<w:basedOn w:val="${base}"/>`}<w:qFormat/><w:pPr>${p}</w:pPr><w:rPr>${r}</w:rPr></w:style>`;
const font = (size, color, bold) => `${bold ? '<w:b/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}<w:sz w:val="${size * 2}"/>`;
const STYLES = `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="269" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
${style('Normal', 'Normal')}${style('Title', 'Title', { p: '<w:spacing w:after="40" w:line="240" w:lineRule="auto"/>', r: font(24, NAVY, true) })}${style('Subtitle', 'Subtitle', { p: '<w:spacing w:after="200"/>', r: font(13, BLUE) })}
${style('Heading1', 'heading 1', { p: '<w:keepNext/><w:spacing w:before="320" w:after="100"/><w:outlineLvl w:val="0"/>', r: font(15, NAVY, true) })}${style('Heading2', 'heading 2', { p: '<w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/>', r: font(12, BLUE, true) })}
${style('Note', 'Note', { p: `<w:pBdr>${['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="6" w:color="${TINT}"/>`).join('')}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${TINT}"/><w:spacing w:before="120" w:after="240"/><w:ind w:left="140" w:right="140"/>`, r: font(10, GREY) })}${style('ListBullet', 'List Bullet', { p: '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/>' })}
${style('Cell', 'Cell', { p: '<w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/>', r: font(10) })}${style('Footer', 'footer', { p: `<w:tabs><w:tab w:val="right" w:pos="${WIDTH}"/></w:tabs><w:spacing w:after="0"/>`, r: font(9, GREY) })}</w:styles>`;
const NUMBERING = `${XML}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="240"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

// Also ['photo', { data, alt }]: a JPG or PNG across half the page.
// blocks: ['h1' | 'h2' | 'p' | 'note' | 'li', text] or ['table', { head, rows, foot, widths, numbers }]. A text is a string or a list of strings and { text, bold, link }.
// widths are shares of the page, numbers are the columns that hold figures and stand on the right.
export function docx({ title, subtitle, org, blocks }) {
  const links = [], photos = [];
  const run = (t, bold, extra = '') => `<w:r>${bold || extra ? `<w:rPr>${bold ? '<w:b/>' : ''}${extra}</w:rPr>` : ''}<w:t xml:space="preserve">${x(t)}</w:t></w:r>`;
  const text = (v, bold) => [v].flat().map((t) => (typeof t === 'object' ? t : { text: t })) // a plain string has methods called link and bold
    .map((t) => (t.link ? `<w:hyperlink r:id="link${links.push(t.link)}">${run(t.text, bold, `<w:color w:val="${BLUE}"/><w:u w:val="single"/>`)}</w:hyperlink>` : run(t.text, bold || t.bold))).join('');
  const p = (name, v, { bold, right, keep } = {}) => `<w:p><w:pPr><w:pStyle w:val="${name}"/>${keep ? '<w:keepNext/>' : ''}${right ? '<w:jc w:val="right"/>' : ''}</w:pPr>${text(v, bold)}</w:p>`;
  function table({ head, rows, foot, widths = head.map(() => 1), numbers = [] }) {
    const sum = widths.reduce((a, b) => a + b, 0), w = widths.map((n) => Math.round((n / sum) * WIDTH));
    const row = (cells, kind, keep) => `<w:tr><w:trPr><w:cantSplit/>${kind === 'head' ? '<w:tblHeader/>' : ''}</w:trPr>${cells.map((c, i) => `<w:tc><w:tcPr><w:tcW w:w="${w[i]}" w:type="dxa"/>${kind ? `<w:shd w:val="clear" w:color="auto" w:fill="${TINT}"/>` : ''}</w:tcPr>${p('Cell', c, { bold: !!kind, right: numbers.includes(i), keep })}</w:tc>`).join('')}</w:tr>`;
    const all = [...rows.map((r) => [r, '']), ...(foot ? [[foot, 'foot']] : [])];
    return `<w:tbl><w:tblPr><w:tblW w:w="${WIDTH}" w:type="dxa"/><w:tblBorders>${['top', 'bottom', 'insideH'].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="${LINE}"/>`).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${w.map((n) => `<w:gridCol w:w="${n}"/>`).join('')}</w:tblGrid>
${row(head, 'head', true)}${all.map(([r, kind], i) => row(r, kind, i === 0 || i === all.length - 2)).join('')}</w:tbl><w:p><w:pPr><w:spacing w:after="60" w:line="120" w:lineRule="exact"/></w:pPr></w:p>`; // the first and last rows never stand alone on a page
  }
  function photo({ data, alt }) {
    const [w, h] = sizeOf(data) ?? [4, 3], n = photos.push(data), wide = Math.min(1, h ? (w / h) * 1.2 : 1), cx = Math.round(3240000 * wide), cy = Math.round((cx * h) / w); // 9 cm wide, a tall picture less
    return `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Photo ${n}" descr="${x(alt)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="Photo ${n}" descr="${x(alt)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="photo${n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }
  const kind = (b) => (b[0] === 0x89 ? 'png' : 'jpg');
  const NAMES = { h1: 'Heading1', h2: 'Heading2', p: 'Normal', note: 'Note', li: 'ListBullet' }, field = (f) => `<w:fldSimple w:instr=" ${f} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
  const body = `${p('Title', title)}${subtitle ? p('Subtitle', subtitle) : ''}${blocks.map(([kind, v]) => (kind === 'table' ? table(v) : kind === 'photo' ? photo(v) : p(NAMES[kind], v))).join('\n')}`;
  return zip({
    '[Content_Types].xml': `${XML}<Types xmlns="${PACK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${TYPE}.numbering+xml"/><Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="${PACK}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="${PACK}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    'docProps/core.xml': `${XML}<cp:coreProperties xmlns:cp="${PACK}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${x(title)}</dc:title><dc:creator>${x(org)}</dc:creator></cp:coreProperties>`,
    'word/_rels/document.xml.rels': `${XML}<Relationships xmlns="${PACK}/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${REL}/footer" Target="footer1.xml"/>${links.map((l, i) => `<Relationship Id="link${i + 1}" Type="${REL}/hyperlink" Target="${x(l)}" TargetMode="External"/>`).join('')}${photos.map((b, i) => `<Relationship Id="photo${i + 1}" Type="${REL}/image" Target="media/photo${i + 1}.${kind(b)}"/>`).join('')}</Relationships>`,
    ...Object.fromEntries(photos.map((b, i) => [`word/media/photo${i + 1}.${kind(b)}`, b])),
    'word/styles.xml': STYLES, 'word/numbering.xml': NUMBERING,
    'word/footer1.xml': `${XML}<w:ftr ${NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${run(`${org}. ${title}`)}<w:r><w:tab/></w:r>${run('Page ')}${field('PAGE')}${run(' of ')}${field('NUMPAGES')}</w:p></w:ftr>`,
    'word/document.xml': `${XML}<w:document ${NS}><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}

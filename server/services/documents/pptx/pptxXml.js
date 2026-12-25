// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Lexer } from 'marked';
import { xmlEscape } from '../ooxml/opcPackage.js';
import { decodeEntities, stripTags } from '../pdf/markdownToPdfmake.js';
import { safeLink } from '../pdf/validators.js';
import {
  cleanHex,
  contrast,
  isColourfulAccent,
  luminance,
  styleOf,
  toneName,
  toneStyles
} from '../../../../shared/slideTones.js';

export { cleanHex, contrast, isColourfulAccent, luminance };

/**
 * PresentationML/DrawingML writers for generated slides: text bodies from
 * Markdown, placeholders, pictures and tables.
 *
 * Text is written without fonts, sizes or colours wherever the template has
 * them: a paragraph in a body placeholder inherits the bullets, sizes and
 * colours of the template's master, so the slides look like the company's
 * own. Only emphasis (bold, italic, code, links) is set on runs.
 */

export const EMU_PER_INCH = 914400;
export const EMU_PER_POINT = 12700;

export const PML_NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const GROUP_PROPS =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** Most characters of text one slide holds. */
export const MAX_SLIDE_TEXT = 8000;

/**
 * @typedef {Object} Run
 * @property {string} text
 * @property {boolean} [bold]
 * @property {boolean} [italic]
 * @property {boolean} [strike]
 * @property {boolean} [underline]
 * @property {boolean} [code]
 * @property {'sup'|'sub'} [baseline]
 * @property {string} [link]
 *
 * @typedef {Object} TextParagraph
 * @property {Run[]} runs
 * @property {number} [level] - 0-based list level.
 * @property {'bullet'|'number'|null} [list]
 * @property {boolean} [heading] - A heading inside the text: bold, no bullet.
 */

const INLINE_HTML = {
  sub: { baseline: 'sub' },
  sup: { baseline: 'sup' },
  u: { underline: true },
  ins: { underline: true },
  s: { strike: true },
  del: { strike: true },
  b: { bold: true },
  strong: { bold: true },
  i: { italic: true },
  em: { italic: true },
  code: { code: true }
};

/**
 * Inline Markdown tokens → runs.
 *
 * @param {Array} tokens
 * @param {Object} [style]
 * @returns {Run[]}
 */
export function inlineRuns(tokens, style = {}) {
  const runs = [];
  const stack = [];
  const effective = () => stack.reduce((acc, s) => ({ ...acc, ...s }), style);
  const push = (text, extra = {}) => {
    if (text === '' || text === undefined || text === null) return;
    runs.push({ text: String(text), ...effective(), ...extra });
  };
  for (const token of tokens || []) {
    switch (token.type) {
      case 'text':
      case 'escape':
        if (token.tokens?.length) runs.push(...inlineRuns(token.tokens, effective()));
        else push(decodeEntities(token.text));
        break;
      case 'strong':
        runs.push(...inlineRuns(token.tokens, { ...effective(), bold: true }));
        break;
      case 'em':
        runs.push(...inlineRuns(token.tokens, { ...effective(), italic: true }));
        break;
      case 'del':
        runs.push(...inlineRuns(token.tokens, { ...effective(), strike: true }));
        break;
      case 'codespan':
        push(decodeEntities(token.text), { code: true });
        break;
      case 'br':
        push('\v');
        break;
      case 'link': {
        const href = safeLink(token.href);
        runs.push(...inlineRuns(token.tokens, href ? { ...effective(), link: href } : effective()));
        break;
      }
      case 'image':
        push(token.text ? `[${token.text}]` : '', { italic: true });
        break;
      case 'html': {
        const raw = String(token.raw || token.text || '').trim();
        const open = /^<([a-z]+)\b[^>]*>$/i.exec(raw);
        const close = /^<\/([a-z]+)\s*>$/i.exec(raw);
        if (/^<br\s*\/?>$/i.test(raw)) push('\v');
        else if (open && INLINE_HTML[open[1].toLowerCase()]) {
          stack.push(INLINE_HTML[open[1].toLowerCase()]);
        } else if (close && INLINE_HTML[close[1].toLowerCase()]) stack.pop();
        else if (!raw.startsWith('<!--')) push(stripTags(raw));
        break;
      }
      default:
        if (token.tokens?.length) runs.push(...inlineRuns(token.tokens, effective()));
        else if (typeof token.text === 'string') push(decodeEntities(token.text));
    }
  }
  return runs;
}

/**
 * Markdown for a slide → paragraphs, plus the first GFM table, which a slide
 * shows as a real table.
 *
 * @param {string} markdown
 * @returns {{ paragraphs: TextParagraph[], table: { header: string[], rows: string[][], align: string[] } | null }}
 */
export function markdownToSlideText(markdown) {
  const text = String(markdown ?? '').slice(0, MAX_SLIDE_TEXT);
  // A single line break in a paragraph is a line break on the slide ("**Heading**" over its
  // text), as a model means it, not a space as in Markdown for the web.
  const tokens = new Lexer({ gfm: true, breaks: true }).lex(text);
  const paragraphs = [];
  let table = null;
  const walk = (list, level) => {
    for (const token of list) {
      switch (token.type) {
        case 'space':
        case 'hr':
        case 'def':
          break;
        case 'heading':
          paragraphs.push({ runs: inlineRuns(token.tokens, { bold: true }), heading: true });
          break;
        case 'paragraph':
        case 'text':
          paragraphs.push({
            runs: token.tokens ? inlineRuns(token.tokens) : [{ text: token.text }],
            level
          });
          break;
        case 'list':
          for (const item of token.items) {
            let first = true;
            for (const child of item.tokens || []) {
              if (child.type === 'list') {
                walk([child], level + 1);
                continue;
              }
              if (child.type !== 'text' && child.type !== 'paragraph') {
                walk([child], level + 1);
                continue;
              }
              const runs = child.tokens ? inlineRuns(child.tokens) : [{ text: child.text }];
              if (item.task && first) runs.unshift({ text: item.checked ? '☑ ' : '☐ ' });
              paragraphs.push({
                runs,
                level: Math.min(level, 8),
                list: first ? (token.ordered ? 'number' : 'bullet') : null
              });
              first = false;
            }
          }
          break;
        case 'blockquote':
          for (const child of token.tokens || []) {
            if (child.tokens) {
              paragraphs.push({ runs: inlineRuns(child.tokens, { italic: true }), level });
            }
          }
          break;
        case 'code':
          for (const line of String(token.text || '').split('\n')) {
            paragraphs.push({ runs: [{ text: line || ' ', code: true }], level });
          }
          break;
        case 'table':
          if (!table) {
            table = {
              header: token.header.map(cell => cell.text),
              rows: token.rows.map(row => row.map(cell => cell.text)),
              align: token.align || []
            };
          }
          break;
        default:
          if (token.tokens?.length) paragraphs.push({ runs: inlineRuns(token.tokens), level });
          else if (typeof token.text === 'string' && token.text.trim()) {
            paragraphs.push({ runs: [{ text: decodeEntities(token.text) }], level });
          }
      }
    }
  };
  walk(tokens, 0);
  return { paragraphs: paragraphs.filter(p => p.runs.some(r => r.text.trim())), table };
}

/**
 * The lines a paragraph takes when `perLine` characters fit on a line: every
 * hard line break (`\v`) starts a new line, and each piece wraps on its own.
 *
 * @param {{ runs: Array<{ text: string }> }} paragraph
 * @param {number} perLine - Characters per line, at least 1.
 * @returns {number} At least 1.
 */
export function wrappedLines(paragraph, perLine) {
  const text = paragraph.runs.map(run => run.text).join('');
  return text
    .split('\v')
    .reduce((lines, piece) => lines + Math.max(1, Math.ceil(piece.length / perLine)), 0);
}

/**
 * The plain text length of paragraphs, for fitting.
 */
export function textLength(paragraphs) {
  return paragraphs.reduce((sum, p) => sum + p.runs.reduce((n, r) => n + r.text.length, 0), 0);
}

/**
 * A run's XML. Links need a relationship id from the caller.
 *
 * @param {Run} run
 * @param {Object} options
 * @param {string} options.lang
 * @param {(url: string) => string} [options.linkId]
 * @param {Object} [options.rPr] - Extra attributes (`sz`, …) and `fill` (XML).
 */
export function runXml(run, { lang, linkId, rPr = {} }) {
  const attrs = [`lang="${xmlEscape(lang)}"`];
  if (rPr.sz) attrs.push(`sz="${rPr.sz}"`);
  if (run.bold || rPr.bold) attrs.push('b="1"');
  if (run.italic) attrs.push('i="1"');
  if (run.underline) attrs.push('u="sng"');
  if (run.strike) attrs.push('strike="sngStrike"');
  if (run.baseline === 'sup') attrs.push('baseline="30000"');
  if (run.baseline === 'sub') attrs.push('baseline="-25000"');
  attrs.push('dirty="0"');
  let children = rPr.fill || '';
  if (run.code) children += '<a:latin typeface="Consolas"/><a:cs typeface="Consolas"/>';
  // With a colour of its own the text keeps it as a link: the theme's link colour can be
  // unreadable on a filled box.
  if (run.link && linkId) {
    const link = `r:id="${linkId(run.link)}"`;
    children += rPr.fill
      ? `<a:hlinkClick ${link}><a:extLst><a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}"><ahyp:hlinkClr xmlns:ahyp="http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor" val="tx"/></a:ext></a:extLst></a:hlinkClick>`
      : `<a:hlinkClick ${link}/>`;
  }
  const parts = run.text.split('\v');
  return parts
    .map((part, index) => {
      const br = index > 0 ? `<a:br><a:rPr ${attrs.join(' ')}/></a:br>` : '';
      // The empty text on either side of a line break needs no run of its own.
      const textRun =
        part || parts.length === 1
          ? `<a:r><a:rPr ${attrs.join(' ')}>${children}</a:rPr><a:t>${xmlEscape(part)}</a:t></a:r>`
          : '';
      return `${br}${textRun}`;
    })
    .join('');
}

/**
 * Paragraphs for a placeholder or text box.
 *
 * - `bullets: true` (body placeholders): list items keep the template's
 *   bullets (or get automatic numbers); plain paragraphs have none.
 * - `bullets: 'explicit'` (text boxes, which have no list styles): list
 *   items get bullets and indents of their own, sized from `sizes`.
 * - `bullets: false` (titles, table cells): no bullets at all.
 *
 * @param {TextParagraph[]} paragraphs
 * @param {Object} options - `lang`, `linkId`, `bullets`, `align`, `rPr`,
 *   `sizes` (hundredths of a point per level, for explicit bullets),
 *   `listIndent` (EMU per level) and `listSpace` (space after a list item, in
 *   hundredths of a point), both for explicit bullets.
 * @returns {string}
 */
export function paragraphsXml(
  paragraphs,
  { lang, linkId, bullets = true, align, rPr = {}, sizes = [], listIndent = 285750, listSpace = 0 }
) {
  if (!paragraphs.length) return `<a:p><a:endParaRPr lang="${xmlEscape(lang)}" dirty="0"/></a:p>`;
  const explicit = bullets === 'explicit';
  return paragraphs
    .map(paragraph => {
      const level = Math.max(0, Math.min(8, paragraph.level || 0));
      const attrs = [];
      if (level > 0 && !explicit) attrs.push(`lvl="${level}"`);
      if (align) attrs.push(`algn="${align}"`);
      const isItem = !paragraph.heading && Boolean(paragraph.list);
      let bullet = '';
      if (explicit) {
        const marL = isItem || paragraph.list === null ? listIndent * (level + 1) : 0;
        attrs.push(`marL="${marL}"`, `indent="${isItem ? -listIndent : 0}"`);
        if (paragraph.list === 'bullet' && isItem) {
          bullet = `<a:buFont typeface="Arial"/><a:buChar char="${level % 2 ? '–' : '•'}"/>`;
        } else if (paragraph.list === 'number' && isItem) {
          bullet = '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>';
        } else bullet = '<a:buNone/>';
        if (listSpace && isItem) {
          bullet = `<a:spcAft><a:spcPts val="${listSpace}"/></a:spcAft>${bullet}`;
        }
      } else if (!bullets || !isItem) {
        bullet = '<a:buNone/>';
        // A plain paragraph starts at the margin; a further paragraph of a
        // list item lines up with the item's text.
        if (bullets && paragraph.list === null && level > 0) attrs.push('indent="0"');
        else if (bullets) attrs.push('marL="0"', 'indent="0"');
      } else if (paragraph.list === 'number') {
        bullet = '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>';
      }
      const size = rPr.sz || (explicit ? sizes[Math.min(level, sizes.length - 1)] : undefined);
      const runs = paragraph.runs
        .map(run =>
          runXml(run, {
            lang,
            linkId,
            rPr: { ...rPr, ...(size ? { sz: size } : {}), bold: rPr.bold || paragraph.heading }
          })
        )
        .join('');
      return `<a:p><a:pPr${attrs.length ? ` ${attrs.join(' ')}` : ''}>${bullet}</a:pPr>${runs}<a:endParaRPr lang="${xmlEscape(lang)}" dirty="0"/></a:p>`;
    })
    .join('');
}

/**
 * A placeholder shape on a slide: it points at the layout's placeholder of
 * the same type and index, and inherits its position unless `rect` is given.
 *
 * @param {Object} params
 * @param {number} params.id - Shape id, unique on the slide.
 * @param {string} params.name
 * @param {{ type?: string, idx?: string }} params.ph - The layout placeholder.
 * @param {string} params.body - Paragraph XML.
 * @param {Object} [params.rect] - `{ x, y, cx, cy }` in EMU.
 * @param {string} [params.bodyPr] - `a:bodyPr` children (autofit).
 */
export function placeholderShape({ id, name, ph, body, rect, bodyPr = '' }) {
  const phAttrs = [];
  // A slide has one title, and titles are matched to the layout's by type. Its idx is left out:
  // templates give titles idx values that do not link (the slide title then inherits no position).
  const title = ph.type === 'title' || ph.type === 'ctrTitle';
  if (ph.type && ph.type !== 'obj') phAttrs.push(`type="${xmlEscape(ph.type)}"`);
  if (ph.idx && !title) phAttrs.push(`idx="${xmlEscape(ph.idx)}"`);
  if (ph.orient) phAttrs.push(`orient="${xmlEscape(ph.orient)}"`);
  const spPr = rect
    ? `<p:spPr><a:xfrm><a:off x="${rect.x}" y="${rect.y}"/><a:ext cx="${rect.cx}" cy="${rect.cy}"/></a:xfrm></p:spPr>`
    : '<p:spPr/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${phAttrs.length ? ` ${phAttrs.join(' ')}` : ''}/></p:nvPr></p:nvSpPr>${spPr}<p:txBody><a:bodyPr>${bodyPr}</a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

/**
 * A free text box (used where the layout has no placeholder for the text).
 */
export function textBoxShape({ id, name, rect, body, bodyPr = '', anchor = 't' }) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${rect.x}" y="${rect.y}"/><a:ext cx="${rect.cx}" cy="${rect.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="${anchor}">${bodyPr}</a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

/**
 * A picture, fitted into a rectangle and centred.
 */
export function pictureShape({ id, name, rect, relId, description = '' }) {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEscape(name)}" descr="${xmlEscape(description)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${rect.x}" y="${rect.y}"/><a:ext cx="${rect.cx}" cy="${rect.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

/** The width of the rule in a box's colour (EMU, 3 pt). */
export const RULE = 38100;

/** Column alignments; a `Map`, as the value comes from the model. */
const TABLE_ALIGN = new Map([
  ['right', 'r'],
  ['center', 'ctr']
]);

/** The index of the row (by its first cell) and the column (by its header) `highlight` names. */
function highlighted(table) {
  const wanted = String(table.highlight || '')
    .trim()
    .toLowerCase();
  if (!wanted) return { row: -1, column: -1 };
  const same = value =>
    String(value ?? '')
      .replace(/[*_]/g, '')
      .trim()
      .toLowerCase() === wanted;
  return { row: table.rows.findIndex(row => same(row[0])), column: table.header.findIndex(same) };
}

/**
 * A table in the template's colours: a dark header row, body rows on white and
 * a light tint in turn, thin rules between them and the first column in bold.
 * The row or column named by `highlight` stands out in the highlight colour.
 * Written out cell by cell so every viewer draws it the same.
 *
 * @param {Object} params
 * @param {number} params.id
 * @param {Object} params.rect
 * @param {{ header: string[], rows: string[][], align?: string[], highlight?: string }} params.table
 * @param {string} params.lang
 * @param {Object} params.styles - The template's tones (`toneStyles`).
 * @param {number} params.fontSize - Points.
 * @param {number[]} params.columnWidths - EMU.
 * @param {number} params.rowHeight - EMU.
 */
export function tableFrame({ id, rect, table, lang, styles, fontSize, columnWidths, rowHeight }) {
  const sz = Math.round(fontSize * 100);
  const mark = highlighted(table);
  const markTone = styles.hues[Object.keys(styles.hues)[0]] || styles.light;
  const solid = hex => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
  const none = side => `<a:${side} w="0"><a:noFill/></a:${side}>`;
  const rule = side =>
    `<a:${side} w="6350" cap="flat" cmpd="sng" algn="ctr">${solid('D9D9D9')}<a:prstDash val="solid"/></a:${side}>`;
  const borders = `${none('lnL')}${none('lnR')}${none('lnT')}${rule('lnB')}`;
  // First columns of names are bold; a first column of numbers is data like the others.
  const names =
    table.header.length > 1 && !table.rows.every(row => /^[\d\s.,%€$+-]*$/.test(row[0]));
  const cell = (text, column, row) => {
    const header = row < 0;
    const marked = !header && (row === mark.row || column === mark.column);
    const align = TABLE_ALIGN.get(table.align?.[column]) || 'l';
    const tone = header
      ? column === mark.column
        ? styles.accent
        : styles.dark
      : marked
        ? markTone
        : { fill: row % 2 ? styles.light.fill : 'FFFFFF', text: styles.light.text };
    const runs = inlineRuns(new Lexer({ gfm: true }).inlineTokens(String(text ?? '')));
    const body = paragraphsXml([{ runs: runs.length ? runs : [{ text: '' }] }], {
      lang,
      bullets: false,
      align,
      rPr: {
        sz,
        bold: header || (names && column === 0) || row === mark.row,
        fill: solid(tone.text)
      }
    });
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${body}</a:txBody><a:tcPr marL="109728" marR="109728" marT="45720" marB="45720" anchor="ctr">${borders}${solid(tone.fill)}</a:tcPr></a:tc>`;
  };
  const rows = [table.header, ...table.rows].map(
    (row, r) =>
      `<a:tr h="${rowHeight}">${table.header.map((_, c) => cell(row[c], c, r - 1)).join('')}</a:tr>`
  );
  const width = columnWidths.reduce((a, b) => a + b, 0);
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${width}" cy="${rowHeight * rows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${columnWidths.map(w => `<a:gridCol w="${w}"/>`).join('')}</a:tblGrid>${rows.join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** Fill and text a metric card falls back to when the template's own colours do not suit it. */
const METRIC_FALLBACK_FILL = 'F2F2F2';
const METRIC_FALLBACK_TEXT = '262626';
const ACCENT_ROLES = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];

/**
 * How a metric card looks in a template: a light neutral card (the theme's
 * `lt2`) with the theme's dark text colour (`dk2`) and a rule in the first
 * accent that is a real colour, so a template whose `accent1` is grey still
 * gets a colourful highlight. The card never follows the template's `tx1` or
 * `bg1`, which a template can map to white or black.
 *
 * @param {Object<string, string>} [colors] - The theme's colours by role (`dk2`, `lt2`, `accent1` …).
 * @returns {{ fill: string, text: string, accent: string, valueFill: string }}
 */
export function metricCardStyle(colors = {}) {
  const lt2 = cleanHex(colors.lt2);
  const light = lt2 && luminance(lt2) > 0.8 ? lt2 : METRIC_FALLBACK_FILL;
  // A white card would not show on a white slide.
  const fill = luminance(light) > 0.95 ? toneStyles(colors).light.fill : light;
  const dk2 = cleanHex(colors.dk2);
  const text = dk2 && contrast(dk2, fill) >= 4.5 ? dk2 : METRIC_FALLBACK_TEXT;
  const role = ACCENT_ROLES.find(name => isColourfulAccent(colors[name])) || 'accent1';
  const accentHex = cleanHex(colors[role]);
  const readable = accentHex && contrast(accentHex, fill) >= 4.5;
  return {
    fill,
    text,
    accent: role,
    valueFill: readable ? `<a:schemeClr val="${role}"/>` : `<a:srgbClr val="${text}"/>`
  };
}

/**
 * Row of 1–4 KPI / big-number callout cards. Each card is a group of a light
 * neutral card and a rule across its top in the template's highlight colour
 * (see {@link metricCardStyle}); the value takes that colour too when it is
 * readable on the card (4.5:1), else the text colour.
 *
 * @param {Object} params
 * @param {() => number} params.nextId
 * @param {{ x: number, y: number, cx: number, cy: number }} params.rect
 * @param {Array<{ value: string, label: string, note?: string }>} params.metrics
 * @param {string} params.lang
 * @param {Object<string, string>} [params.colors] - The template's theme colours by role.
 * @returns {string[]} One group shape per metric.
 */
/**
 * A metric value kept on one line: no break after a leading sign ("−28 %") or before a unit.
 */
export function unbreakable(value) {
  return String(value)
    .replace(/^([-+−–±≈~<>])\s?/, '$1\u2060')
    .replace(/(\d)\s+(?=\S{1,4}$)/, '$1\u00a0');
}

/** The narrowest metric card; cards that would be narrower are stacked. */
const MIN_METRIC_WIDTH = Math.round(1.5 * EMU_PER_INCH);

/** The colours of one metric card: of the template's highlight, or of its own `tone`. */
function metricColours(metric, style, tones) {
  const name = toneName(metric.tone);
  if (!name || name === 'light') {
    const accent = `<a:schemeClr val="${style.accent}"/>`;
    return { fill: style.fill, text: style.text, value: style.valueFill, rule: accent };
  }
  const tone = styleOf(tones, name);
  return {
    fill: tone.fill,
    text: tone.text,
    value: `<a:srgbClr val="${tone.label}"/>`,
    rule: tone.rule ? `<a:srgbClr val="${tone.rule}"/>` : null
  };
}

export function metricCards({ nextId, rect, metrics, lang, colors, stretch = false }) {
  const count = metrics.length;
  if (!count) return [];
  const gap = Math.round((rect.cx < 5 * EMU_PER_INCH ? 0.16 : 0.22) * EMU_PER_INCH);
  // Side by side, or stacked in a narrow column that is tall enough for them.
  const stacked =
    count > 1 &&
    (rect.cx - gap * (count - 1)) / count < MIN_METRIC_WIDTH &&
    (rect.cy - gap * (count - 1)) / count >= 0.7 * EMU_PER_INCH;
  const cardWidth = stacked
    ? rect.cx
    : Math.max(1, Math.floor((rect.cx - gap * (count - 1)) / count));
  const room = stacked ? (rect.cy - gap * (count - 1)) / count : rect.cy;
  // Metrics alone on a slide get taller cards: they are the slide's message.
  const cap = Math.round((rect.cy > 2.6 * EMU_PER_INCH ? 3 : 2.2) * EMU_PER_INCH);
  const cardHeight = Math.round(stretch || stacked ? room : Math.min(room, cap));
  const used = stacked ? cardHeight * count + gap * (count - 1) : cardHeight;
  const cardY = Math.round(rect.y + Math.max(0, (rect.cy - used) / 2));
  const compact = cardHeight < Math.round(1.4 * EMU_PER_INCH);
  // The value is the number to remember: as large as the card's width (by its length) and
  // height allow, between 24 and 80 pt.
  const longest = Math.max(1, ...metrics.map(metric => String(metric.value).length));
  const byWidth = ((cardWidth - 2 * 137160) / EMU_PER_INCH) * (130 / longest);
  const byHeight = (cardHeight / EMU_PER_INCH) * 72 * (compact ? 0.34 : 0.42);
  const valSz = Math.round(Math.max(22, Math.min(80, byWidth, byHeight))) * 100;
  const labelSz = compact ? 1200 : 1400;
  const noteSz = 1100;
  const safeLang = xmlEscape(lang);
  const style = metricCardStyle(colors);
  const tones = toneStyles(colors);

  return metrics.map((metric, idx) => {
    const groupId = nextId();
    const cardId = nextId();
    const ruleId = nextId();
    const x = Math.round(stacked ? rect.x : rect.x + idx * (cardWidth + gap));
    const y = stacked ? cardY + idx * (cardHeight + gap) : cardY;
    const colours = metricColours(metric, style, tones);
    const textFill = `<a:solidFill><a:srgbClr val="${colours.text}"/></a:solidFill>`;
    const valPara = `<a:p><a:pPr algn="l"><a:spcAft><a:spcPts val="${compact ? 100 : 300}"/></a:spcAft><a:buNone/></a:pPr><a:r><a:rPr lang="${safeLang}" sz="${valSz}" b="1" dirty="0"><a:solidFill>${colours.value}</a:solidFill></a:rPr><a:t>${xmlEscape(unbreakable(metric.value))}</a:t></a:r><a:endParaRPr lang="${safeLang}" dirty="0"/></a:p>`;
    const labelPara = `<a:p><a:pPr algn="l"><a:buNone/></a:pPr><a:r><a:rPr lang="${safeLang}" sz="${labelSz}" b="1" dirty="0">${textFill}</a:rPr><a:t>${xmlEscape(metric.label)}</a:t></a:r><a:endParaRPr lang="${safeLang}" dirty="0"/></a:p>`;
    const notePara = metric.note
      ? `<a:p><a:pPr algn="l"><a:spcBef><a:spcPts val="200"/></a:spcBef><a:buNone/></a:pPr><a:r><a:rPr lang="${safeLang}" sz="${noteSz}" dirty="0">${textFill}</a:rPr><a:t>${xmlEscape(metric.note)}</a:t></a:r><a:endParaRPr lang="${safeLang}" dirty="0"/></a:p>`
      : '';
    const frame = `<a:off x="${x}" y="${y}"/><a:ext cx="${cardWidth}" cy="${cardHeight}"/>`;
    const inset = compact ? 91440 : 137160;
    const card = `<p:sp><p:nvSpPr><p:cNvPr id="${cardId}" name="Metric ${cardId}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm>${frame}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${colours.fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="137160" tIns="${inset}" rIns="137160" bIns="${Math.min(inset, 91440)}" rtlCol="0" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/>${valPara}${labelPara}${notePara}</p:txBody></p:sp>`;
    // The rule runs across the top of cards side by side, and down the left of stacked ones.
    const ruleSize = stacked
      ? `cx="${RULE}" cy="${cardHeight}"`
      : `cx="${cardWidth}" cy="${Math.min(cardHeight, RULE)}"`;
    const rule = colours.rule
      ? `<p:sp><p:nvSpPr><p:cNvPr id="${ruleId}" name="Metric rule ${ruleId}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext ${ruleSize}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill>${colours.rule}</a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr rtlCol="0" anchor="ctr"/><a:lstStyle/><a:p><a:endParaRPr lang="${safeLang}" dirty="0"/></a:p></p:txBody></p:sp>`
      : '';
    return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${groupId}" name="Metric card ${groupId}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>${frame}<a:chOff x="${x}" y="${y}"/><a:chExt cx="${cardWidth}" cy="${cardHeight}"/></a:xfrm></p:grpSpPr>${card}${rule}</p:grpSp>`;
  });
}

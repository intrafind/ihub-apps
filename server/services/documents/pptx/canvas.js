// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { xmlEscape } from '../ooxml/opcPackage.js';
import { checkImageDataUri, imagePixelSize } from '../pdf/validators.js';
import { colorFill, iconName, iconShape, similarIcons } from './icons.js';
import {
  EMU_PER_INCH,
  EMU_PER_POINT,
  cleanHex,
  contrast,
  markdownToSlideText,
  paragraphsXml,
  pictureShape,
  wrappedLines
} from './pptxXml.js';
import { TONES, styleOf, toneName } from '../../../../shared/slideTones.js';

/**
 * The free canvas of a generated slide: shapes the model places itself
 * (`shapes`), and the diagrams built from them (`matrix`, `timeline`,
 * `funnel`, `agenda`, `quote`).
 *
 * Positions are shares of the area the shapes stand in (0–100 % of the
 * content area, or of the whole slide with `"area": "slide"`), so a shape
 * cannot land off the slide whatever the template's size. Every shape is a
 * native PowerPoint shape: any of the common preset shapes, lines and arrows,
 * text boxes, icons (`icons.js`) and pictures. Colours are the template's
 * (a tone or a theme colour) unless the model gives a hex value.
 *
 * What does not fit is reported: a shape moved back inside its area, text
 * longer than its shape, two texts on top of each other.
 */

/** Most shapes on one slide; more are cut, with a warning. */
export const MAX_SHAPES = 80;
const MAX_SHAPE_TEXT = 1200;

/** Friendly names of shapes → the OOXML preset geometry. */
const SHAPE_ALIASES = {
  rect: 'rect',
  rectangle: 'rect',
  box: 'rect',
  roundrect: 'roundRect',
  'rounded-rect': 'roundRect',
  rounded: 'roundRect',
  pill: 'roundRect',
  ellipse: 'ellipse',
  circle: 'ellipse',
  oval: 'ellipse',
  triangle: 'triangle',
  diamond: 'diamond',
  hexagon: 'hexagon',
  octagon: 'octagon',
  pentagon: 'homePlate',
  homeplate: 'homePlate',
  chevron: 'chevron',
  arrow: 'rightArrow',
  rightarrow: 'rightArrow',
  leftarrow: 'leftArrow',
  uparrow: 'upArrow',
  downarrow: 'downArrow',
  leftrightarrow: 'leftRightArrow',
  updownarrow: 'upDownArrow',
  curvedarrow: 'curvedRightArrow',
  circulararrow: 'circularArrow',
  star: 'star5',
  star5: 'star5',
  parallelogram: 'parallelogram',
  trapezoid: 'trapezoid',
  donut: 'donut',
  ring: 'donut',
  blockarc: 'blockArc',
  arc: 'arc',
  pie: 'pie',
  plaque: 'plaque',
  cloud: 'cloud',
  can: 'can',
  cylinder: 'can',
  cube: 'cube',
  callout: 'wedgeRoundRectCallout',
  speech: 'wedgeRoundRectCallout',
  bracket: 'bracketPair',
  brace: 'leftBrace',
  'snip-rect': 'snip1Rect',
  plus: 'mathPlus',
  check: 'flowChartDecision',
  process: 'flowChartProcess',
  decision: 'flowChartDecision',
  document: 'flowChartDocument',
  database: 'flowChartMagneticDisk',
  tab: 'round2SameRect',
  teardrop: 'teardrop',
  frame: 'frame'
};

/** The kinds a shape can be besides the preset geometries. */
const SPECIAL = new Set(['line', 'text', 'icon', 'image']);

const ALIGN = { left: 'l', center: 'ctr', centre: 'ctr', right: 'r', justify: 'just' };
const VALIGN = { top: 't', middle: 'ctr', center: 'ctr', centre: 'ctr', bottom: 'b' };
const DASH = { solid: 'solid', dash: 'dash', dashed: 'dash', dot: 'sysDot', dotted: 'sysDot' };
const THEME_ROLES = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
const THEME_COLOURS = new Set([...THEME_ROLES, 'dk1', 'dk2', 'lt1', 'lt2']);

const num = (value, fallback) => {
  const n = typeof value === 'string' ? Number.parseFloat(value) : value;
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const clean = (value, max) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, max) : '';

/**
 * A colour from the model: a tone (`light`, `dark`, `accent`), a colour name
 * (`green`; `green-light` is its pale tint), a theme colour
 * (`accent1`…`accent6`, `dk1`, `dk2`, `lt1`, `lt2`), `white`, `black`, `none`,
 * or a hex value. Unknown values are `undefined`.
 */
function colourOf(value) {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  const lower = v.toLowerCase();
  if (TONES.includes(lower)) return { tone: lower };
  if (THEME_COLOURS.has(lower)) return { scheme: lower };
  if (lower === 'none' || lower === 'transparent') return { none: true };
  if (lower === 'white') return { hex: 'FFFFFF' };
  if (lower === 'black') return { hex: '000000' };
  if (lower === 'text') return { scheme: 'dk1' };
  if (lower === 'muted') return { muted: true };
  const pale = /^(?:light-(.+)|(.+)-light)$/.exec(lower);
  const hue = toneName(pale ? pale[1] || pale[2] : lower);
  if (hue && !TONES.includes(hue)) return { hue, pale: Boolean(pale) };
  const hex = cleanHex(v);
  return hex ? { hex } : undefined;
}

/**
 * Check and normalise the shapes of a slide.
 *
 * @param {unknown} value - The slide's `shapes`.
 * @param {(message: string) => void} warn
 * @returns {Array<Object>|null}
 */
export function sanitizeShapes(value, warn) {
  if (!Array.isArray(value)) return null;
  if (value.length > MAX_SHAPES) warn(`only the first ${MAX_SHAPES} shapes were kept`);
  const out = [];
  value.slice(0, MAX_SHAPES).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const n = index + 1;
    const requested = String(
      raw.type ?? raw.shape ?? (raw.icon ? 'icon' : raw.text ? 'text' : 'rect')
    );
    const key = requested.replace(/[\s_]/g, '').toLowerCase();
    let kind = SPECIAL.has(key) ? key : ownValue(SHAPE_ALIASES, key);
    if (!kind && /^[a-zA-Z0-9]{2,40}$/.test(requested) && PRESETS.has(requested)) kind = requested;
    if (!kind) {
      warn(
        `shape ${n}: "${requested.slice(0, 30)}" is not a shape type and was drawn as a rectangle. Types: rect, roundRect, ellipse, triangle, diamond, hexagon, chevron, pentagon, arrow, star, line, text, icon, image (or another PowerPoint preset name)`
      );
      kind = 'rect';
    }
    const shape = {
      n,
      kind,
      area: raw.area === 'slide' ? 'slide' : 'content',
      x: num(raw.x, 0),
      y: num(raw.y, 0),
      w: num(raw.w ?? raw.width, kind === 'line' ? 0 : 20),
      h: num(raw.h ?? raw.height, kind === 'line' ? 0 : 10),
      rotation: clamp(num(raw.rotation ?? raw.rotate, 0), -360, 360),
      fill: colourOf(raw.fill),
      line: colourOf(raw.line ?? raw.outline ?? raw.border),
      lineWidth: clamp(num(raw.lineWidth ?? raw.strokeWidth, 0), 0, 20),
      dash: ownValue(DASH, String(raw.dash ?? '').toLowerCase()),
      color: colourOf(raw.color ?? raw.textColor),
      text: clean(raw.text, MAX_SHAPE_TEXT),
      size: clamp(num(raw.size ?? raw.fontSize, 0), 0, 120),
      bold: raw.bold === true,
      italic: raw.italic === true,
      align: ownValue(ALIGN, String(raw.align ?? '').toLowerCase()),
      valign: ownValue(VALIGN, String(raw.valign ?? raw.verticalAlign ?? '').toLowerCase()),
      name: clean(raw.name, 80)
    };
    if (raw.fill !== undefined && !shape.fill) warn(`shape ${n}: "fill" is not a colour; left out`);
    if (kind === 'line') {
      shape.x2 = num(raw.x2, shape.x + shape.w);
      shape.y2 = num(raw.y2, shape.y + shape.h);
      const arrow = String(raw.arrow ?? raw.arrows ?? 'none').toLowerCase();
      shape.arrow = ['start', 'end', 'both'].includes(arrow) ? arrow : 'none';
    }
    if (kind === 'icon') {
      shape.icon = iconName(raw.icon ?? raw.name);
      if (!shape.icon) {
        const similar = similarIcons(String(raw.icon ?? raw.name ?? ''));
        warn(
          `shape ${n}: "${clean(raw.icon ?? raw.name, 40)}" is not an icon and was left out${similar.length ? `. Similar: ${similar.join(', ')}` : ''}`
        );
        return;
      }
    }
    if (kind === 'image') {
      const src =
        typeof raw.image === 'string' ? raw.image : raw.data || raw.src || raw.image?.data;
      const check = checkImageDataUri(src);
      if (!check.ok) {
        warn(`shape ${n}: the image was left out (${check.reason})`);
        return;
      }
      shape.image = {
        dataUri: check.dataUri,
        bytes: check.bytes,
        pixels: imagePixelSize(check.dataUri) || { width: 800, height: 600 },
        cover: raw.fit === 'cover'
      };
      shape.description = clean(raw.alt ?? raw.caption, 300);
    }
    out.push(shape);
  });
  return out.length ? out : null;
}

/**
 * The OOXML preset geometries a shape may name directly (ST_ShapeType, the
 * ones that make sense on a slide).
 */
const PRESETS = new Set([
  ...Object.values(SHAPE_ALIASES),
  'round1Rect',
  'round2DiagRect',
  'snip2SameRect',
  'snipRoundRect',
  'rtTriangle',
  'heptagon',
  'decagon',
  'dodecagon',
  'star4',
  'star6',
  'star8',
  'star12',
  'chord',
  'halfFrame',
  'corner',
  'diagStripe',
  'smileyFace',
  'noSmoking',
  'lightningBolt',
  'sun',
  'moon',
  'heart',
  'notchedRightArrow',
  'stripedRightArrow',
  'bentArrow',
  'uturnArrow',
  'bentUpArrow',
  'curvedLeftArrow',
  'curvedUpArrow',
  'curvedDownArrow',
  'quadArrow',
  'leftRightUpArrow',
  'rightArrowCallout',
  'leftArrowCallout',
  'downArrowCallout',
  'upArrowCallout',
  'wedgeRectCallout',
  'wedgeEllipseCallout',
  'cloudCallout',
  'leftBracket',
  'rightBracket',
  'rightBrace',
  'bracePair',
  'flowChartTerminator',
  'flowChartInputOutput',
  'flowChartPredefinedProcess',
  'flowChartManualInput',
  'flowChartConnector',
  'flowChartPreparation',
  'flowChartMerge',
  'flowChartExtract',
  'flowChartMultidocument',
  'mathMinus',
  'mathMultiply',
  'mathDivide',
  'mathEqual',
  'ribbon',
  'ribbon2',
  'wave',
  'doubleWave',
  'foldedCorner',
  'bevel',
  'plus',
  'funnel',
  'gear6',
  'gear9',
  'pieWedge',
  'squareTabs'
]);

// --- Placement -----------------------------------------------------------------

/**
 * Shapes with their rectangle in EMU, from their shares of the area (or of the
 * slide). A shape that reaches beyond its area is moved back inside.
 *
 * @param {Array<Object>} shapes - From {@link sanitizeShapes}.
 * @param {{ x: number, y: number, cx: number, cy: number }} area - EMU.
 * @param {{ cx: number, cy: number }} slideSize
 * @param {(message: string) => void} warn
 * @returns {Array<Object>}
 */
export function placeShapes(shapes, area, slideSize, warn) {
  const slide = { x: 0, y: 0, cx: slideSize.cx, cy: slideSize.cy };
  const moved = [];
  const placed = shapes.map((shape, index) => {
    const frame = shape.area === 'slide' ? slide : area;
    const at = (share, axis) =>
      axis === 'x' ? frame.x + (frame.cx * share) / 100 : frame.y + (frame.cy * share) / 100;
    if (shape.kind === 'line') {
      const pts = [shape.x, shape.y, shape.x2, shape.y2].map(v => clamp(v, 0, 100));
      if (pts.some((v, i) => Math.abs(v - [shape.x, shape.y, shape.x2, shape.y2][i]) > 0.5)) {
        moved.push(shape.n ?? index + 1);
      }
      return {
        ...shape,
        from: { x: at(pts[0], 'x'), y: at(pts[1], 'y') },
        to: { x: at(pts[2], 'x'), y: at(pts[3], 'y') }
      };
    }
    const w = clamp(shape.w, 0.5, 100);
    const h = clamp(shape.h, 0.5, 100);
    const x = clamp(shape.x, 0, 100 - w);
    const y = clamp(shape.y, 0, 100 - h);
    if (
      Math.abs(x - shape.x) > 0.5 ||
      Math.abs(y - shape.y) > 0.5 ||
      Math.abs(w - shape.w) > 0.5 ||
      Math.abs(h - shape.h) > 0.5
    ) {
      moved.push(shape.n ?? index + 1);
    }
    return {
      ...shape,
      rect: {
        x: at(x, 'x'),
        y: at(y, 'y'),
        cx: (frame.cx * w) / 100,
        cy: (frame.cy * h) / 100
      }
    };
  });
  if (moved.length) {
    warn(
      `shape${moved.length > 1 ? 's' : ''} ${moved.join(', ')} reached beyond ${moved.length > 1 ? 'their' : 'its'} area and ${moved.length > 1 ? 'were' : 'was'} moved inside. x, y, w and h are percentages (0–100) of the content area, or of the slide with "area": "slide"`
    );
  }
  return placed;
}

// --- Drawing -------------------------------------------------------------------

/** Text sizes (pt) when a shape gives none: plain text, text in a shape. */
const DEFAULT_TEXT_SIZE = 18;
const DEFAULT_SHAPE_TEXT_SIZE = 16;
const INSET = Math.round(0.08 * EMU_PER_INCH);

const solidHex = hex => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;

/**
 * A colour as fill XML and as the hex value it shows, for contrast.
 *
 * @param {Object|undefined} colour - From {@link colourOf}.
 * @param {Object} ctx - `styles`, `themeColors`.
 * @returns {{ xml: string, hex: string|null, textHex?: string }|null}
 */
function paint(colour, ctx) {
  if (!colour) return null;
  if (colour.none) return { xml: '<a:noFill/>', hex: null };
  if (colour.tone) {
    const style = styleOf(ctx.styles, colour.tone);
    return { xml: solidHex(style.fill), hex: style.fill, textHex: style.text };
  }
  if (colour.hue) {
    const style = styleOf(ctx.styles, colour.hue);
    return colour.pale
      ? { xml: solidHex(style.fill), hex: style.fill, textHex: style.text }
      : { xml: solidHex(style.rule || style.label), hex: style.rule || style.label };
  }
  if (colour.scheme) {
    return {
      xml: colorFill(`scheme:${colour.scheme}`),
      hex: cleanHex(ctx.themeColors?.[colour.scheme]) || null
    };
  }
  if (colour.muted) return { xml: solidHex(ctx.styles.muted), hex: ctx.styles.muted };
  return { xml: solidHex(colour.hex), hex: colour.hex };
}

/** A text colour readable on a fill: the fill's own text colour, else white or dark. */
function textOn(fill, ctx) {
  if (fill?.textHex) return fill.textHex;
  // On the slide itself: the colour of the template's other text.
  if (!fill?.hex) return ctx.styles?.muted || '262626';
  const dark = cleanHex(ctx.themeColors?.dk1) || '262626';
  return contrast('FFFFFF', fill.hex) >= contrast(dark, fill.hex) ? 'FFFFFF' : dark;
}

/** Estimated height (EMU) of paragraphs at a size in a box of an inner width. */
function textHeight(paragraphs, width, size) {
  const perLine = Math.max(1, width / (size * 0.5 * EMU_PER_POINT));
  return paragraphs.reduce(
    (sum, p) => sum + wrappedLines(p, perLine) * size * 1.2 * EMU_PER_POINT,
    0
  );
}

function xfrm(rect, rotation = 0, flips = '') {
  const rot = rotation ? ` rot="${Math.round(rotation * 60000)}"` : '';
  return `<a:xfrm${rot}${flips}><a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.max(1, Math.round(rect.cx))}" cy="${Math.max(1, Math.round(rect.cy))}"/></a:xfrm>`;
}

function lineXml(colour, widthPt, dash, ends = '') {
  if (colour?.none) return '<a:ln><a:noFill/></a:ln>';
  const fill = colour ? colour.xml : '';
  const w = widthPt ? ` w="${Math.round(widthPt * EMU_PER_POINT)}"` : '';
  return `<a:ln${w}>${fill}${dash ? `<a:prstDash val="${dash}"/>` : ''}${ends}</a:ln>`;
}

/** A value of a lookup table, only when the table itself holds the key (not `constructor`). */
function ownValue(table, key) {
  return Object.hasOwn(table, key) ? table[key] : null;
}

/**
 * How a warning names a shape: by its number in the model's `shapes` list, or
 * by its name when a diagram drew it (the model sent no such shape).
 */
function shapeLabel(shape, n) {
  if (shape.n) return `shape ${shape.n}`;
  return `"${shape.name || `shape ${n}`}"`;
}

/**
 * Draw placed shapes on a slide.
 *
 * @param {Array<Object>} shapes - From {@link placeShapes} or a diagram.
 * @param {Object} ctx - `nextId`, `styles`, `themeColors`, `lang`, `linkId`,
 *   `addImage(dataUri) => relId`, `warn(message)`.
 * @returns {string[]} Shape XML.
 */
export function drawShapes(shapes, ctx) {
  const out = [];
  const texts = [];
  linesBehindBoxes(shapes.map((shape, index) => ({ ...shape, n: shape.n ?? index + 1 }))).forEach(
    shape => {
      const { n } = shape;
      const id = ctx.nextId();
      const name = xmlEscape(shape.name || `Shape ${n}`);
      const label = shapeLabel(shape, n);
      if (shape.kind === 'line') {
        out.push(lineShape(shape, id, name, ctx));
        return;
      }
      if (shape.kind === 'icon') {
        const chosen = shape.color || shape.fill;
        const color = chosen?.scheme
          ? `scheme:${chosen.scheme}`
          : paint(chosen, ctx)?.hex || ctx.styles.rule;
        out.push(
          iconShape({ id, name: shape.icon, rect: shape.rect, color, rotation: shape.rotation })
        );
        return;
      }
      if (shape.kind === 'image') {
        out.push(imageShape(shape, id, ctx));
        return;
      }
      const isText = shape.kind === 'text';
      const fill = paint(shape.fill, ctx) || (isText ? null : paint({ tone: 'accent' }, ctx));
      const line = paint(shape.line, ctx);
      const geometry = isText ? 'rect' : shape.kind;
      const spPr = `<p:spPr>${xfrm(shape.rect, shape.rotation)}<a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>${fill ? fill.xml : '<a:noFill/>'}${line || shape.lineWidth ? lineXml(line, shape.lineWidth || 1, shape.dash) : '<a:ln><a:noFill/></a:ln>'}</p:spPr>`;
      let txBody = '';
      if (shape.text) {
        const size = shape.size || (isText ? DEFAULT_TEXT_SIZE : DEFAULT_SHAPE_TEXT_SIZE);
        const { paragraphs } = markdownToSlideText(shape.text);
        const textHex = paint(shape.color, ctx)?.hex || textOn(fill, ctx);
        const inset = isText ? 0 : INSET;
        const inner = { cx: shape.rect.cx - 2 * inset, cy: shape.rect.cy - 2 * inset };
        const needed = textHeight(paragraphs, inner.cx, size);
        let autofit = '<a:normAutofit/>';
        if (needed > inner.cy * 1.05) {
          const scale = Math.max(0.4, inner.cy / needed);
          autofit = `<a:normAutofit fontScale="${Math.max(40000, Math.floor((scale * 100000) / 2500) * 2500)}" lnSpcReduction="10000"/>`;
          if (scale < 0.85) {
            const perLine = Math.floor(inner.cx / (size * 0.5 * EMU_PER_POINT));
            const lines = Math.max(1, Math.floor(inner.cy / (size * 1.2 * EMU_PER_POINT)));
            ctx.warn(
              `the text of ${label} does not fit it at ${size} pt; about ${Math.max(5, Math.floor((perLine * lines) / 5) * 5)} characters fit. Shorten it, make the shape larger or the text smaller`
            );
          }
        }
        const body = paragraphsXml(paragraphs, {
          lang: ctx.lang,
          linkId: ctx.linkId,
          bullets: 'explicit',
          sizes: [size * 100],
          align: shape.align || (isText ? undefined : 'ctr'),
          rPr: {
            sz: size * 100,
            bold: shape.bold,
            fill: textHex ? solidHex(textHex) : ''
          }
        }).replace(/<a:rPr ([^>]*?)dirty="0">/g, (m, attrs) =>
          shape.italic && !attrs.includes('i="1"') ? `<a:rPr ${attrs}i="1" dirty="0">` : m
        );
        const anchor = shape.valign || (isText ? 't' : 'ctr');
        txBody = `<p:txBody><a:bodyPr wrap="square" lIns="${inset}" tIns="${inset}" rIns="${inset}" bIns="${inset}" rtlCol="0" anchor="${anchor}">${autofit}</a:bodyPr><a:lstStyle/>${body}</p:txBody>`;
        texts.push({ label, rect: shape.rect });
      }
      out.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${isText ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr>${spPr}${txBody}</p:sp>`
      );
    }
  );
  overlapWarnings(texts, ctx);
  return out;
}

/** The share of a line that runs inside a rectangle, sampled along the line. */
function shareInside({ from, to }, rect) {
  const steps = 40;
  let inside = 0;
  for (let i = 0; i <= steps; i += 1) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    if (x > rect.x && x < rect.x + rect.cx && y > rect.y && y < rect.y + rect.cy) inside += 1;
  }
  return inside / (steps + 1);
}

/**
 * The shapes in the order they are drawn: a line that runs into or through a
 * filled box with text goes behind that box, so it never crosses the text. A
 * line that lies within one box (a rule inside a panel) stays on top of it.
 */
function linesBehindBoxes(shapes) {
  const out = shapes.filter(shape => shape.kind !== 'line');
  for (const line of shapes.filter(shape => shape.kind === 'line')) {
    const over = out.findIndex(shape => {
      if (!shape.rect || !shape.text || shape.kind === 'text' || shape.fill?.none) return false;
      const share = shareInside(line, shape.rect);
      return share > 0 && share < 0.95;
    });
    const place = out.findIndex(shape => shape.n > line.n);
    const at = place < 0 ? out.length : place;
    out.splice(over < 0 ? at : Math.min(over, at), 0, line);
  }
  return out;
}

/** Warn about two texts that stand on top of each other. */
function overlapWarnings(texts, ctx) {
  const reported = [];
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      const a = texts[i].rect;
      const b = texts[j].rect;
      const w = Math.min(a.x + a.cx, b.x + b.cx) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.cy, b.y + b.cy) - Math.max(a.y, b.y);
      if (w <= 0 || h <= 0) continue;
      const smaller = Math.min(a.cx * a.cy, b.cx * b.cy);
      if ((w * h) / smaller > 0.25) reported.push(`${texts[i].label} and ${texts[j].label}`);
    }
  }
  if (reported.length) {
    ctx.warn(
      `the texts of ${reported.slice(0, 4).join('; ')} lie on top of each other. Move them apart`
    );
  }
}

function lineShape(shape, id, name, ctx) {
  const { from, to } = shape;
  const rect = {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    cx: Math.abs(to.x - from.x),
    cy: Math.abs(to.y - from.y)
  };
  const flips = `${to.x < from.x ? ' flipH="1"' : ''}${to.y < from.y ? ' flipV="1"' : ''}`;
  const colour = paint(shape.line || shape.color || shape.fill, ctx) || {
    xml: solidHex(ctx.styles.muted)
  };
  const head =
    shape.arrow === 'start' || shape.arrow === 'both' ? '<a:headEnd type="triangle"/>' : '';
  const tail =
    shape.arrow === 'end' || shape.arrow === 'both' ? '<a:tailEnd type="triangle"/>' : '';
  return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(rect, 0, flips)}<a:prstGeom prst="line"><a:avLst/></a:prstGeom>${lineXml(colour, shape.lineWidth || 1.5, shape.dash, head + tail)}</p:spPr></p:cxnSp>`;
}

function imageShape(shape, id, ctx) {
  const relId = ctx.addImage(shape.image.dataUri);
  const { width, height } = shape.image.pixels;
  const rect = shape.rect;
  if (shape.image.cover) {
    // Fill the rectangle, cropping what sticks out.
    const boxRatio = rect.cy / rect.cx;
    const ratio = height / width;
    let crop = '';
    if (ratio > boxRatio) {
      const cut = Math.round(((1 - boxRatio / ratio) / 2) * 100000);
      crop = `<a:srcRect t="${cut}" b="${cut}"/>`;
    } else if (ratio < boxRatio) {
      const cut = Math.round(((1 - ratio / boxRatio) / 2) * 100000);
      crop = `<a:srcRect l="${cut}" r="${cut}"/>`;
    }
    return pictureShape({
      id,
      name: `Picture ${id}`,
      rect: roundRect(rect),
      relId,
      description: shape.description
    }).replace('<a:stretch>', `${crop}<a:stretch>`);
  }
  let cx = rect.cx;
  let cy = (cx * height) / width;
  if (cy > rect.cy) {
    cy = rect.cy;
    cx = (cy * width) / height;
  }
  return pictureShape({
    id,
    name: `Picture ${id}`,
    rect: roundRect({ x: rect.x + (rect.cx - cx) / 2, y: rect.y + (rect.cy - cy) / 2, cx, cy }),
    relId,
    description: shape.description
  });
}

const roundRect = r => ({
  x: Math.round(r.x),
  y: Math.round(r.y),
  cx: Math.max(1, Math.round(r.cx)),
  cy: Math.max(1, Math.round(r.cy))
});

export { THEME_ROLES };

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { xmlEscape } from '../ooxml/opcPackage.js';
import { iconShape } from './icons.js';
import {
  EMU_PER_INCH,
  EMU_PER_POINT,
  cleanHex,
  contrast,
  isColourfulAccent,
  luminance,
  markdownToSlideText,
  paragraphsXml,
  wrappedLines
} from './pptxXml.js';

/**
 * Writers for the structured elements of a generated slide: cards, a row of
 * steps, callout boxes, a split bar and a source line. They give a deck the
 * structure a designed slide has (three cards side by side, a highlighted
 * step, a dark quote box) instead of one more list of bullets.
 *
 * Every element is drawn in the template's colours, never in colours of the
 * model's choosing: a **tone** says which of three the box takes.
 *
 * - `light`: a light neutral fill with a rule in the highlight colour.
 * - `dark`: the theme's dark text colour (`dk2`) as fill, white text.
 * - `accent`: the template's highlight colour (its first accent that is a real
 *   colour, not a grey) as fill.
 *
 * Text sizes are fixed steps that shrink together until the text fits; text
 * that does not fit at the smallest step is shrunk by PowerPoint and reported.
 */

export const TONES = Object.freeze(['light', 'dark', 'accent']);

const LIGHT_FALLBACK = 'F2F2F2';
const DARK_FALLBACK = '262626';
const TEXT_FALLBACK = '262626';
const ACCENT_ROLES = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];

/** The smallest share of their size texts in a box shrink to before the box is reported. */
const MIN_SCALE = 0.7;

/** Mix a hex colour with white: `share` of the colour, the rest white. */
function tint(hex, share) {
  return [0, 2, 4]
    .map(i => {
      const channel = Number.parseInt(hex.slice(i, i + 2), 16);
      return Math.round(channel * share + 255 * (1 - share))
        .toString(16)
        .padStart(2, '0');
    })
    .join('')
    .toUpperCase();
}

const readableOn = (fill, preferred, fallback) =>
  preferred && contrast(preferred, fill) >= 4.5 ? preferred : fallback;

/**
 * The fills and text colours of the three tones in a template.
 *
 * @param {Object<string, string>} [colors] - The theme's colours by role.
 * @returns {{ light: Object, dark: Object, accent: Object, rule: string, kicker: string, muted: string }}
 *   Each tone: `fill`, `text`, `label` (hex, no `#`).
 */
export function toneStyles(colors = {}) {
  const dk2 = cleanHex(colors.dk2) || cleanHex(colors.dk1) || DARK_FALLBACK;
  const lt2 = cleanHex(colors.lt2);
  const role = ACCENT_ROLES.find(name => isColourfulAccent(colors[name]));
  const highlight = (role && cleanHex(colors[role])) || cleanHex(colors.accent1) || '1E3A8A';
  // A light tone the eye can see on a white slide: the theme's own light colour
  // when it is a tint, else the dark colour faded almost to white.
  const lightFill =
    lt2 && luminance(lt2) > 0.75 && luminance(lt2) < 0.95
      ? lt2
      : luminance(dk2) < 0.5
        ? tint(dk2, 0.09)
        : LIGHT_FALLBACK;
  const lightText = readableOn(lightFill, dk2, TEXT_FALLBACK);
  const darkFill = luminance(dk2) < 0.2 ? dk2 : DARK_FALLBACK;
  // White, else the dark text colour, else black: a mid grey fill (accent 1 at
  // 777777) has neither white nor the dark text colour at 4.5:1, but black.
  const onColour = fill =>
    ['FFFFFF', TEXT_FALLBACK].find(text => contrast(text, fill) >= 4.5) || '000000';
  return {
    light: {
      fill: lightFill,
      text: lightText,
      label: readableOn(lightFill, highlight, lightText)
    },
    dark: { fill: darkFill, text: onColour(darkFill), label: onColour(darkFill) },
    accent: { fill: highlight, text: onColour(highlight), label: onColour(highlight) },
    rule: highlight,
    // A label on the slide itself (a kicker without a placeholder): the highlight, if readable on white.
    kicker: readableOn('FFFFFF', highlight, readableOn('FFFFFF', dk2, TEXT_FALLBACK)),
    muted: readableOn('FFFFFF', dk2, TEXT_FALLBACK)
  };
}

// --- Text ------------------------------------------------------------------------

const solid = hex => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;

/**
 * The parts of a box's text, top to bottom: `number`, `label`, `title`, `text`
 * (Markdown), each with its base size in hundredths of a point.
 */
const PART_SIZES = { number: 3200, label: 1100, title: 1600, text: 1300 };

/** The height an icon takes at the top of a box, with the gap under it (EMU). */
const ICON_BAND = Math.round(0.5 * EMU_PER_INCH);
const ICON_SIZE = Math.round(0.36 * EMU_PER_INCH);

function partsOf(item) {
  const parts = [];
  if (item.icon) parts.push({ key: 'icon', paragraphs: [] });
  for (const key of ['number', 'label', 'title']) {
    if (item[key]) parts.push({ key, paragraphs: [{ runs: [{ text: item[key] }] }] });
  }
  if (item.text) {
    const { paragraphs } = markdownToSlideText(item.text);
    if (paragraphs.length) parts.push({ key: 'text', paragraphs });
  }
  return parts;
}

/** Estimated height (EMU) of the parts at a scale, in a box of the given inner width. */
function heightOf(parts, width, scale) {
  let height = 0;
  for (const { key, paragraphs } of parts) {
    if (key === 'icon') {
      height += ICON_BAND;
      continue;
    }
    const size = (PART_SIZES[key] * scale) / 100;
    for (const paragraph of paragraphs) {
      const indent = paragraph.list ? 0.25 * EMU_PER_INCH : 0;
      // Bold and capital text is wider than average body text.
      const factor = key === 'text' ? 0.5 : 0.56;
      const perLine = Math.max(1, (width - indent) / (size * factor * EMU_PER_POINT));
      height +=
        wrappedLines(paragraph, perLine) * size * 1.2 * EMU_PER_POINT + size * 0.35 * EMU_PER_POINT;
    }
  }
  return height;
}

/** About how many characters of body text fit, for the warning. */
function capacityOf(parts, width, height) {
  const fixed = heightOf(
    parts.filter(p => p.key !== 'text'),
    width,
    MIN_SCALE
  );
  const size = (PART_SIZES.text * MIN_SCALE) / 100;
  const lines = Math.max(0, Math.floor((height - fixed) / (size * 1.55 * EMU_PER_POINT)));
  const perLine = Math.floor(width / (size * 0.5 * EMU_PER_POINT));
  return Math.max(0, Math.floor((lines * perLine) / 10) * 10);
}

/**
 * The scale the parts are written at, from 1 down to {@link MIN_SCALE}, and the
 * `a:bodyPr` autofit for text that does not fit even then.
 */
function fit(parts, inner, onOverflow, start = 1) {
  for (let scale = start; scale >= MIN_SCALE - 1e-9; scale -= 0.05) {
    if (heightOf(parts, inner.cx, scale) <= inner.cy) return { scale, autofit: '<a:normAutofit/>' };
  }
  const needed = heightOf(parts, inner.cx, MIN_SCALE);
  const extra = Math.max(0.4, inner.cy / needed);
  onOverflow?.(capacityOf(parts, inner.cx, inner.cy));
  const fontScale = Math.max(40000, Math.floor((extra * 100000) / 2500) * 2500);
  return {
    scale: MIN_SCALE,
    autofit: `<a:normAutofit fontScale="${fontScale}" lnSpcReduction="10000"/>`
  };
}

function partsXml(parts, colours, scale, { lang, linkId, align }) {
  return parts
    .filter(({ key }) => key !== 'icon')
    .map(({ key, paragraphs }) => {
      const sz = Math.round((PART_SIZES[key] * scale) / 100) * 100;
      const colour = key === 'label' || key === 'number' ? colours.label : colours.text;
      const xml = paragraphsXml(paragraphs, {
        lang,
        linkId,
        bullets: key === 'text' ? 'explicit' : false,
        sizes: [sz],
        align,
        rPr: { sz, bold: key !== 'text', fill: solid(colour) }
      });
      // Space under the label, number and title.
      return key === 'text'
        ? xml
        : xml.replace(/<a:pPr([^>]*)>/g, '<a:pPr$1><a:spcAft><a:spcPts val="300"/></a:spcAft>');
    })
    .join('');
}

// --- Shapes ----------------------------------------------------------------------

const INSET = Math.round(0.14 * EMU_PER_INCH);
const RULE = 38100;
/** Boxes are at least this tall, so a row of short ones still reads as boxes. */
const MIN_BOX_HEIGHT = Math.round(0.9 * EMU_PER_INCH);

/**
 * How tall the tallest of some boxes of a width is with its text at full size:
 * boxes are as tall as their text, not as the room there is.
 *
 * @param {Array<Object>} items - Cards, steps or callouts.
 * @param {number} width - The width of one box (EMU).
 * @param {number} [scale] - Of the text sizes.
 * @returns {number} EMU.
 */
export function naturalHeight(items, width, scale = 1) {
  const inner = width - 2 * INSET;
  const tallest = Math.max(0, ...items.map(item => heightOf(partsOf(item), inner, scale)));
  return Math.max(MIN_BOX_HEIGHT, Math.round(tallest + 2 * INSET + 0.08 * EMU_PER_INCH));
}

function rectXml({
  id,
  name,
  rect,
  fill,
  line = '<a:ln><a:noFill/></a:ln>',
  body = '',
  bodyPr,
  topInset = INSET
}) {
  const txBody = body
    ? `<p:txBody><a:bodyPr wrap="square" lIns="${INSET}" tIns="${topInset}" rIns="${INSET}" bIns="${INSET}" rtlCol="0" anchor="t">${bodyPr || '<a:normAutofit/>'}</a:bodyPr><a:lstStyle/>${body}</p:txBody>`
    : '';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.max(1, Math.round(rect.cx))}" cy="${Math.max(1, Math.round(rect.cy))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? solid(fill) : '<a:noFill/>'}${line}</p:spPr>${txBody}</p:sp>`;
}

function groupXml(id, name, rect, children) {
  const frame = `<a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.round(rect.cx)}" cy="${Math.round(rect.cy)}"/>`;
  const child = `<a:chOff x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:chExt cx="${Math.round(rect.cx)}" cy="${Math.round(rect.cy)}"/>`;
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>${frame}${child}</a:xfrm></p:grpSpPr>${children.join('')}</p:grpSp>`;
}

/**
 * One box: a filled rectangle with its text, plus a rule across its top in the
 * highlight colour when it is light.
 */
function box(item, rect, { name, ctx, onOverflow, rule = true, scale: start = 1 }) {
  const tone = TONES.includes(item.tone) ? item.tone : 'light';
  const colours = ctx.styles[tone];
  const parts = partsOf(item);
  const inner = { cx: rect.cx - 2 * INSET, cy: rect.cy - 2 * INSET };
  const { scale, autofit } = fit(parts, inner, onOverflow, start);
  const groupId = ctx.nextId();
  const iconBand = item.icon ? ICON_BAND : 0;
  const shapes = [
    rectXml({
      id: ctx.nextId(),
      name,
      rect,
      fill: colours.fill,
      body: partsXml(parts, colours, scale, ctx),
      bodyPr: autofit,
      topInset: INSET + iconBand
    })
  ];
  if (item.icon) {
    // Below the rule of a light box, at the left of the text.
    const top = rect.y + INSET + (tone === 'light' && rule ? RULE : 0);
    shapes.push(
      iconShape({
        id: ctx.nextId(),
        name: item.icon,
        rect: { x: rect.x + INSET, y: top, cx: ICON_SIZE, cy: ICON_SIZE },
        color: colours.label
      })
    );
  }
  if (tone === 'light' && rule) {
    shapes.push(
      rectXml({
        id: ctx.nextId(),
        name: `${name} rule`,
        rect: { x: rect.x, y: rect.y, cx: rect.cx, cy: Math.min(rect.cy, RULE) }, // prettier-ignore
        fill: ctx.styles.rule
      })
    );
  }
  return groupXml(groupId, `${name} group`, rect, shapes);
}

const CARD_GAP = Math.round(0.2 * EMU_PER_INCH);
/** The text scales cards try, largest first, when there is room. */
const CARD_SCALES = [1.3, 1.2, 1.1, 1];
/** How tall a card or step grows to fill free room below it; text stays at its top. */
const MAX_FILL_HEIGHT = Math.round(3.4 * EMU_PER_INCH);

/**
 * How cards are arranged in a rectangle: up to four in a row, five or six in
 * two rows of three, one column when the rectangle is too narrow; every card
 * as tall as the one with the most text, at most the room there is.
 *
 * @returns {{ columns: number, rows: number, width: number, height: number, gap: number, columnGap: number, scale: number, used: number }}
 *   `gap`: between rows, `columnGap`: between columns; `scale`: of the text
 *   sizes; `used`: the height the cards take (EMU).
 */
export function cardGrid(cards, rect) {
  const count = cards.length;
  let columns = count <= 4 ? count : 3;
  if (count > 1 && (rect.cx - CARD_GAP * (columns - 1)) / columns < 1.9 * EMU_PER_INCH) {
    columns = 1;
  }
  const rows = Math.ceil(count / columns);
  // Gaps take at most a fifth of a short area, so stacked cards never get a
  // height of zero or less; their text then shrinks and is reported.
  const gap = rows > 1 ? Math.min(CARD_GAP, Math.floor(rect.cy / (5 * (rows - 1)))) : CARD_GAP;
  const width = (rect.cx - CARD_GAP * (columns - 1)) / columns;
  const room = Math.max(1, (rect.cy - gap * (rows - 1)) / rows);
  // Larger type for short texts when there is room for it, so a few words do not look lost.
  const scale = CARD_SCALES.find(step => naturalHeight(cards, width, step) <= room) || 1;
  // Cards take the free height (up to a cap), so a slide does not end halfway down.
  const height = Math.min(room, Math.max(naturalHeight(cards, width, scale), MAX_FILL_HEIGHT));
  return {
    columns,
    rows,
    width,
    height,
    gap,
    columnGap: CARD_GAP,
    scale,
    used: rows * height + gap * (rows - 1)
  };
}

/**
 * Cards side by side: up to four in a row, five or six in two rows of three;
 * stacked when the area is too narrow for them side by side (a column of a
 * two-column slide).
 *
 * @param {Object} params
 * @param {Array<{ number?: string, label?: string, title?: string, text?: string, tone?: string }>} params.cards
 * @param {Object} params.rect
 * @param {Object} params.ctx - `nextId`, `styles` ({@link toneStyles}), `lang`, `linkId`.
 * @param {(index: number, chars: number) => void} [params.onOverflow]
 * @returns {string[]} Shapes.
 */
export function cardShapes({ cards, rect, ctx, onOverflow }) {
  if (!cards.length) return [];
  const { columns, width, height, gap, columnGap, scale } = cardGrid(cards, rect);
  return cards.map((card, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return box(
      card,
      {
        x: rect.x + column * (width + columnGap),
        y: rect.y + row * (height + gap),
        cx: width,
        cy: height
      },
      {
        name: `Card ${index + 1}`,
        ctx,
        scale,
        onOverflow: chars => onOverflow?.(index, chars)
      }
    );
  });
}

/** The width of one of `count` steps in a row `width` wide. */
export function stepWidth(count, width) {
  return (width - Math.round(0.04 * EMU_PER_INCH) * (count - 1)) / count;
}

/**
 * A row of steps (a process, a timeline): boxes that touch, with a thin gap,
 * so they read as one strip; a step in the `accent` tone stands out.
 *
 * @returns {string[]} Shapes.
 */
export function stepShapes({ steps, rect, ctx, onOverflow }) {
  const count = steps.length;
  if (!count) return [];
  const gap = Math.round(0.04 * EMU_PER_INCH);
  const width = stepWidth(count, rect.cx);
  // The caller gives the row its height: what the text needs, or more when nothing is below.
  const height = rect.cy;
  return steps.map((step, index) =>
    box(
      step,
      { x: rect.x + index * (width + gap), y: rect.y, cx: width, cy: height },
      {
        name: `Step ${index + 1}`,
        ctx,
        rule: false,
        onOverflow: chars => onOverflow?.(index, chars)
      }
    )
  );
}

/**
 * Callout boxes (a key message, a quote, a result), stacked; each gets height
 * by how much text it has.
 *
 * @returns {string[]} Shapes.
 */
export function calloutShapes({ callouts, rect, ctx, onOverflow }) {
  const count = callouts.length;
  if (!count) return [];
  // As with cards: the gap takes at most a fifth of a short area.
  const gap = Math.min(Math.round(0.2 * EMU_PER_INCH), Math.floor(rect.cy / 5));
  const available = Math.max(count, rect.cy - gap * (count - 1));
  const needsAt = scale => callouts.map(callout => naturalHeight([callout], rect.cx, scale));
  const sum = list => list.reduce((a, b) => a + b, 0);
  const scale = CARD_SCALES.find(step => sum(needsAt(step)) <= available) || 1;
  const needs = needsAt(scale);
  const total = sum(needs);
  // Each box as tall as its text needs when they all fit, else a share of the room by its text.
  const heights = total <= available ? needs : needs.map(need => (available * need) / total);
  let y = rect.y;
  return callouts.map((callout, index) => {
    const shape = box(
      callout,
      { x: rect.x, y, cx: rect.cx, cy: heights[index] },
      {
        name: `Callout ${index + 1}`,
        ctx,
        scale,
        onOverflow: chars => onOverflow?.(index, chars)
      }
    );
    y += heights[index] + gap;
    return shape;
  });
}

/**
 * A bar split into parts by their shares (60 % planned, 40 % open), each part
 * with its value and label in one line.
 *
 * @param {Object} params
 * @param {Array<{ value?: string, label?: string, share: number, tone?: string }>} params.parts
 * @returns {string[]} Shapes.
 */
export function splitShapes({ parts, rect, ctx }) {
  // Shares relative to the largest, so that huge numbers cannot add up to Infinity.
  const largest = Math.max(0, ...parts.map(part => part.share));
  if (!parts.length || !(largest > 0)) return [];
  const total = parts.reduce((sum, part) => sum + part.share / largest, 0);
  const gap = Math.round(0.03 * EMU_PER_INCH);
  const usable = rect.cx - gap * (parts.length - 1);
  let x = rect.x;
  return parts.map((part, index) => {
    const tone = TONES.includes(part.tone) ? part.tone : 'light';
    const colours = ctx.styles[tone];
    const width = (usable * (part.share / largest)) / total;
    const runs = [];
    if (part.value) runs.push({ text: part.value, bold: true });
    if (part.label) runs.push({ text: `${part.value ? '  ' : ''}${part.label}` });
    // One line: smaller type for a narrow part.
    const chars = runs.reduce((n, r) => n + r.text.length, 0) || 1;
    const fits = size => chars * size * 0.55 * EMU_PER_POINT <= width - 2 * INSET;
    const size = [14, 13, 12, 11, 10].find(fits) || 10;
    const body = paragraphsXml([{ runs }], {
      lang: ctx.lang,
      bullets: false,
      rPr: { sz: size * 100, fill: solid(colours.text) }
    });
    const shape = rectXml({
      id: ctx.nextId(),
      name: `Split ${index + 1}`,
      rect: { x, y: rect.y, cx: width, cy: rect.cy },
      fill: colours.fill,
      body,
      bodyPr: '<a:normAutofit/>'
    }).replace('anchor="t"', 'anchor="ctr"');
    x += width + gap;
    return shape;
  });
}

const KICKER_SIZE = 12;

/** About how many characters of a kicker fit on its one line of a width (EMU). */
export function kickerCapacity(width) {
  return Math.floor(width / (KICKER_SIZE * 0.56 * EMU_PER_POINT));
}

/** A short label above the content (a kicker the layout has no placeholder for). */
export function kickerShape({ runs, rect, ctx }) {
  const body = paragraphsXml([{ runs }], {
    lang: ctx.lang,
    linkId: ctx.linkId,
    bullets: false,
    rPr: { sz: KICKER_SIZE * 100, bold: true, fill: solid(ctx.styles.kicker) }
  });
  return rectXml({ id: ctx.nextId(), name: 'Kicker', rect, body, bodyPr: '<a:normAutofit/>' })
    .replace(
      `lIns="${INSET}" tIns="${INSET}" rIns="${INSET}" bIns="${INSET}"`,
      'lIns="0" tIns="0" rIns="0" bIns="0"'
    )
    .replace('anchor="t"', 'anchor="b"');
}

/** A source or footnote line, small and muted. */
export function sourceShape({ text, rect, ctx }) {
  const body = paragraphsXml([{ runs: [{ text }] }], {
    lang: ctx.lang,
    bullets: false,
    rPr: { sz: 1000, fill: solid(ctx.styles.muted) }
  });
  return rectXml({ id: ctx.nextId(), name: 'Source', rect, body, bodyPr: '<a:normAutofit/>' })
    .replace(
      `lIns="${INSET}" tIns="${INSET}" rIns="${INSET}" bIns="${INSET}"`,
      'lIns="0" tIns="0" rIns="0" bIns="0"'
    )
    .replace('anchor="t"', 'anchor="b"');
}

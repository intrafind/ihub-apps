// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { xmlEscape } from '../ooxml/opcPackage.js';
import { iconShape } from './icons.js';
import {
  EMU_PER_INCH,
  EMU_PER_POINT,
  RULE,
  markdownToSlideText,
  paragraphsXml,
  textLength,
  wrappedLines
} from './pptxXml.js';
import { TONES, styleOf, toneStyles } from '../../../../shared/slideTones.js';

/**
 * Writers for the structured elements of a generated slide: cards, a row of
 * steps, callout boxes, a split bar and a source line. They give a deck the
 * structure a designed slide has (three cards side by side, a highlighted
 * step, a dark quote box) instead of one more list of bullets.
 *
 * Every element is drawn in the template's colours, never in colours of the
 * model's choosing: a **tone** says which the box takes (see
 * `shared/slideTones.js`, which iHub Slides in the browser uses as well).
 *
 * Text sizes are fixed steps that shrink together until the text fits; text
 * that does not fit at the smallest step is shrunk by PowerPoint and reported.
 */

export { TONES, toneStyles };

/** The smallest share of their size texts in a box shrink to before the box is reported. */
const MIN_SCALE = 0.75;
/** No text in a box is smaller than this (hundredths of a point). */
const MIN_SIZE = 1000;

// --- Text ------------------------------------------------------------------------

const solid = hex => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;

/**
 * The parts of a box's text, top to bottom: `number`, `label`, `title`, `text`
 * (Markdown), each with its base size in hundredths of a point.
 */
const PART_SIZES = { number: 3200, label: 1100, title: 1600, text: 1300 };

/** How far list text in a box is set in, and the space after an item (hundredths of a point). */
const LIST_INDENT = Math.round(0.19 * EMU_PER_INCH);
const LIST_SPACE = 300;

/** The height an icon takes at the top of a box, with the gap under it (EMU). */
const ICON_BAND = Math.round(0.5 * EMU_PER_INCH);
const ICON_SIZE = Math.round(0.36 * EMU_PER_INCH);
/** How far the text beside an icon is set in: the icon and the gap after it. */
const ICON_COLUMN = Math.round(0.48 * EMU_PER_INCH);

/**
 * Where the icon of a box stands: on a line of its own above the text (`top`),
 * beside the label and heading (`beside`), or in a column of its own, centred,
 * left of all the text (`side`, for wide and low boxes). In a box with a number
 * it stands across from the number, at the right (`corner`).
 */
const HEADER_KEYS = new Set(['number', 'label', 'title']);

/** Where the icon of a box stands, given where the icons of its row do. */
const iconPlace = (parts, icon) =>
  icon !== 'side' && parts.some(part => part.key === 'number') ? 'corner' : icon;

/** The width the text of a part has in a box, given where the icon stands. */
function partWidth(key, width, hasIcon, icon) {
  if (!hasIcon) return width;
  if (icon === 'side') return width - ICON_COLUMN;
  return icon === 'beside' && HEADER_KEYS.has(key) ? width - ICON_COLUMN : width;
}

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
function heightOf(parts, boxWidth, scale, place = 'top') {
  const icon = iconPlace(parts, place);
  let height = 0;
  const hasIcon = parts.some(part => part.key === 'icon');
  for (const { key, paragraphs } of parts) {
    if (key === 'icon') {
      if (icon === 'top') height += ICON_BAND;
      continue;
    }
    const width = partWidth(key, boxWidth, hasIcon, icon);
    const size = Math.max(MIN_SIZE, PART_SIZES[key] * scale) / 100;
    for (const paragraph of paragraphs) {
      const indent = paragraph.list ? LIST_INDENT : 0;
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
function fit(parts, inner, onOverflow, start = 1, icon = 'top') {
  for (let scale = start; scale >= MIN_SCALE - 1e-9; scale -= 0.05) {
    if (heightOf(parts, inner.cx, scale, icon) <= inner.cy)
      return { scale, autofit: '<a:normAutofit/>' };
  }
  const needed = heightOf(parts, inner.cx, MIN_SCALE, icon);
  const extra = Math.max(0.4, inner.cy / needed);
  onOverflow?.(capacityOf(parts, inner.cx, inner.cy));
  const fontScale = Math.max(40000, Math.floor((extra * 100000) / 2500) * 2500);
  return {
    scale: MIN_SCALE,
    autofit: `<a:normAutofit fontScale="${fontScale}" lnSpcReduction="10000"/>`
  };
}

function partsXml(parts, colours, scale, { lang, linkId, align }, icon = 'top') {
  const setIn = icon === 'beside' && parts.some(part => part.key === 'icon');
  return parts
    .filter(({ key }) => key !== 'icon')
    .map(({ key, paragraphs }) => {
      const sz = Math.max(MIN_SIZE, Math.round((PART_SIZES[key] * scale) / 100) * 100);
      const colour = key === 'label' || key === 'number' ? colours.label : colours.text;
      const xml = paragraphsXml(paragraphs, {
        lang,
        linkId,
        bullets: key === 'text' ? 'explicit' : false,
        sizes: [sz],
        listIndent: LIST_INDENT,
        listSpace: LIST_SPACE,
        align,
        rPr: { sz, bold: key !== 'text', fill: solid(colour) }
      });
      // Space under the label, number and title.
      return key === 'text'
        ? xml
        : xml.replace(
            /<a:pPr([^>]*)>/g,
            `<a:pPr${setIn ? ` marL="${ICON_COLUMN}" indent="0"` : ''}$1><a:spcAft><a:spcPts val="${key === 'title' ? 500 : 200}"/></a:spcAft>`
          );
    })
    .join('');
}

// --- Shapes ----------------------------------------------------------------------

const INSET = Math.round(0.14 * EMU_PER_INCH);
/** Above and below the text of a box whose text is centred. */
const LOW_INSET = Math.round(0.06 * EMU_PER_INCH);
/** Boxes are at least this tall, so a row of short ones still reads as boxes. */
const MIN_BOX_HEIGHT = Math.round(0.9 * EMU_PER_INCH);

/**
 * How tall the tallest of some boxes of a width is with its text at full size:
 * boxes are as tall as their text, not as the room there is.
 *
 * @param {Array<Object>} items - Cards, steps or callouts.
 * @param {number} width - The width of one box (EMU).
 * @param {number} [scale] - Of the text sizes.
 * @param {string} [icon] - Where icons stand: `top`, `beside` or `side`.
 * @returns {number} EMU.
 */
export function naturalHeight(items, width, scale = 1, icon = 'top') {
  const inner = width - 2 * INSET;
  const tallest = Math.max(0, ...items.map(item => heightOf(partsOf(item), inner, scale, icon)));
  // Boxes with their icon at the side are low and centred: they can be as low as one line.
  if (icon === 'side') return Math.round(tallest + 2 * LOW_INSET);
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
  topInset = INSET,
  leftInset = INSET,
  bottomInset = INSET,
  anchor = 't'
}) {
  const txBody = body
    ? `<p:txBody><a:bodyPr wrap="square" lIns="${leftInset}" tIns="${topInset}" rIns="${INSET}" bIns="${bottomInset}" rtlCol="0" anchor="${anchor}">${bodyPr || '<a:normAutofit/>'}</a:bodyPr><a:lstStyle/>${body}</p:txBody>`
    : '';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.max(1, Math.round(rect.cx))}" cy="${Math.max(1, Math.round(rect.cy))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? solid(fill) : '<a:noFill/>'}${line}</p:spPr>${txBody}</p:sp>`;
}

function groupXml(id, name, rect, children) {
  const frame = `<a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.round(rect.cx)}" cy="${Math.round(rect.cy)}"/>`;
  const child = `<a:chOff x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:chExt cx="${Math.round(rect.cx)}" cy="${Math.round(rect.cy)}"/>`;
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>${frame}${child}</a:xfrm></p:grpSpPr>${children.join('')}</p:grpSp>`;
}

/**
 * One box: a filled rectangle with its text, plus a rule in its colour when it
 * is a light one: across its top, or down its left side for a box of a stack.
 *
 * @param {Object} item
 * @param {Object} rect
 * @param {Object} options
 * @param {'top'|'left'|null} [options.rule]
 * @param {'top'|'beside'|'side'} [options.icon] - Where the icon stands.
 * @param {string} [options.anchor] - Vertical anchor of the text.
 */
function box(
  item,
  rect,
  { name, ctx, onOverflow, rule = 'top', scale: start = 1, icon = 'top', anchor = 't' }
) {
  const colours = styleOf(ctx.styles, item.tone);
  const parts = partsOf(item);
  // A centred box needs less room above and below its text.
  const pad = anchor === 'ctr' ? LOW_INSET : INSET;
  const inner = { cx: rect.cx - 2 * INSET, cy: rect.cy - 2 * pad };
  const { scale, autofit } = fit(parts, inner, onOverflow, start, icon);
  const groupId = ctx.nextId();
  const place = iconPlace(parts, icon);
  const side = item.icon && place === 'side';
  const shapes = [
    rectXml({
      id: ctx.nextId(),
      name,
      rect,
      fill: colours.fill,
      body: partsXml(parts, colours, scale, ctx, place),
      bodyPr: autofit,
      topInset: pad + (item.icon && place === 'top' ? ICON_BAND : 0),
      bottomInset: pad,
      // The one box of a row that matters gets a frame in its colour.
      ...(item.highlight && colours.rule
        ? { line: `<a:ln w="19050">${solid(colours.rule)}</a:ln>` }
        : {}),
      leftInset: INSET + (side ? ICON_COLUMN : 0),
      anchor
    })
  ];
  if (item.icon) {
    const top = side ? rect.y + (rect.cy - ICON_SIZE) / 2 : rect.y + INSET + RULE / 2;
    shapes.push(
      iconShape({
        id: ctx.nextId(),
        name: item.icon,
        rect: {
          x: place === 'corner' ? rect.x + rect.cx - INSET - ICON_SIZE : rect.x + INSET,
          y: top,
          cx: ICON_SIZE,
          cy: ICON_SIZE
        },
        color: colours.label
      })
    );
  }
  if (rule && colours.rule) {
    shapes.push(
      rectXml({
        id: ctx.nextId(),
        name: `${name} rule`,
        rect:
          rule === 'left'
            ? { x: rect.x, y: rect.y, cx: Math.min(rect.cx, RULE), cy: rect.cy }
            : { x: rect.x, y: rect.y, cx: rect.cx, cy: Math.min(rect.cy, RULE) },
        fill: colours.rule
      })
    );
  }
  return groupXml(groupId, `${name} group`, rect, shapes);
}

const CARD_GAP = Math.round(0.2 * EMU_PER_INCH);
/** The narrowest a card may be before the grid uses fewer columns. */
const MIN_CARD_WIDTH = Math.round(1.9 * EMU_PER_INCH);
/** Cards in less width than this stand in a part of a slide (a column, a part of a row). */
const PART_WIDTH = Math.round(7.5 * EMU_PER_INCH);
/** The text scales cards try, largest first, when there is room. */
const CARD_SCALES = [1.4, 1.3, 1.2, 1.1, 1];
/** How tall a card or step grows to fill free room below it; text stays at its top. */
const MAX_FILL_HEIGHT = Math.round(3.4 * EMU_PER_INCH);
/** … and at most this many times the height its text needs, so no box is mostly empty. */
const MAX_FILL_SHARE = 1.6;

/** The height of boxes whose text needs `natural`, in a room that is at least as tall. */
export function filledHeight(natural, room) {
  return Math.min(room, Math.max(natural, Math.min(natural * MAX_FILL_SHARE, MAX_FILL_HEIGHT)));
}

/**
 * The largest text scale at which boxes of a width fit a height, and where
 * their icons stand then: above the text when there is room, else beside the
 * heading.
 */
function bestFit(items, width, room) {
  const icons = items.some(item => item.icon) ? ['top', 'beside'] : ['top'];
  for (const scale of CARD_SCALES) {
    for (const icon of icons) {
      const natural = naturalHeight(items, width, scale, icon);
      if (natural <= room) return { scale, icon, natural };
    }
  }
  const icon = icons.at(-1);
  return { scale: 1, icon, natural: naturalHeight(items, width, 1, icon) };
}

/** How many columns cards take: up to four in a row, five or six in rows of three, fewer when narrow. */
function cardColumns(count, width) {
  // In a part of the slide a few cards read better stacked than as narrow columns.
  const part = width < PART_WIDTH;
  const min = part ? (count === 4 ? 2.4 : 2.9) * EMU_PER_INCH : MIN_CARD_WIDTH;
  const wide = columns => (width - CARD_GAP * (columns - 1)) / columns >= min;
  let columns = count <= 4 ? count : 3;
  // Four cards that do not fit side by side are two rows of two, not three and one.
  while (columns > 1 && (!wide(columns) || (count === 4 && columns === 3))) columns -= 1;
  return columns;
}

/**
 * How cards are arranged in a rectangle: up to four in a row, five or six in
 * two rows of three, fewer columns when the rectangle is narrow; all cards as
 * tall as the one with the most text needs, and a little taller when there is
 * room.
 *
 * @param {Array<Object>} cards
 * @param {Object} rect
 * @param {Object} [options]
 * @param {boolean} [options.stretch] - Fill the whole height (cards next to other content).
 * @returns {{ columns: number, rows: number, width: number, height: number, gap: number, columnGap: number, scale: number, icon: string, stacked: boolean, used: number }}
 *   `gap`: between rows, `columnGap`: between columns; `scale`: of the text
 *   sizes; `icon`: where icons stand; `stacked`: one column of several cards;
 *   `used`: the height the cards take (EMU).
 */
export function cardGrid(cards, rect, { stretch = false } = {}) {
  const count = cards.length;
  const columns = cardColumns(count, rect.cx);
  const rows = Math.ceil(count / columns);
  const stacked = columns === 1 && count > 1;
  // Gaps take at most a fifth of a short area, so stacked cards never get a
  // height of zero or less; their text then shrinks and is reported.
  const wanted = stacked && rows > 2 ? CARD_GAP * 0.6 : CARD_GAP;
  const gap = rows > 1 ? Math.min(wanted, Math.floor(rect.cy / (5 * (rows - 1)))) : CARD_GAP;
  const width = (rect.cx - CARD_GAP * (columns - 1)) / columns;
  const room = Math.max(1, (rect.cy - gap * (rows - 1)) / rows);
  let best;
  if (stacked) {
    const scales = CARD_SCALES.filter(scale => scale <= 1.2);
    const scale = scales.find(step => naturalHeight(cards, width, step, 'side') <= room) || 1;
    best = { scale, icon: 'side', natural: naturalHeight(cards, width, scale, 'side') };
  } else best = bestFit(cards, width, room);
  const height = stretch ? room : filledHeight(best.natural, room);
  return {
    columns,
    rows,
    width,
    height,
    gap,
    columnGap: CARD_GAP,
    scale: best.scale,
    icon: best.icon,
    stacked,
    used: rows * height + gap * (rows - 1)
  };
}

/** The height a grid of cards needs at the normal text size in a width (EMU). */
export function cardsHeight(cards, width) {
  const columns = cardColumns(cards.length, width);
  const rows = Math.ceil(cards.length / columns);
  const cardWidth = (width - CARD_GAP * (columns - 1)) / columns;
  const icon = columns === 1 && cards.length > 1 ? 'side' : 'beside';
  return rows * naturalHeight(cards, cardWidth, 1, icon) + CARD_GAP * (rows - 1);
}

/**
 * Cards side by side, in rows, or stacked in a narrow column (see {@link cardGrid}).
 *
 * @param {Object} params
 * @param {Array<{ number?: string, label?: string, title?: string, text?: string, tone?: string }>} params.cards
 * @param {Object} params.rect
 * @param {Object} params.ctx - `nextId`, `styles` ({@link toneStyles}), `lang`, `linkId`.
 * @param {boolean} [params.stretch] - Fill the whole height.
 * @param {(index: number, chars: number) => void} [params.onOverflow]
 * @returns {string[]} Shapes.
 */
export function cardShapes({ cards, rect, ctx, stretch, onOverflow }) {
  if (!cards.length) return [];
  const { columns, width, height, gap, columnGap, scale, icon, stacked } = cardGrid(cards, rect, {
    stretch
  });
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
        icon,
        rule: stacked ? 'left' : 'top',
        anchor: stacked ? 'ctr' : 't',
        onOverflow: chars => onOverflow?.(index, chars)
      }
    );
  });
}

/** The gap between two steps, with room for the arrow between them. */
const stepGap = count => Math.round((count > 4 ? 0.26 : 0.34) * EMU_PER_INCH);

/** The width of one of `count` steps in a row `width` wide. */
export function stepWidth(count, width) {
  return (width - stepGap(count) * (count - 1)) / count;
}

/** The height a row of steps takes in a room: what its text needs, a little more when free. */
export function stepsHeight(steps, width, room, { fill = false } = {}) {
  const best = bestFit(steps, stepWidth(steps.length, width), room);
  return fill ? filledHeight(best.natural, room) : Math.min(best.natural, room);
}

/** An arrow head that points right, centred in a gap between two boxes. */
export function chevronShape({ x, y, ctx, name = 'Arrow' }) {
  const cx = Math.round(0.13 * EMU_PER_INCH);
  const cy = Math.round(0.22 * EMU_PER_INCH);
  return rectXml({
    id: ctx.nextId(),
    name,
    rect: { x: x - cx / 2, y: y - cy / 2, cx, cy },
    fill: ctx.styles.dark.fill
  }).replace(
    '<a:prstGeom prst="rect"><a:avLst/>',
    '<a:prstGeom prst="chevron"><a:avLst><a:gd name="adj" fmla="val 70000"/></a:avLst>'
  );
}

/**
 * A row of steps (a process, a rollout): boxes with an arrow from each to the
 * next; a step in the `accent` tone stands out.
 *
 * @returns {string[]} Shapes.
 */
export function stepShapes({ steps, rect, ctx, onOverflow }) {
  const count = steps.length;
  if (!count) return [];
  const gap = stepGap(count);
  const width = stepWidth(count, rect.cx);
  // The caller gives the row its height: what the text needs, or more when nothing is below.
  const height = rect.cy;
  const { scale, icon } = bestFit(steps, width, height);
  return steps.flatMap((step, index) => {
    const x = rect.x + index * (width + gap);
    const shape = box(
      step,
      { x, y: rect.y, cx: width, cy: height },
      {
        name: `Step ${index + 1}`,
        ctx,
        scale,
        icon,
        onOverflow: chars => onOverflow?.(index, chars)
      }
    );
    if (index === count - 1) return [shape];
    return [
      shape,
      chevronShape({
        x: x + width + gap / 2,
        y: rect.y + height / 2,
        ctx,
        name: `Arrow ${index + 1}`
      })
    ];
  });
}

/** The text of a banner in one line: its label and title in bold, then its text. */
function bannerRuns(callout) {
  const lead = [callout.label, callout.title].filter(Boolean).join(': ');
  const { paragraphs } = markdownToSlideText(callout.text || '');
  if (paragraphs.length > 1 || paragraphs.some(p => p.list)) return null;
  const rest = paragraphs[0]?.runs || [];
  if (!lead) return rest;
  const end = rest.length ? (/[.:!?…]$/.test(lead) ? '  ' : ':  ') : '';
  return [{ text: `${lead}${end}`, bold: true }, ...rest];
}

const BANNER_SIZES = [16, 15, 14, 13];

/**
 * How a callout is set as a banner across the slide: one bar of one or two
 * lines, its label and title in bold and the text after them. Null for one
 * with a list, an icon or a number, or too much text for two lines: that is a box.
 *
 * @returns {{ runs: Array, size: number, height: number }|null}
 */
export function bannerFit(callout, width) {
  if (callout.icon || callout.number || width < 5 * EMU_PER_INCH) return null;
  const runs = bannerRuns(callout);
  if (!runs?.length) return null;
  const chars = textLength([{ runs }]);
  const linesAt = size => Math.ceil((chars * size * 0.52 * EMU_PER_POINT) / (width - 2 * INSET));
  const size = BANNER_SIZES.find(step => linesAt(step) === 1) || 14;
  const lines = linesAt(size);
  if (lines > 2) return null;
  const height = Math.round((0.3 + (lines * size * 1.2) / 72) * EMU_PER_INCH);
  return { runs, size, height };
}

/** The height of callouts set as banners below the content (see {@link bannerFit}). */
export function bannersHeight(callouts, width) {
  return callouts.reduce(
    (sum, callout, i) =>
      sum +
      (i ? CARD_GAP / 2 : 0) +
      (bannerFit(callout, width)?.height || naturalHeight([callout], width)),
    0
  );
}

/** Callouts as banners below the content, stacked; a long one is a box. */
export function bannerShapes({ callouts, rect, ctx, onOverflow }) {
  const total = bannersHeight(callouts, rect.cx);
  const shrink = Math.min(1, rect.cy / total);
  let { y } = rect;
  return callouts.map((callout, index) => {
    const banner = bannerFit(callout, rect.cx);
    const height = (banner?.height || naturalHeight([callout], rect.cx)) * shrink;
    const place = { x: rect.x, y, cx: rect.cx, cy: height };
    y += height + (CARD_GAP / 2) * shrink;
    const name = `Callout ${index + 1}`;
    if (!banner) {
      return box(callout, place, {
        name,
        ctx,
        onOverflow: chars => onOverflow?.(index, chars)
      });
    }
    const colours = styleOf(ctx.styles, callout.tone);
    const bar = rectXml({
      id: ctx.nextId(),
      name,
      rect: place,
      fill: colours.fill,
      topInset: 0,
      bottomInset: 0,
      anchor: 'ctr',
      body: paragraphsXml([{ runs: banner.runs }], {
        lang: ctx.lang,
        linkId: ctx.linkId,
        bullets: false,
        rPr: { sz: banner.size * 100, fill: solid(colours.text) }
      })
    });
    if (!colours.rule) return bar;
    const rule = rectXml({
      id: ctx.nextId(),
      name: `${name} rule`,
      rect: { ...place, cx: RULE },
      fill: colours.rule
    });
    return groupXml(ctx.nextId(), `${name} group`, place, [bar, rule]);
  });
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
        icon: callout.icon ? 'beside' : 'top',
        rule: 'left',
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
    const colours = styleOf(ctx.styles, part.tone);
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

/** A short label above the heading or the content (a kicker the layout has no placeholder for). */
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

/** The height of the heading above a part of a slide, with the gap under it (EMU). */
export const HEADING_BAND = Math.round(0.36 * EMU_PER_INCH);

/** The heading above one part of a slide: a column, a chart, a row of boxes. */
export function headingShape({ text, rect, ctx, tone }) {
  const colour = tone ? styleOf(ctx.styles, tone).label : ctx.styles.muted;
  const { paragraphs } = markdownToSlideText(text);
  const body = paragraphsXml(paragraphs.slice(0, 1), {
    lang: ctx.lang,
    linkId: ctx.linkId,
    bullets: false,
    rPr: { sz: 1500, bold: true, fill: solid(colour) }
  });
  return rectXml({
    id: ctx.nextId(),
    name: 'Heading',
    rect: { ...rect, cy: HEADING_BAND - Math.round(0.06 * EMU_PER_INCH) },
    body,
    topInset: 0,
    bottomInset: 0,
    leftInset: 0,
    anchor: 'b'
  });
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

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import JSZip from 'jszip';
import { contrast } from '../../../../shared/slideTones.js';
import { descendants, firstChild, parseXml } from '../ooxml/opcPackage.js';
import { placeholderIn } from '../pptx/deckChecks.js';

/**
 * Checks of a presentation a script built, read from the file itself: what
 * the model cannot see but a reader would. Each finding is a warning with
 * the slide number.
 *
 * - A shape that reaches beyond the slide.
 * - A line drawn across a text box, and texts on top of each other.
 * - Text that does not fit its box, that cannot be read on its fill, or that
 *   is smaller than 10 pt.
 * - A slide that uses only part of its page.
 * - Text that looks unfinished ("Lorem ipsum", "[Insert …]", "TODO").
 */

const EMU_PER_INCH = 914400;
/** How far (inches) a shape may reach beyond the slide before it is reported: a bleed. */
const TOLERANCE = 0.05;
/** Text and fill below this contrast are reported (WCAG asks 3 for large text, 4.5 for other). */
const MIN_CONTRAST = 2.8;
/** The width of an average letter, relative to its size: a careful estimate, so only clear cases are reported. */
const LETTER = 0.42;
/**
 * Shapes are compared with each other only on slides with at most this many: the checks run in
 * the server process, and a script can draw thousands of shapes on a slide.
 */
const MAX_COMPARED = 400;
/** A text may be this much taller than its box before it is reported. */
const OVERFLOW = 1.3;

const child = (element, ...path) => path.reduce((e, name) => firstChild(e, name), element);
const number = (element, name, fallback = 0) => Number(element?.getAttribute(name) || fallback);
const isOn = (element, name) => ['1', 'true'].includes(element.getAttribute(name));
const quoted = text => `"${text.replace(/\s+/g, ' ').trim().slice(0, 30)}"`;

const solidFill = element => {
  const colour = child(element, 'solidFill', 'srgbClr');
  // A see-through fill shows what is behind it: nothing certain to compare with.
  return colour && !firstChild(colour, 'alpha') ? colour.getAttribute('val') : null;
};

const KINDS = new Set(['sp', 'cxnSp', 'pic', 'graphicFrame']);

/** The shapes of a slide in inches, back to front, with their texts, fill and kind. */
function shapesOf(doc) {
  const shapes = [];
  for (const element of descendants(doc)) {
    const kind = element.localName;
    if (!KINDS.has(kind)) continue;
    const properties = firstChild(element, 'spPr');
    const xfrm = kind === 'graphicFrame' ? firstChild(element, 'xfrm') : child(properties, 'xfrm');
    if (!xfrm) continue;
    const [off, ext] = [firstChild(xfrm, 'off'), firstChild(xfrm, 'ext')];
    const body = firstChild(element, 'txBody');
    const paragraphs = body
      ? [...descendants(body, 'p')].map(p => ({
          text: [...descendants(p, 't')].map(t => t.textContent).join(''),
          size: Math.max(0, ...[...descendants(p, 'rPr')].map(r => number(r, 'sz'))) / 100
        }))
      : [];
    const bodyProperties = child(body, 'bodyPr');
    const inset = side =>
      number(bodyProperties, side, side[0] === 't' || side[0] === 'b' ? 45720 : 91440);
    shapes.push({
      kind,
      name: descendants(element, 'cNvPr')[0]?.getAttribute('name') || '',
      geometry: child(properties, 'prstGeom')?.getAttribute('prst') || '',
      x: number(off, 'x') / EMU_PER_INCH,
      y: number(off, 'y') / EMU_PER_INCH,
      w: number(ext, 'cx') / EMU_PER_INCH,
      h: number(ext, 'cy') / EMU_PER_INCH,
      turned: number(xfrm, 'rot') !== 0,
      // A line flipped one way runs from the lower left to the upper right.
      rising: isOn(xfrm, 'flipH') !== isOn(xfrm, 'flipV'),
      fill: properties ? solidFill(properties) : null,
      // A gradient or a pattern: its colour is not known.
      filled:
        Boolean(properties) &&
        !firstChild(properties, 'noFill') &&
        solidFill(properties) === null &&
        Boolean(firstChild(properties, 'solidFill') || firstChild(properties, 'gradFill')),
      text: paragraphs
        .map(p => p.text)
        .join(' ')
        .trim(),
      paragraphs,
      colours: body
        ? [...descendants(body, 'r')]
            .filter(r => descendants(r, 't')[0]?.textContent.trim())
            .map(r => solidFill(firstChild(r, 'rPr') || r))
            .filter(Boolean)
        : [],
      insets: {
        x: (inset('lIns') + inset('rIns')) / EMU_PER_INCH,
        y: (inset('tIns') + inset('bIns')) / EMU_PER_INCH
      },
      wraps: bodyProperties?.getAttribute('wrap') !== 'none',
      anchor: bodyProperties?.getAttribute('anchor') || 't'
    });
  }
  for (const shape of shapes) shape.area = shape.text ? textRect(shape) : null;
  return shapes;
}

/** The height the text of a shape takes, in inches. */
function textHeight({ paragraphs, w, insets, wraps }) {
  return paragraphs.reduce((sum, { text, size }) => {
    const points = size || 18;
    const perLine = Math.max(1, ((w - insets.x) * 72) / (points * LETTER));
    return (
      sum + ((wraps ? Math.max(1, Math.ceil(text.length / perLine - 0.25)) : 1) * points * 1.2) / 72
    );
  }, 0);
}

/** The part of a text box its text fills: short text in a tall box leaves the rest free. */
function textRect(shape) {
  const height = Math.min(shape.h, textHeight(shape) + shape.insets.y);
  const free = shape.h - height;
  const y = shape.y + (shape.anchor === 'ctr' ? free / 2 : shape.anchor === 'b' ? free : 0);
  return { x: shape.x, y, w: shape.w, h: height };
}

/** How much of the smaller of two rectangles the other one covers (0 … 1). */
function coverage(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / Math.max(1e-6, Math.min(a.w * a.h, b.w * b.h)) : 0;
}

const inside = (a, b) =>
  a.x >= b.x - 0.02 &&
  a.y >= b.y - 0.02 &&
  a.x + a.w <= b.x + b.w + 0.02 &&
  a.y + a.h <= b.y + b.h + 0.02;

/** Lines that run through the text of a box: through its inside, not along an edge or under a heading. */
function linesAcross(shapes) {
  const lines = shapes.filter(s => s.geometry === 'line' || s.kind === 'cxnSp');
  const texts = shapes.filter(s => s.text && s.geometry !== 'line');
  const hits = [];
  for (const line of lines) {
    const hit = texts.find(({ area }) => {
      // The points along the line that lie in the text, away from its edges.
      const [mx, my] = [Math.min(0.08, area.w / 4), Math.min(0.1, area.h / 4)];
      let points = 0;
      for (let i = 0; i <= 20; i += 1) {
        const x = line.x + (line.w * i) / 20;
        const y = line.y + (line.h * (line.rising ? 20 - i : i)) / 20;
        if (
          x > area.x + mx &&
          x < area.x + area.w - mx &&
          y > area.y + my &&
          y < area.y + area.h - my
        )
          points += 1;
      }
      return points >= 4;
    });
    if (hit) hits.push(hit.text);
  }
  return [...new Set(hits)];
}

/** The first two texts that lie on top of each other, or null. */
function overlapping(texts) {
  for (const [i, a] of texts.entries()) {
    const b = texts.find((other, j) => j > i && coverage(a.area, other.area) > 0.3);
    if (b) return [a, b];
  }
  return null;
}

/** Text whose colour does not show on what lies behind it. */
function unreadable(shapes, background) {
  return shapes.filter((shape, index) => {
    if (!shape.text || !shape.colours.length || shape.filled) return false;
    let { fill } = shape;
    if (!fill) {
      const behind = shapes.findLast(
        (other, i) =>
          i < index &&
          (other.fill || other.filled || other.kind === 'pic') &&
          inside(shape.area, other)
      );
      if (behind && !behind.fill) return false;
      fill = behind?.fill || background;
    }
    return fill && shape.colours.some(colour => contrast(colour, fill) < MIN_CONTRAST);
  });
}

/** What of the page the content leaves unused, or null: a slide that ends halfway across or down. */
function unusedRoom(shapes, page) {
  const content = shapes.filter(
    s =>
      (s.fill || s.filled || s.kind === 'pic' || s.kind === 'graphicFrame') &&
      !(s.w > page.w * 0.95 && s.h > page.h * 0.95)
  );
  // A cover or a chapter slide has no boxes, or one.
  if (content.filter(s => s.text || s.kind !== 'sp').length < 2) return null;
  // Text without a fill counts beside and below the boxes. A title above them and a footer do
  // not: they are there on an empty slide too.
  const top = Math.min(...content.map(s => s.y));
  const boxes = new Set(content);
  const texts = shapes
    .filter(s => s.text && !boxes.has(s))
    .map(s => s.area)
    .filter(area => area.y + area.h > top + 0.1 && area.y < page.h * 0.88);
  const areas = [...content, ...texts];
  const right = Math.max(...areas.map(s => s.x + s.w));
  const bottom = Math.max(...areas.map(s => s.y + s.h));
  if (right < page.w * 0.75) return `the right ${Math.round((1 - right / page.w) * 100)} %`;
  if (bottom < page.h * 0.66) return `the lower ${Math.round((1 - bottom / page.h) * 100)} %`;
  return null;
}

/** The warnings of one slide. */
function slideWarnings(shapes, page, background) {
  const warnings = [];
  const outside = shapes.filter(
    s =>
      !s.turned &&
      (s.x < -TOLERANCE ||
        s.y < -TOLERANCE ||
        s.x + s.w > page.w + TOLERANCE ||
        s.y + s.h > page.h + TOLERANCE)
  );
  if (outside.length) {
    const names = outside
      .slice(0, 3)
      .map(
        s =>
          `"${s.name.slice(0, 30)}" (x ${s.x.toFixed(2)}, y ${s.y.toFixed(2)}, w ${s.w.toFixed(2)}, h ${s.h.toFixed(2)} in)`
      );
    warnings.push(
      `${names.join(', ')} ${outside.length > 1 ? 'reach' : 'reaches'} beyond the slide (${page.w.toFixed(2)} × ${page.h.toFixed(2)} in).`
    );
  }
  const comparable = shapes.length <= MAX_COMPARED;
  const crossed = comparable ? linesAcross(shapes) : [];
  if (crossed.length) {
    warnings.push(
      `a line runs across the text ${crossed.slice(0, 3).map(quoted).join(', ')}. Lines and arrows go from the edge of one box to the edge of the next (kit.arrow does that).`
    );
  }
  const texts = shapes.filter(s => s.text && !s.turned);
  const tight = texts.filter(
    s => s.wraps && textHeight(s) > Math.max(0.1, s.h - s.insets.y) * OVERFLOW + 0.08
  );
  if (tight.length) {
    warnings.push(
      `the text does not fit its box: ${tight
        .slice(0, 3)
        .map(s => quoted(s.text))
        .join(', ')}. Shorten it, make the box larger or the text smaller.`
    );
  }
  const pair = comparable ? overlapping(texts) : null;
  if (pair) {
    warnings.push(`${quoted(pair[0].text)} and ${quoted(pair[1].text)} lie on top of each other.`);
  }
  const faint = comparable ? unreadable(shapes, background) : [];
  if (faint.length) {
    warnings.push(
      `${faint
        .slice(0, 3)
        .map(s => quoted(s.text))
        .join(
          ', '
        )} cannot be read on its background; use the text or label colour of the box's tone.`
    );
  }
  const small = texts.flatMap(s => s.paragraphs.map(p => p.size)).filter(size => size && size < 10);
  if (small.length) {
    warnings.push(
      `text at ${Math.min(...small)} pt is too small to read; use at least 10 pt (12 pt for body text).`
    );
  }
  const unused = unusedRoom(shapes, page);
  if (unused) {
    warnings.push(
      `${unused} of the slide is empty. Divide the whole width and height among the boxes (kit.columns, kit.rows), or add a chart, a table or a banner.`
    );
  }
  return warnings;
}

/**
 * @param {Buffer} buffer - The .pptx.
 * @returns {Promise<string[]>}
 */
export async function scriptDeckWarnings(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const presentation = (await zip.file('ppt/presentation.xml')?.async('string')) || '';
  const size = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(presentation);
  const page = {
    w: Number(size?.[1] || 12192000) / EMU_PER_INCH,
    h: Number(size?.[2] || 6858000) / EMU_PER_INCH
  };
  const warnings = [];
  for (let n = 1; zip.file(`ppt/slides/slide${n}.xml`); n += 1) {
    const doc = parseXml(await zip.file(`ppt/slides/slide${n}.xml`).async('string'));
    const shapes = shapesOf(doc);
    const background = solidFill(descendants(doc, 'bgPr')[0]) || 'FFFFFF';
    warnings.push(
      ...slideWarnings(shapes, page, background).map(warning => `Slide ${n}: ${warning}`)
    );
    const text = [...descendants(doc, 't')].map(t => t.textContent).join(' ');
    const hit = placeholderIn(text);
    if (hit) warnings.push(`Slide ${n}: "${hit.slice(0, 30)}" looks unfinished.`);
  }
  return warnings;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One page as blocks in reading order: texts, tables, figures, form fields.
 *
 * @module services/documents/accessibility/engine/structure/page
 */
import { byPlace } from '../touching.js';
import { isInStrips } from '../scanInStrips.js';
import { rowsBelowNames } from './alignedRows.js';
import { betterTables, withHeads } from './amounts.js';
import { bandTablesOf } from './bandRows.js';
import { blackBarsOf } from './blackBars.js';
import {
  areaOf,
  around,
  boxAlong,
  BULLET,
  glyphsOf,
  heightOf,
  isBold,
  isInside,
  last,
  lineOf,
  linesOf,
  median,
  NO_ORDER,
  plain,
  shareInside,
  sharesColor,
  widthOf,
  addTo,
  leastOf,
  mostOf
} from './glyphs.js';
import { dropDrawnAgain } from './drawnAgain.js';
import { cellFinder, cellsOf, compact, isFramed } from './grid.js';
import { pagesBehindEntries } from './entryPages.js';
import { noteMark } from './flow.js';
import { paragraphsOf, readingOrder } from './layout.js';
import { marksInCells } from './cellMarks.js';
import { cutFramed } from './framedRows.js';
import { groupedAmounts } from './groupedAmounts.js';
import { rowsBeyond } from './chartRows.js';
import { basesOf, isFullText, isMelted } from './levelRows.js';
import { levelWords } from './levelWords.js';
import { marginsOf } from './margins.js';
import { joinPieces, outlinedBlocks, outlinedLines, withOutlined } from './outlines.js';
import { partedAtNames, withLevelValues, withRowsInGaps, withRowsOfFields } from './rowGaps.js';
import { hasNamedColumns, isWhole, partedAtNotes, uprightsBetween } from './piecedRules.js';
import { ruledTablesOf } from './ruledRows.js';
import { partSignatures } from './signatures.js';
import { addStrip, isOnlyStrip, stripsOverTables, tableOfStrip } from './stripHeads.js';
import { foldOf, pagesOf } from './spreads.js';
import { asInStatutes } from './statuteTables.js';
import { valuesToNames } from './namesOverValues.js';
import { tickBoxesOf } from './tickBoxes.js';
import { tickTablesOf } from './tickRows.js';
import { isOpenName } from './wrappedNames.js';
import { isNumeric, rowsWithin, spreadNames, TABLE_NAME, textTableOf } from './textTable.js';
import {
  besideText,
  clustersOf,
  figuresOf,
  gridRules,
  gridsOf,
  onOneGround,
  shapesOf,
  visibleRules
} from './shapes.js';

const BOX = /[☐☑☒□■◻◯○●\uE000-\uF8FF\uFFFD]/u;
const CAPTIONED = /^(abb|tab|bild|foto|grafik|quelle|figure|fig|table|source)\b/i;
const CAPTION_NUMBER = /^(?:abb(?:ildung)?|bild|grafik|schaubild|karte|fig(?:ure)?)\.?\s?\d/i;
/** Lines made of letters, and signs that stand alone: fold marks, ends of lists. */
const BLANK = /^[_.…·\s]{4,}$/;
const LONE = /^(?:[_.…·\s=–—-]{2,}|[•●○■□▪▫|\-–—_.·\uE000-\uF8FF\uFFFD\s]{1,4})$/u;
const TABLE_NOTE =
  /^(?:\*{1,3}|[¹²³⁴])\s?\)?\s?\p{L}|^(?:\*{1,3}|\d{1,2}|[a-z])\)\s?\p{L}|^\S{1,3} ?= ?\p{L}|^(?:daten)?quellen?\s?:|^(?:source|anmerkung|hinweis|note)s?\s?:/iu;
const LETTERS = /[\p{L}\p{N}]/u;
/** From here on a picture is the page itself or its background. */

/** Where a glyph stands on the page. */
const centreOf = ({ place, u0, u1, base, size }) =>
  place
    ? [(place[0] + place[2]) / 2, (place[1] + place[3]) / 2]
    : [(u0 + u1) / 2, base + 0.3 * size];

/** The same, also for a letter of a name that runs up the page. */
function placeOf(glyph, turn) {
  if (!glyph.turn || !glyph.box) return centreOf(glyph);
  const [l, b, r, t] = boxAlong(turn, glyph.box);
  return [(l + r) / 2, (b + t) / 2];
}

/** Form fields as letters of the text around them. */
function addForms(glyphs, forms, turn) {
  const drawn = glyphs.filter(({ isSpace }) => !isSpace);
  const usual = median(drawn.map(({ size }) => size)) || 10;
  const tall = [];
  for (const form of forms) {
    const box = boxAlong(turn, form.box);
    if (areaOf(box) <= 0) continue;
    const high = heightOf(box);
    if (high > 3.2 * usual) {
      tall.push({ kind: 'form', form, box, order: NO_ORDER });
      continue;
    }
    const middle = box[1] + 0.5 * high - 0.35 * usual;
    let base = middle;
    let nearest = Math.max(0.6 * usual, 0.4 * high);
    for (const glyph of drawn) {
      if (glyph.turn !== 0) continue;
      const away = Math.abs(glyph.base - middle);
      const beside = glyph.u0 > box[2] ? glyph.u0 - box[2] : box[0] - glyph.u1;
      if (away < nearest && beside < 40 * usual) {
        nearest = away;
        ({ base } = glyph);
      }
    }
    // The box somebody drew as a letter below the field.
    for (const glyph of drawn) {
      if (
        BOX.test(glyph.char) &&
        isInside(box, (glyph.u0 + glyph.u1) / 2, glyph.base + 0.35 * glyph.size, 2)
      ) {
        glyph.isExtra = true;
      }
    }
    glyphs.push({
      char: '\uFFFC',
      isSpace: false,
      u0: box[0],
      u1: box[2],
      base,
      low: Math.max(box[1], base - 0.4 * usual),
      size: usual,
      box: form.box,
      place: box,
      form,
      // A sign that is drawn belongs to the word beside it.
      order: form.tick?.order ?? NO_ORDER,
      turn: 0,
      text: null
    });
  }
  return tall;
}

/** Links by the letters below them; those without letters are items of their own. */
function addLinks(glyphs, links, turn) {
  const alone = [];
  for (const link of links) {
    const [l, b, r, t] = link.box;
    if (r - l <= 0 || t - b <= 0) continue;
    let count = 0;
    for (const glyph of glyphs) {
      if (glyph.form || glyph.link) continue;
      const x = (glyph.box[0] + glyph.box[2]) / 2;
      const y = (glyph.box[1] + glyph.box[3]) / 2;
      if (x < l - 0.5 || x > r + 0.5 || y < b - 1 || y > t + 1) continue;
      glyph.link = link;
      if (!glyph.isSpace) count += 1;
    }
    if (!count) alone.push({ kind: 'link', link, box: boxAlong(turn, link.box), order: NO_ORDER });
  }
  return alone;
}

const isWhite = color => Boolean(color) && color.every(value => value > 246);

/** Letters on a picture that say what the picture shows: from here on it was read as a text. */
const READ = 80;
const isUnseen = ({ text, isUnder }) => Boolean(isUnder || text?.isInvisible);

/** Whether a point lies in the area between these corners. */
function isAmong(corners, x, y) {
  let isIn = false;
  corners.forEach(([x0, y0], at) => {
    const [x1, y1] = corners[(at + 1) % corners.length];
    if (y0 > y !== y1 > y && x < x0 + ((y - y0) / (y1 - y0)) * (x1 - x0)) isIn = !isIn;
  });
  return isIn;
}

/** White letters on white: nobody sees them. What was drawn last below a letter is its ground. */
function dropWhite(glyphs, { all }) {
  const white = glyphs.filter(({ text }) => !text.isInvisible && isWhite(text.color));
  if (!white.length) return;
  // Under a picture they are what somebody or something read on it.
  const covers = all.filter(
    ({ isPicture, box }) => isPicture && Math.min(widthOf(box), heightOf(box)) > 100
  );
  const under = covers.length
    ? white.filter(({ text, u0, u1, base }) =>
        covers.some(
          ({ order, box }) => order > (text.order ?? Infinity) && isInside(box, (u0 + u1) / 2, base)
        )
      )
    : [];
  if (under.length > READ) for (const glyph of under) glyph.isUnder = true;
  const grounds = all.filter(
    ({ isFilled, hasCurves, box }) =>
      isFilled !== false && !(hasCurves && Math.min(widthOf(box), heightOf(box)) < 12)
  );
  for (const glyph of white) {
    if (glyph.isUnder) continue;
    // Turned letters have places of their own, so the page counts here.
    const [l, b, r, t] = glyph.box;
    let ground = null;
    for (const shape of grounds) {
      if (shape.order > (glyph.text.order ?? Infinity)) continue;
      const [x, y] = [(l + r) / 2, (b + t) / 2];
      // The box of a turned white shape reaches further than the shape, over letters on a dark ground.
      const isBelow =
        isInside(shape.pageBox, x, y, 1) &&
        (!shape.corners || !isWhite(shape.color) || isAmong(shape.corners, x, y));
      if (isBelow && (!ground || shape.order > ground.order)) ground = shape;
    }
    const isPlain = ground && !ground.isPicture && !ground.isShading && isWhite(ground.color);
    if (!ground || (isPlain && !ground.hasCurves)) glyph.isExtra = glyph.isUnseen = true;
  }
}

const toneOf = color => (color ? color.map(value => Math.round(value / 6)).join() : '');
const isGrey = color => Math.max(...color) - Math.min(...color) < 12;

/** Lines behind a small mark in a colour of the chart: its legend. */
function legendOf(figure, free, { all }) {
  const tones = new Set();
  for (const { color, lineColor, isLine, isFilled, box } of figure.shapes) {
    if (Math.max(widthOf(box), heightOf(box)) < 8) continue;
    if (color && isFilled !== false && !isGrey(color)) tones.add(toneOf(color));
    if (lineColor && isLine && !isGrey(lineColor)) tones.add(toneOf(lineColor));
  }
  if (!tones.size) return new Set();
  const small = all.filter(
    ({ box, isPicture }) =>
      !isPicture && widthOf(box) > 2 && widthOf(box) < 45 && heightOf(box) < 15
  );
  const known = new Set(
    small.filter(({ color, lineColor }) => tones.has(toneOf(color)) || tones.has(toneOf(lineColor)))
  );
  // A map can have ten thousands of small marks: only those that start close by are compared.
  const starts = new Map();
  for (const { box } of known) {
    const at = `${Math.floor(box[0])}/${Math.floor(widthOf(box))}`;
    if (!starts.has(at)) starts.set(at, []);
    starts.get(at).push(box);
  }
  const hasTwoLike = ({ box }) => {
    const [at, wide] = [Math.floor(box[0]), Math.floor(widthOf(box))];
    let count = 0;
    for (const place of [at, at - 1, at + 1]) {
      for (const width of [wide, wide - 1, wide + 1]) {
        for (const other of starts.get(`${place}/${width}`) || []) {
          const isLike =
            Math.abs(other[0] - box[0]) < 1 && Math.abs(widthOf(other) - widthOf(box)) < 1;
          if (isLike) count += 1;
          if (count > 1) return true;
        }
      }
    }
    return false;
  };
  // Marks in line with these belong to the same legend.
  const marks = new Map();
  for (const mark of small.filter(each => known.has(each) || hasTwoLike(each))) {
    const at = Math.floor((mark.box[1] + mark.box[3]) / 2 / 20);
    if (!marks.has(at)) marks.set(at, []);
    marks.get(at).push(mark.box);
  }
  const marksAt = (from, to) => {
    const found = [];
    for (let at = Math.floor(from / 20); at <= Math.floor(to / 20); at += 1) {
      if (marks.has(at)) found.push(marks.get(at));
    }
    return found.flat();
  };
  const lines = [...free].filter(
    ({ turn, u0, base, size, text }) =>
      turn === 0 &&
      text.length < 90 &&
      marksAt(base - 0.3 * size, base + size).some(box => {
        const middle = (box[1] + box[3]) / 2;
        const isBefore = box[2] < u0 + 1 && box[2] > u0 - 2.5 * size;
        return isBefore && middle > base - 0.3 * size && middle < base + size;
      })
  );
  return new Set(lines);
}

/** The names of the bars of a chart, of any length: they all end at its left edge. */
function axisNames({ box: [l, b, , t] }, free, usual) {
  const near = [...free].filter(
    ({ turn, u1, base }) =>
      turn === 0 && u1 > l - 3 * usual && u1 < l + 0.5 * usual && base > b && base < t
  );
  const names = near.filter(line => {
    const same = near.filter(({ u1 }) => Math.abs(u1 - line.u1) < 0.15 * line.size);
    return same.length > 4 && new Set(same.map(({ u0 }) => Math.round(u0))).size > 3;
  });
  // The other line of a long name can stand in the middle of it.
  const more = [...free].filter(
    line =>
      !names.includes(line) &&
      line.turn === 0 &&
      line.u1 < l &&
      line.base > b &&
      line.base < t &&
      names.some(
        name =>
          Math.abs(name.base - line.base) < 1.4 * name.size &&
          Math.abs(name.size - line.size) < 0.05 * name.size &&
          line.u0 > name.u0 - name.size &&
          line.u1 < name.u1 + name.size
      )
  );
  return [...names, ...more];
}

/** The lower lines of names in the middle below the bars of a chart. */
function restOfNames(words, free) {
  const names = words.filter(({ turn, text }) => turn === 0 && /\p{L}/u.test(text));
  const open = new Set([...free].filter(({ turn, text }) => turn === 0 && text.length < 26));
  for (const line of names) open.delete(line);
  const more = [];
  const from = [...names];
  while (from.length) {
    const { u0, u1, base, size } = from.pop();
    for (const line of open) {
      const step = base - line.base;
      const isMiddle = Math.abs(line.u0 + line.u1 - u0 - u1) < 0.6 * size;
      if (!isMiddle || Math.abs(line.size - size) > 0.05 * size) continue;
      if (step < 0.8 * size || step > 1.5 * size) continue;
      open.delete(line);
      more.push(line);
      from.push(line);
    }
  }
  // Names stand side by side; one text in the middle below a drawing is no name.
  const isBeside = line =>
    names.some(
      other =>
        Math.abs(other.size - line.size) < 0.05 * line.size &&
        (other.u0 > line.u1 || other.u1 < line.u0) &&
        Math.abs(other.base - line.base) < 8 * line.size
    );
  return more.filter(isBeside);
}

/** The names of rows: they stand below each other, and each has several values further away. */
function rowNamesBeside([l, , r], free) {
  const level = [...free].filter(({ turn }) => turn === 0);
  const isRight = line => (line.u0 + line.u1) / 2 > r;
  const names = level.filter(line => {
    if (!isRight(line) && line.u1 > l) return false;
    const values = level.filter(
      other =>
        other !== line &&
        Math.abs(other.base - line.base) < 0.2 * line.size &&
        (isRight(line)
          ? other.u0 > line.u1 && other.u0 < line.u1 + 20 * line.size
          : other.u1 < line.u0 && other.u1 > line.u0 - 20 * line.size)
    );
    return values.length > 1;
  });
  return new Set(
    names.filter(line => names.filter(({ u0 }) => Math.abs(u0 - line.u0) < 1).length > 3)
  );
}

/** Names set upright side by side right below a chart, one for each of its bars. */
function uprightNames([l, b, r], free, turn) {
  const names = [...free]
    .filter(line => line.turn && line.text.length < 40)
    .map(line => itemOf(line, turn))
    .filter(({ box: [u, , v, top], line: { size } }) => {
      const middle = (u + v) / 2;
      return middle > l && middle < r && top < b + size && top > b - 3 * size;
    });
  return names.length > 2 ? names : [];
}

/** The names and numbers around a chart are part of it. */
function withLabels(figure, words, free, usual, parts, turn) {
  const own = new Set(words);
  const upright = uprightNames(figure.box, free, turn);
  const rowNames = rowNamesBeside(figure.box, free);
  if (figure.isChart) for (const line of axisNames(figure, free, usual)) own.add(line);
  const legend = legendOf(figure, free, parts);
  const rows = figure.isChart ? rowsBeyond(figure.box, free) : new Set();
  let { box } = figure;
  for (let round = 0; round < 3; round += 1) {
    const [l, b, r, t] = box;
    const room = 1.6 * usual;
    const beside = [...free].filter(line => {
      if (own.has(line) || rows.has(line) || line.turn !== 0 || line.size > 1.25 * usual)
        return false;
      if (rowNames.has(line) && !legend.has(line)) return false;
      if (legend.has(line)) {
        return Math.max(b - line.v1, line.v0 - t, l - line.u1, line.u0 - r) < 5 * usual;
      }
      const isShort = line.u1 - line.u0 < 0.3 * (r - l) || line.drawn.length < 8;
      if (!isShort || line.drawn.length > 26 || CAPTIONED.test(line.text)) return false;
      const middle = (line.u0 + line.u1) / 2;
      const high = (line.v0 + line.v1) / 2;
      const isAbove = middle > l && middle < r && line.v0 < t + room && line.v1 > b - room;
      // The numbers of an axis stand further away than names.
      const side = /^[-–+]?[\d.,\s]+%?$/.test(line.text) ? 3 * usual : room;
      const isBeside = high > b && high < t + usual && line.u0 < r + side && line.u1 > l - side;
      return isAbove || isBeside;
    });
    if (!beside.length) break;
    for (const line of beside) own.add(line);
    box = around([box, ...beside.map(line => [line.u0, line.v0, line.u1, line.v1])]);
  }
  for (const { line, box: at } of upright) {
    own.add(line);
    box = around([box, at]);
  }
  figure.box = box;
  return [...own];
}

/** Lines of running text a drawing can have on it, as the title of a map. */
const MOST_READ = 6;

/** A line that says something, unlike the name of a place or a part. */
const isSaid = ({ turn, text }) =>
  turn === 0 && lettersIn({ text }) >= 18 && (text.match(/\p{L}{2,}/gu) || []).length >= 3;

/** A whole sentence, or something in quotation marks. */
const isSentence = ({ turn, text }) =>
  turn === 0 &&
  (text.match(/\p{L}{2,}/gu) || []).length > 3 &&
  /^(\p{Lu}: ?)?["„“»(]?\p{Lu}.*\p{Ll}[.!?]?["“”«]?$/u.test(text) &&
  (/["„“»].*["“”«]/.test(text) ||
    /\p{Ll}{3}[!?]$/u.test(text) ||
    (text.length > 30 && /\p{Ll}{3}\.$/u.test(text)));

/** The caption on a drawing: its number and the lines that start right of it or go on below. */
function captionOn(words) {
  const own = words.filter(({ turn, text }) => turn === 0 && CAPTION_NUMBER.test(text));
  for (const line of own) {
    for (const other of words) {
      if (own.includes(other) || other.turn || Math.abs(other.size - line.size) > 0.1) continue;
      const step = line.base - other.base;
      const isBeside = Math.abs(step) < 0.2 * line.size && other.u0 > line.u1;
      const isBelow = step > 0.8 * line.size && step < 1.6 * line.size;
      if ((isBeside || (isBelow && isBold(other) === isBold(line))) && lettersIn(other) > 8)
        own.push(other);
    }
  }
  return own;
}

/**
 * The names and numbers among the lines on a drawing. Text that is read never becomes a part of
 * it: a large drawing with more than a few such lines on it is the ground of a page, and only
 * short names far from them are its own.
 */
function onlyLabels(all, { isHuge, legend, read, loose, usual }) {
  // What names the drawing or says something in a sentence is heard, whatever is drawn around it.
  const told = new Set([
    ...captionOn(all),
    ...all.filter(
      line =>
        (isSentence(line) && (!legend.has(line) || /["„“»].*["“”«]$/.test(line.text))) ||
        (!legend.has(line) && isSaid(line) && line.size > 1.15 * usual)
    )
  ]);
  const words = all.filter(line => !told.has(line));
  const named = loose.filter(line => line.turn === 0 && lettersIn(line) > 3);
  // The names beside the bars of a chart end at its axis and start anywhere.
  const isAtAxis = line =>
    named.filter(
      other =>
        Math.abs(other.u1 - line.u1) < 0.15 * line.size &&
        Math.abs(other.u0 - line.u0) > line.size &&
        Math.abs(other.base - line.base) < 12 * line.size
    ).length > 2;
  // A name of three words stands alone, a text goes on in the next line.
  const isText = line =>
    isSaid(line) &&
    !legend.has(line) &&
    !isAtAxis(line) &&
    (line.text.length > 34 ||
      named.some(
        other =>
          other !== line &&
          Math.abs(other.u0 - line.u0) < 3 * line.size &&
          Math.abs(other.base - line.base) < 1.7 * line.size
      ));
  const said = words.filter(isText);
  if (isHuge && (read > MOST_READ || said.length > 3)) {
    const texts = loose.filter(line => line.turn === 0 && (isSaid(line) || line.drawn.length > 24));
    // Names stand where the drawing wants them; a list and its headings stand at one edge.
    const isAligned = line =>
      line.turn === 0 &&
      lettersIn(line) > 3 &&
      named.some(other => other !== line && Math.abs(other.u0 - line.u0) < 0.3);
    return words.filter(
      line =>
        line.drawn.length < 20 &&
        !isAligned(line) &&
        !texts.some(
          ({ u0, u1, v0, v1, size }) =>
            line.u0 < u1 + 4 * size &&
            line.u1 > u0 - 4 * size &&
            line.v0 < v1 + 5 * size &&
            line.v1 > v0 - 5 * size
        )
    );
  }
  // What stands close to text in the same letters is a part of it.
  const known = new Set(words);
  const texts = loose.filter(line => isText(line) && (said.length > 3 || !known.has(line)));
  if (!texts.length) return words;
  const isNear = line =>
    said.length > 3 &&
    said.some(
      other =>
        Math.abs(other.base - line.base) < 1.7 * line.size &&
        Math.abs(other.size - line.size) < 0.1 * line.size &&
        Math.min(other.u1, line.u1) > Math.max(other.u0, line.u0)
    );
  const labels = new Set(words.filter(line => legend.has(line) || !isNear(line)));
  // And what goes on at the same edge, also of text beside or below the drawing.
  const edge = [...texts, ...words.filter(line => !labels.has(line))];
  while (edge.length) {
    const from = edge.pop();
    for (const line of labels) {
      const goesOn =
        Math.abs(from.u0 - line.u0) < line.size &&
        Math.abs(from.base - line.base) < 1.7 * line.size &&
        Math.abs(from.size - line.size) < 0.1 * line.size &&
        line.turn === 0 &&
        /\p{L}/u.test(line.text) &&
        !legend.has(line) &&
        !isAtAxis(line);
      if (goesOn && labels.delete(line)) edge.push(line);
    }
  }
  return [...labels];
}

/** Lines of running text: long ones that stand under each other from one edge. */
function proseOf(lines) {
  const long = lines
    .filter(({ turn, text }) => turn === 0 && text.length > 24 && /\p{Ll}{3,} \p{L}/u.test(text))
    .sort((a, b) => b.base - a.base);
  const prose = new Set();
  long.forEach((line, index) => {
    const own = [line];
    for (const next of long.slice(index + 1)) {
      const before = last(own);
      const step = before.base - next.base;
      if (step > 2.2 * line.size) break;
      const isBelow = step > 0.8 * line.size && Math.abs(next.size - line.size) < 0.1 * line.size;
      if (isBelow && Math.abs(next.u0 - before.u0) < 1.5 * line.size) own.push(next);
    }
    if (own.length > 2) for (const each of own) prose.add(each);
  });
  return prose;
}

const lettersIn = line => (line.text.match(/\p{L}/gu) || []).length;

/** Short lines under each other that say something together, unlike the names in a map or a chart. */
function blocksOf(lines) {
  const read = new Set();
  const open = lines.filter(({ turn }) => turn === 0).sort((a, b) => b.base - a.base);
  const used = new Set();
  for (const first of open) {
    if (used.has(first)) continue;
    const own = [first];
    for (const next of open) {
      const before = last(own);
      if (used.has(next) || own.includes(next)) continue;
      const step = before.base - next.base;
      if (step < 0.7 * before.size || step > 1.7 * before.size) continue;
      const shared = Math.min(before.u1, next.u1) - Math.max(before.u0, next.u0);
      const isLike = Math.abs(next.size - before.size) < 0.1 * before.size;
      if (isLike && shared > 0.5 * Math.min(before.u1 - before.u0, next.u1 - next.u0))
        own.push(next);
    }
    for (const line of own) used.add(line);
    const letters = own.reduce((sum, line) => sum + lettersIn(line), 0);
    if (own.length > 1 && letters > 40 && letters > 10 * own.length)
      for (const line of own) read.add(line);
  }
  return read;
}

/** The letters of names written twice, when a drawing has taken the first ones. */
function secondOf(doubles, taken) {
  if (!doubles.length || !taken.size) return [];
  const byBase = new Map();
  for (const glyph of taken) {
    const at = Math.round(glyph.base);
    if (!byBase.has(at)) byBase.set(at, []);
    byBase.get(at).push(glyph);
  }
  const hasFirst = ({ char, base, size, u0 }) =>
    [-1, 0, 1].some(step =>
      (byBase.get(Math.round(base) + step) || []).some(
        other =>
          other.char === char &&
          Math.abs(other.u0 - u0) < 0.2 * size &&
          Math.abs(other.base - base) < 0.2 * size
      )
    );
  return doubles.flatMap(({ drawn }) => (drawn.every(hasFirst) ? drawn : []));
}

/** Shapes as small as the sign of a list entry. */
const marksOf = ({ all }) =>
  all.filter(
    ({ box }) =>
      widthOf(box) > 1.5 && widthOf(box) < 15 && heightOf(box) > 1.5 && heightOf(box) < 15
  );

/** The pictures on a large one behind text: they have no text on them. */
function picturesOn({ shapes, box }, text) {
  const own = shapes.filter(shape => {
    const room = areaOf(shape.box);
    const isLarge = Math.min(widthOf(shape.box), heightOf(shape.box)) > 40;
    return (
      isLarge &&
      room < 0.4 * areaOf(box) &&
      !text.some(({ u0, u1, base }) => isInside(shape.box, (u0 + u1) / 2, base))
    );
  });
  return own
    .filter(shape => !own.some(other => other !== shape && shareInside(shape.box, other.box) > 0.9))
    .map(shape => ({ box: shape.box, shapes: [shape], isPicture: true }));
}

/** Everything about a page that does not need the other pages. */
export function readPage(page, index) {
  const { pageBox, annotations = [] } = page;
  const read = glyphsOf(page, pageBox);
  const { turn, glyphs } = read;
  const isLevelled = levelWords(
    glyphs,
    page.shapes.filter(({ isPicture }) => isPicture)
  );
  const visible = annotations.filter(({ isHidden }) => !isHidden);
  const fields = visible.filter(({ subtype }) => subtype === 'Widget');
  // Boxes to tick are signs in the text, like the fields of a form. What a field covers is its frame.
  const signs =
    turn === 0 ? [...tickBoxesOf(page.shapes, glyphs), ...blackBarsOf(page.shapes, glyphs)] : [];
  const ticks = signs.filter(({ box }) => !fields.some(field => shareInside(box, field.box) > 0.3));
  const inTicks = new Set(ticks.flatMap(({ shapes }) => shapes));
  const rest = page.shapes.filter(shape => !inTicks.has(shape));
  const parts = shapesOf(ticks.length ? { ...page, shapes: rest } : page, turn);
  dropWhite(glyphs, parts);
  dropDrawnAgain(glyphs);
  const links = addLinks(
    glyphs,
    visible.filter(({ subtype }) => subtype === 'Link'),
    turn
  );
  const forms = addForms(glyphs, fields, turn);
  addForms(
    glyphs,
    ticks.map(tick => ({ fieldType: tick.isBlackened ? 'Bar' : 'Btn', box: tick.box, tick })),
    turn
  );
  const wall = page.shapes.filter(
    ({ isPicture, box }) => isPicture && shareInside(pageBox, box) > 0.5
  );
  const letters = glyphs.filter(({ isSpace, form }) => !isSpace && !form).length;
  // Several pictures can make up a scanned page.
  const covered =
    parts.pictures.reduce((sum, { box }) => sum + areaOf(box), 0) / areaOf(parts.sheet);
  // Letters drawn as shapes can only be read by text recognition, like a scanned page.
  const outlines = parts.drawn.filter(
    ({ box, hasCurves, isFilled }) =>
      hasCurves && isFilled !== false && heightOf(box) < 25 && widthOf(box) < 25
  ).length;
  const isScan =
    (letters < 20 && (wall.length > 0 || covered > 0.6 || outlines > 250)) ||
    isInStrips(parts.pictures, parts.sheet, letters);
  return {
    index,
    page,
    ...read,
    outlined: isScan ? [] : outlinedBlocks(outlinedLines(parts.all, glyphs)),
    parts: { ...parts, marks: marksOf(parts) },
    links,
    forms,
    letters,
    isScan,
    isLevelled,
    isRecognised: read.recognised > 20 && read.recognised > 0.5 * letters
  };
}

/** A drawn, empty square a person can tick. A dot or a small filled square is a sign of a list. */
const isDrawnBox = ({ box, hasCurves, isLine }) =>
  Boolean(isLine) && !hasCurves && widthOf(box) > 5 && Math.abs(widthOf(box) - heightOf(box)) < 2;

/**
 * Boxes to tick that stand below each other start a column of their own, however close the
 * question left of them comes: walls for `linesOf`, each as high as its line.
 */
function tickWalls(glyphs, marks) {
  const ticks = glyphs.flatMap(({ form, place, turn, char, u0, base, size }) => {
    if (form?.fieldType === 'Btn' && place && widthOf(place) < 30) return [place];
    const isSign = !turn && /[☐☑☒□◻]/u.test(char);
    return isSign ? [[u0, base - 0.1 * size, u0 + size, base + 0.8 * size]] : [];
  });
  for (const mark of marks.length > 400 ? [] : marks) {
    const { box } = mark;
    const isEmpty = () =>
      !glyphs.some(
        ({ isSpace, u0, u1, base }) =>
          !isSpace && u1 > box[0] && u0 < box[2] - 1 && base > box[1] - 4 && base < box[3]
      );
    if (isDrawnBox(mark) && isEmpty()) ticks.push(box);
  }
  if (ticks.length > 400) return [];
  return ticks
    .filter(box =>
      ticks.some(
        other => Math.abs(other[0] - box[0]) < 1.2 && Math.abs(other[1] - box[1]) > heightOf(box)
      )
    )
    .map(([u, v0, , v1]) => ({ u: u - 0.5, v0: v0 - 2, v1: v1 + 2 }));
}

/** Signs of a list that are drawn, not written: `line.bullet`. */
function markBullets(lines, marks) {
  if (!marks.length || marks.length > 400) return;
  const found = [];
  for (const line of lines) {
    if (line.turn !== 0) continue;
    const { u0, base, size } = line;
    const mark = marks.find(
      ({ box }) =>
        box[2] < u0 &&
        box[2] > u0 - 2.6 * size &&
        box[3] - box[1] < 1.2 * size &&
        (box[1] + box[3]) / 2 > base - 0.1 * size &&
        (box[1] + box[3]) / 2 < base + 0.8 * size
    );
    if (mark) found.push({ line, mark });
  }
  for (const { line, mark } of found) {
    const isAlone = !found.some(
      other =>
        other.mark !== mark &&
        Math.abs(other.mark.box[0] - mark.box[0]) < 1.5 &&
        Math.abs(widthOf(other.mark.box) - widthOf(mark.box)) < 0.6 &&
        Math.abs(heightOf(other.mark.box) - heightOf(mark.box)) < 0.6
    );
    if (isAlone) continue;
    line.bullet = {
      mark: '',
      kind: 'drawn',
      count: 0,
      u0: mark.box[0],
      textAt: line.u0,
      isBox: isDrawnBox(mark)
    };
  }
}

/** The place of a sign as the eye sees it: in the middle of the small letters. */
const signBox = ({ u0, u1, base, size }) => [u0, base + 0.15 * size, u1, base + 0.5 * size];

const itemOf = (line, turn) => {
  const box =
    line.turn === 0
      ? [line.u0, line.v0, line.u1, line.v1]
      : boxAlong(turn, around(line.drawn.map(glyph => glyph.box)));
  return { box, order: line.order, line };
};

const atomItem = atom => ({ box: atom.box, order: atom.order ?? NO_ORDER, atom });

const isCrossing = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** Tables whose rows are only told apart by coloured stripes of one width. */
function stripedTablesOf(glyphs, { areas, sheet }, walls, state) {
  // A stripe can be drawn cell by cell.
  const joined = [];
  const flat = areas.filter(
    ({ isBlank, box }) => !isBlank && heightOf(box) > 7 && heightOf(box) < 60 && widthOf(box) > 7
  );
  if (flat.length > 3000) return [];
  for (const { box } of [...flat].sort((a, b) => a.box[0] - b.box[0])) {
    const stripe = joined.find(
      ({ box: own }) =>
        Math.abs(own[1] - box[1]) < 1 && Math.abs(own[3] - box[3]) < 1 && box[0] < own[2] + 2
    );
    if (stripe) stripe.box = around([stripe.box, box]);
    else joined.push({ box });
  }
  const stripes = joined
    .filter(({ box }) => widthOf(box) > 0.3 * widthOf(sheet))
    .sort((a, b) => b.box[3] - a.box[3]);
  if (stripes.length < 2 || stripes.length > 300) return [];
  const within = area =>
    glyphs.filter(({ turn, form, u0, base }) => !turn && !form && isInside(area, u0, base, 1));
  // The name of a table between two stripes: the next one starts there.
  const isNamed = (above, below) =>
    above[1] - below[3] > 20 &&
    linesOf(within([above[0], below[3], above[2], above[1]]), walls).lines.some(({ text }) =>
      TABLE_NAME.test(text)
    );
  const regions = [];
  for (const { box } of stripes) {
    const region = regions.find(
      ({ box: own, height }) =>
        Math.abs(own[0] - box[0]) < 3 &&
        Math.abs(own[2] - box[2]) < 3 &&
        own[1] - box[3] < 2.7 * height &&
        !isNamed(own, box)
    );
    if (region) region.box = around([region.box, box]);
    else regions.push({ box, height: heightOf(box) });
  }
  const found = [];
  for (const { box, height } of regions) {
    const own = within(box);
    const { lines } = linesOf(own, walls);
    // The last row can be one without a colour: numbers right below.
    const after = linesOf(within([box[0], box[1] - 1.1 * height, box[2], box[1] - 2]), walls).lines;
    const lowest = after.filter(({ text }) => isNumeric(text)).map(({ base }) => base);
    if (lowest.length > 1) {
      const row = after.filter(({ base, size }) => Math.abs(base - lowest[0]) < 0.9 * size);
      addTo(lines, row);
      addTo(
        own,
        row.flatMap(line => line.glyphs)
      );
    }
    const isAlone = line =>
      !lines.some(other => other !== line && Math.abs(other.base - line.base) < 0.4 * line.size);
    const spans = [];
    const beside = lines.filter(line => !isAlone(line)).sort((a, b) => a.u0 - b.u0);
    for (const { u0, u1 } of beside) {
      const span = last(spans);
      if (span && u0 < span[1] + 3) span[1] = Math.max(span[1], u1);
      else spans.push([u0, u1]);
    }
    // A text between the lines of the numbers beside it, unless it reaches over several columns.
    for (const { u0, u1 } of lines.filter(isAlone)) {
      const over = spans.filter(([from, to]) => u0 < to + 3 && u1 > from - 3);
      if (over.length > 1) continue;
      if (over.length)
        [over[0][0], over[0][1]] = [Math.min(over[0][0], u0), Math.max(over[0][1], u1)];
      else spans.push([u0, u1]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    const numbers = beside.filter(({ text }) => isNumeric(text)).length;
    if (spans.length < 3 || numbers < 0.5 * beside.length || lines.length > 4000) continue;
    const columns = spans.map(() => []);
    for (const line of lines) {
      const at = spans.findIndex(([, to]) => line.u0 < to);
      columns[Math.max(0, at)].push(itemOf(line, state.turn));
    }
    // The edges of the stripes part the rows.
    const edges = stripes
      .filter(({ box: stripe }) => stripe[1] > box[1] - 1 && stripe[3] < box[3] + 1)
      .flatMap(({ box: stripe }) => [stripe[1], stripe[3]])
      .map(at => ({ at, from: box[0], to: box[2] }));
    const table = textTableOf(columns.flat(), columns, {
      level: edges,
      isSure: true,
      isStriped: true,
      fewest: 2
    });
    if (table) found.push({ ...table.atom, order: table.order, glyphs: own });
  }
  return found;
}

/** Whether bars of different lengths start at one line in a box: its numbers are those of a chart. */
function isBarChart(areas, box) {
  const bars = areas.filter(
    ({ isBlank, box: own }) =>
      !isBlank &&
      heightOf(own) > 4 &&
      heightOf(own) < 50 &&
      widthOf(own) > 10 &&
      shareInside(own, box) > 0.8
  );
  const isOne = side =>
    bars.some(({ box: bar }) => {
      const same = bars.filter(({ box: own }) => Math.abs(own[side] - bar[side]) < 1);
      return new Set(same.map(({ box: own }) => Math.round(widthOf(own) / 4))).size > 3;
    });
  return bars.length > 3 && bars.length < 500 && (isOne(0) || isOne(2));
}

/** Whether a grid has lines on all sides and text in its cells, unlike the lines behind a chart. */
function isFull({ level, upright, box }, glyphs) {
  const long = (rules, length) =>
    rules.filter(({ from, to, isEdge }) => !isEdge && to - from > 0.7 * length).length;
  const [rows, inner] = [long(level, widthOf(box)), long(upright, heightOf(box))];
  // The sides of a table of coloured rows are where the colour ends, with no line along them.
  const sides = [box[0], box[2]].filter(side =>
    upright.some(
      ({ at, from, to, isEdge }) =>
        isEdge && Math.abs(at - side) < 2 && to - from > 0.7 * heightOf(box)
    )
  ).length;
  const columns = inner > 1 ? inner + sides : inner;
  if (rows < 4 || columns < 3) return false;
  const inside = glyphs.filter(({ isSpace, u0, base }) => !isSpace && isInside(box, u0, base));
  if (inside.length > rows * columns) return true;
  // A form to fill in has little text, but a number or name in nearly every row.
  const steps = level
    .filter(({ from, to }) => to - from > 0.7 * widthOf(box))
    .map(({ at }) => at)
    .sort((a, b) => a - b);
  const used = steps.filter(
    (at, index) => index > 0 && inside.some(({ base }) => base < at && base > steps[index - 1])
  );
  return columns > 3 && used.length > 0.8 * (steps.length - 1);
}

/**
 * The row of names right above the first line of a table whose first row below it has values,
 * or has a line like it below every row and as many texts at the same places.
 */
function headAbove(values, above, isRuled) {
  if (!above.length) return [];
  const low = leastOf(above.map(({ base }) => base));
  const row = above.filter(({ base, size }) => base - low < 0.4 * size);
  const isName = ({ text }) => text.length < 40 && (/\p{L}{2}/u.test(text) || /^\d{4}$/.test(text));
  if (row.length < 3 || !row.every(isName)) return [];
  if (values.filter(({ text }) => isNumeric(text)).length >= 0.5 * values.length)
    return Math.abs(row.length - values.length) < 2 ? row : [];
  const isLevel = (some, others) =>
    some.every(({ u0 }) => others.some(other => Math.abs(other.u0 - u0) < 3));
  const isHead =
    !values.every(isBold) &&
    (isRuled || row.every(isBold)) &&
    isLevel(row, values) &&
    isLevel(values, row);
  return isHead ? row : [];
}

/**
 * The places of the names in a head, moved so that no word below is cut: an amount can start
 * left of the name of its column. Null when they are not the columns of what stands below.
 */
function partedBetween(places, below) {
  const words = wordsOf(below).map(word => [word[0].u0, last(word).u1]);
  const spans = places.map(place => [...place]);
  const isApart = spans.slice(1).every((span, no) => {
    const isIn = ([u0, u1]) => u0 < span[0] - 3.2 && u1 > span[0] - 2.8;
    for (let step = 0; step < 4 && words.some(isIn); step += 1)
      span[0] = leastOf(words.filter(isIn).map(([u0]) => u0)) + 1;
    return !words.some(isIn) && span[0] - 3 > spans[no][0];
  });
  return isApart ? spans : null;
}

/**
 * Tables with nothing but level lines: one above and one below the head, one at
 * the end. The head tells where the columns are.
 */
function openTablesOf(glyphs, rules, walls, state) {
  const long = rules.level
    .filter(({ from, to, isEdge }) => !isEdge && to - from > 0.25 * widthOf(state.parts.sheet))
    .sort((a, b) => b.at - a.at);
  if (long.length < 3 || long.length > 300) return [];
  const isLike = (a, b) => Math.abs(a.from - b.from) < 5 && Math.abs(a.to - b.to) < 5;
  const found = [];
  let end = Infinity;
  for (const [index, top] of long.entries()) {
    if (top.at >= end) continue;
    const below = long.slice(index + 1).filter(rule => isLike(rule, top));
    const [head] = below;
    if (!head || top.at - head.at < 8 || top.at - head.at > 70) continue;
    // The last line that still has text of the table above it.
    const inside = (from, to) =>
      glyphs.filter(
        ({ turn, form, u0, base }) =>
          !turn && !form && base < from && base > to && u0 > top.from - 3 && u0 < top.to + 3
      );
    const heads = linesOf(inside(top.at, head.at), walls).lines;
    if (heads.length < 3) continue;
    // Values below the first line: the names of the columns stand above it, without a line of theirs.
    const names = headAbove(
      heads,
      linesOf(inside(2 * top.at - head.at, top.at), walls).lines,
      below.length > 2
    );
    const high = names.length ? mostOf(names.map(({ v1 }) => v1)) + 1 : top.at;
    addTo(heads, names);
    const places = [];
    for (const { u0, u1 } of [...heads].sort((a, b) => a.u0 - b.u0)) {
      const span = last(places);
      if (span && u0 < span[1] + 4) span[1] = Math.max(span[1], u1);
      else places.push([u0, u1]);
    }
    if (places.length < 3) continue;
    const lowest = last(below).at;
    // The names of the rows can stand without a head.
    const left = inside(head.at, lowest).filter(({ u1 }) => u1 < places[0][0] - 12);
    if (left.length > 2) places.unshift([leastOf(left.map(({ u0 }) => u0)), places[0][0] - 12]);
    for (const low of below.slice(1).reverse()) {
      const own = inside(high, low.at);
      const spans = partedBetween(
        places,
        own.filter(({ base }) => base < head.at)
      );
      if (!spans) continue;
      const parted = spans
        .slice(1)
        .map(([from]) => ({ u: from - 3, v0: lowest, v1: high }))
        .concat(walls);
      const { lines } = linesOf(own, parted);
      const columns = spans.map(() => []);
      // The name of the next table among them: the line is one of that table.
      if (lines.some(({ text }) => TABLE_NAME.test(text))) continue;
      const isFit = lines.every(line => {
        const at = spans.findIndex(
          (span, no) => line.u0 > span[0] - 12 && line.u1 < (spans[no + 1]?.[0] ?? top.to + 6)
        );
        if (at < 0) return false;
        columns[at].push(itemOf(line, state.turn));
        return true;
      });
      const isFilled = columns.every(column => column.length > 1);
      if (!isFit || !isFilled || lines.length < 3 * spans.length) continue;
      const items = columns.flat();
      const table = textTableOf(items, columns, { level: rules.level, isSure: true });
      if (!table) continue;
      found.push({ ...table.atom, order: table.order, glyphs: own });
      end = low.at;
      break;
    }
  }
  return found;
}

/** Letters that follow each other without a gap. */
function wordsOf(glyphs) {
  const words = [];
  for (const glyph of glyphs) {
    const word = last(words);
    const before = word && last(word);
    const isNext =
      before &&
      !glyph.isSpace &&
      !before.isSpace &&
      !glyph.form &&
      !before.form &&
      glyph.turn === 0 &&
      before.turn === 0 &&
      Math.abs(glyph.base - before.base) < 0.1 * glyph.size &&
      Math.abs(glyph.u0 - before.u1) < 0.12 * glyph.size;
    if (isNext) word.push(glyph);
    else words.push([glyph]);
  }
  return words;
}

/** Whether a cell has a name that runs up or down the page, whose lines are no rows. */
const isUpright = ({ glyphs }) => glyphs.some(({ turn, isSpace }) => turn && !isSpace);

/** A cell over several rows with one line in each of them is as many cells: only a line is missing. */
function splitSpans(table, walls) {
  const { cells } = table;
  const rows = new Map();
  for (const { row, rowSpan, box } of cells) {
    if (rowSpan > 1) continue;
    const range = rows.get(row) || [Infinity, -Infinity];
    rows.set(row, [Math.min(range[0], box[1]), Math.max(range[1], box[3])]);
  }
  const split = cells.flatMap(cell => {
    if (cell.rowSpan < 2 || !cell.glyphs.length || isUpright(cell)) return [cell];
    const { lines } = linesOf(cell.glyphs, walls);
    if (lines.length < cell.rowSpan - 1) return [cell];
    const own = lines.map(line => {
      const middle = line.base + 0.3 * line.size;
      for (let row = cell.row; row < cell.row + cell.rowSpan; row += 1) {
        const range = rows.get(row);
        if (range && middle > range[0] && middle < range[1]) return row;
      }
      return -1;
    });
    const named = [...new Set(own)];
    if (own.includes(-1)) return [cell];
    if (named.length < lines.length || lines.length !== cell.rowSpan) {
      // The names of all rows, some of them over several lines: each starts level with its values.
      const isLevel = row => {
        const { base, size } = lines[own.indexOf(row)];
        return cells.some(
          other =>
            other !== cell &&
            other.row === row &&
            other.glyphs.some(glyph => !glyph.isSpace && Math.abs(glyph.base - base) < 0.12 * size)
        );
      };
      if (named.length < Math.max(3, 0.8 * cell.rowSpan) || !named.every(isLevel)) return [cell];
    }
    return Array.from({ length: cell.rowSpan }, (_, at) => cell.row + at).flatMap(row => {
      if (!rows.has(row)) return [];
      const [low, high] = rows.get(row);
      const box = [cell.box[0], low, cell.box[2], high];
      const glyphs = lines.flatMap((line, no) => (own[no] === row ? line.glyphs : []));
      return [{ ...cell, row, rowSpan: 1, glyphs, box }];
    });
  });
  return { ...table, cells: split };
}

/** The words of a line with gaps between them that are wider than those in a number. */
function piecesOf(glyphs) {
  const sorted = [...glyphs].sort((a, b) => a.u0 - b.u0);
  const pieces = [];
  sorted.forEach((glyph, index) => {
    // `1 234 567`, `– 1,2` and `n. a.` have gaps of their own, narrower than those of columns.
    if (!index || glyph.u0 - sorted[index - 1].u1 > 0.6 * glyph.size) pieces.push([]);
    last(pieces).push(glyph);
  });
  return pieces;
}

const VALUE = /^(?:\(?[-–+±]?[\d.,]+%?\)?|[-–—.xX*…/]|n\.?a\.?)$/;
const isValue = piece => VALUE.test(piece.map(({ char }) => char).join(''));

/** The lines of a cell over several columns, and which of them has something in several of them. */
function linesAcross({ starts }, cell) {
  const edges = starts.filter(({ at }) => at >= cell.column && at < cell.column + cell.colSpan);
  const columnAt = piece => {
    const middle = (piece[0].u0 + last(piece).u1) / 2;
    let found = edges[0];
    for (const edge of edges) if (middle >= edge.u) found = edge;
    return found.at;
  };
  const isAcross = piece =>
    !isValue(piece) &&
    edges
      .slice(1)
      .some(({ u }) => piece[0].u0 < u - piece[0].size && last(piece).u1 > u + piece[0].size);
  const lines = piecesByLine(cell.glyphs).map(pieces => {
    const columns = pieces.map(columnAt);
    const isWhole = pieces.some(isAcross);
    const isParted =
      !isWhole &&
      new Set(columns).size > 1 &&
      new Set(columns).size >= 0.8 * pieces.length &&
      pieces.some((piece, at) => columns[at] > cell.column && isValue(piece));
    return { pieces, columns, isWhole, isParted };
  });
  return { edges, lines };
}

/** A row whose values stand in one cell with a text over all columns is as many rows. */
function partRows(table) {
  let added = 0;
  const cells = [];
  for (let row = 0; row < table.rows; row += 1) {
    const own = table.cells.filter(cell => cell.row === row);
    const moved = () => own.map(cell => ({ ...cell, row: row + added }));
    const isPlain = own.every(({ rowSpan }) => rowSpan === 1) && !own.some(isUpright);
    const mixed =
      row > 0 &&
      isPlain &&
      own.find(cell => {
        if (cell.colSpan < 2) return false;
        const { lines } = linesAcross(table, cell);
        return lines.some(({ isParted }) => isParted) && lines.some(({ isWhole }) => isWhole);
      });
    if (!mixed) {
      addTo(cells, moved());
      continue;
    }
    const runs = [];
    for (const line of linesAcross(table, mixed).lines) {
      const [{ base, size }] = line.pieces[0];
      if (last(runs)?.isWhole !== line.isWhole)
        runs.push({ isWhole: line.isWhole, top: base + size });
      last(runs).low = base;
    }
    const cuts = runs.slice(1).map(({ top }, at) => (top + runs[at].low) / 2);
    runs.forEach((_, at) => {
      const [high, low] = [cuts[at - 1] ?? Infinity, cuts[at] ?? -Infinity];
      for (const cell of own) {
        const [l, b, r, t] = cell.box;
        cells.push({
          ...cell,
          row: row + added + at,
          box: [l, Math.max(b, low), r, Math.min(t, high)],
          glyphs: cell.glyphs.filter(({ base }) => base < high && base >= low)
        });
      }
    });
    added += runs.length - 1;
  }
  return added ? { ...table, cells, rows: table.rows + added } : table;
}

/**
 * Rows without upright lines get the columns of the others: what stands apart in most lines of
 * such a cell stands in one column each.
 */
function splitColumns(table) {
  const cells = table.cells.flatMap(cell => {
    if (cell.colSpan < 2 || !cell.row || cell.rowSpan > 1 || isUpright(cell)) return [cell];
    const { edges, lines } = linesAcross(table, cell);
    const parted = lines.filter(({ isParted }) => isParted);
    if (!parted.length || lines.some(({ isWhole }) => isWhole)) return [cell];
    if (parted.length < 0.6 * lines.length) return [cell];
    return edges.map(({ at, u }, index) => ({
      ...cell,
      column: at,
      colSpan: (edges[index + 1]?.at ?? cell.column + cell.colSpan) - at,
      glyphs: lines.flatMap(({ pieces, columns }) =>
        pieces.filter((_, no) => columns[no] === at).flat()
      ),
      box: [u, cell.box[1], edges[index + 1]?.u ?? cell.box[2], cell.box[3]]
    }));
  });
  return cells.length > table.cells.length ? { ...table, cells } : table;
}

/** A grid without the lines through or right below words: struck out or underlined. */
function withoutStrikes(grid, glyphs) {
  const isLong = ({ from, to }) => to - from > 0.3 * widthOf(grid.box);
  if (grid.level.every(isLong)) return grid;
  const rows = new Map();
  let largest = 0;
  for (const glyph of glyphs) {
    if (glyph.isSpace || glyph.turn) continue;
    largest = Math.max(largest, glyph.size);
    const row = Math.floor(glyph.base / 10);
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push(glyph);
  }
  const level = grid.level.filter(rule => {
    if (isLong(rule)) return true;
    const { at, from, to } = rule;
    const near = [];
    const top = Math.floor((at + 0.2 * largest) / 10);
    for (let row = Math.floor((at - 0.5 * largest) / 10); row <= top; row += 1)
      addTo(near, rows.get(row) || []);
    const own = near.filter(
      ({ u0, u1, base, size }) =>
        u0 > from - 2 && u1 < to + 2 && at > base - 0.2 * size && at < base + 0.5 * size
    );
    if (own.length < 2) return true;
    const covered = own.reduce((sum, { u0, u1 }) => sum + u1 - u0, 0);
    return covered < 0.75 * (to - from);
  });
  return level.length === grid.level.length ? grid : { ...grid, level };
}

/** A grid without the ends of bars and grounds in its cells: only its lines part it. */
function withoutEdges(grid, glyphs) {
  const usual = median(glyphs.map(({ size }) => size)) || 10;
  const isWide = ({ from, to }) => to - from > 0.7 * widthOf(grid.box);
  const rows = grid.level.filter(rule => !rule.isEdge && isWide(rule));
  // No row fits between a line over the whole table and the ground of some words next to it.
  const isGround = rule =>
    rule.isEdge &&
    !isWide(rule) &&
    rows.some(({ at }) => Math.abs(at - rule.at) < 1.2 * usual) &&
    grid.upright.some(
      ({ isEdge, at, from, to }) =>
        !isEdge && at > rule.from + 2 && at < rule.to - 2 && from < rule.at - 2 && to > rule.at + 2
    );
  const grounds = rows.length < 4 ? [] : grid.level.filter(isGround);
  const level = grid.level.filter(rule => !grounds.includes(rule));
  const lines = grid.upright.filter(({ isEdge }) => !isEdge);
  const upright = grid.upright.filter(({ isEdge, at, from, to }) => {
    if (!isEdge || lines.some(line => Math.abs(line.at - at) < 2)) return true;
    const ends = grounds.filter(
      rule => Math.min(Math.abs(rule.at - from), Math.abs(rule.at - to)) < 2
    );
    if (ends.some(rule => Math.min(Math.abs(rule.from - at), Math.abs(rule.to - at)) < 2))
      return false;
    return lines.length < 4 || to - from > 3 * usual;
  });
  return { ...grid, upright, level };
}

/** In the one row that is not full, a cell reaches to the next one: only a line stands too far left. */
function closeGap(cells) {
  const rows = new Map();
  let columns = 0;
  for (const cell of cells) {
    columns = Math.max(columns, cell.column + cell.colSpan);
    for (let row = cell.row; row < cell.row + cell.rowSpan; row += 1)
      rows.set(row, [...(rows.get(row) || []), cell]);
  }
  const widthIn = own => own.reduce((sum, { colSpan }) => sum + colSpan, 0);
  const short = [...rows.values()].filter(own => widthIn(own) < columns);
  if (rows.size < 4 || short.length !== 1 || short[0].some(({ rowSpan }) => rowSpan > 1)) return;
  const row = short[0].sort((a, b) => a.column - b.column);
  row.forEach((cell, at) => {
    cell.colSpan = (row[at + 1]?.column ?? columns) - cell.column;
  });
}

/**
 * `men`, `women`, `all` in one cell over six columns, each in the place of its own column: nobody
 * drew the lines between them. Each of them names one column.
 */
function splitNames(table) {
  const { cells } = table;
  const columns = new Map();
  for (const { column, colSpan, box, glyphs } of cells) {
    if (colSpan > 1 || !glyphs.some(({ isSpace }) => !isSpace)) continue;
    const own = columns.get(column) || { from: box[0], to: box[2], count: 0 };
    own.count += 1;
    columns.set(column, own);
  }
  const split = cells.flatMap(cell => {
    const { column, colSpan, rowSpan, box } = cell;
    const drawn = cell.glyphs.filter(({ isSpace }) => !isSpace);
    if (colSpan < 2 || rowSpan > 1 || drawn.length < 2 || drawn.some(({ turn }) => turn))
      return [cell];
    const bases = drawn.map(({ base }) => base);
    if (mostOf(bases) - leastOf(bases) > 0.3 * drawn[0].size) return [cell];
    const pieces = [];
    for (const glyph of [...drawn].sort((a, b) => a.u0 - b.u0)) {
      const before = last(pieces)?.at(-1);
      if (!before || glyph.u0 - before.u1 > 2 * glyph.size) pieces.push([]);
      last(pieces).push(glyph);
    }
    if (pieces.length < 2) return [cell];
    const places = pieces.map(piece => {
      const [from, to] = [piece[0].u0, last(piece).u1];
      for (let at = column; at < column + colSpan; at += 1) {
        const own = columns.get(at);
        if (own?.count > 2 && from > own.from - 2 && to < own.to + 2) return at;
      }
      return -1;
    });
    if (places.includes(-1) || new Set(places).size < places.length) return [cell];
    return pieces.map((glyphs, at) => {
      const { from, to } = columns.get(places[at]);
      return { ...cell, column: places[at], colSpan: 1, glyphs, box: [from, box[1], to, box[3]] };
    });
  });
  return split.length === cells.length ? table : { ...table, cells: split };
}

/** Level lines of one length reach beyond the outer upright ones: the table is open at its sides. */
function withSides(grid, glyphs) {
  const { level, upright } = grid;
  if (!upright.some(({ from, to }) => to - from > 0.5 * heightOf(grid.box))) return grid;
  // A line can be drawn cell by cell.
  const whole = [];
  for (const { at, from, to } of [...level].sort((a, b) => a.from - b.from)) {
    const line = whole.find(own => Math.abs(own.at - at) < 1 && from < own.to + 2);
    if (line) line.to = Math.max(line.to, to);
    else whole.push({ at, from, to });
  }
  const long = whole.filter(({ from, to }) => to - from > 0.95 * widthOf(grid.box));
  if (long.length < 3) return grid;
  const l = leastOf(long.map(({ from }) => from));
  const r = mostOf(long.map(({ to }) => to));
  const low = leastOf([...long.map(({ at }) => at), ...upright.map(({ from }) => from)]);
  const high = mostOf([...long.map(({ at }) => at), ...upright.map(({ to }) => to)]);
  const places = upright.map(({ at }) => at);
  const isWritten = (from, to) =>
    glyphs.filter(
      ({ isSpace, turn, u0, base }) =>
        !isSpace && !turn && isInside([from, low, to, high], u0, base)
    ).length > 3;
  const sides = [
    [l, l, leastOf(places)],
    [r, mostOf(places), r]
  ].flatMap(([at, from, to]) =>
    to - from > 15 && isWritten(from, to) ? [{ at, from: low, to: high }] : []
  );
  if (!sides.length) return grid;
  const ends = [low, high].flatMap(at =>
    long.some(line => Math.abs(line.at - at) < 6) ? [] : [{ at, from: l, to: r }]
  );
  return { ...grid, level: [...level, ...ends], upright: [...upright, ...sides] };
}

/** Where each column starts, by the cells that begin with it. */
function startsOf(cells, columns) {
  const starts = [];
  for (let at = 0; at < columns; at += 1) {
    const own = cells.filter(({ column }) => column === at);
    if (own.length) starts.push({ at, u: median(own.map(({ box }) => box[0])) });
  }
  return starts;
}

/** A table without the boxes to tick that stand in it has lost what it is about. */
const losesTick = (box, own, glyphs) =>
  glyphs.some(
    glyph => glyph.form?.tick && shareInside(glyph.place, box) > 0.5 && !own.includes(glyph)
  );

/** Drawings and photos that make the fields around them the parts of a sheet. */
const DRAWINGS = 10;

/** The frame of a drawn sheet: few large fields, and drawings or photos with their texts in them. */
function isSheetFrame({ cells }, grid, figures, sheet) {
  if (areaOf(grid.box) < 0.75 * areaOf(sheet)) return false;
  const large = cells.filter(({ box }) => areaOf(box) > 0.05 * areaOf(sheet));
  const size = large.reduce((sum, { box }) => sum + areaOf(box), 0);
  if (size < 0.7 * areaOf(grid.box)) return false;
  const shown = figures.filter(({ box }) => areaOf(box) > 0.002 * areaOf(sheet));
  const counts = large.map(
    ({ box }) => shown.filter(own => shareInside(own.box, box) > 0.9).length
  );
  return mostOf(counts) > 1 && counts.reduce((sum, count) => sum + count, 0) >= DRAWINGS;
}

/** A grid as a table with its glyphs, or null when it only frames or parts text. */
function tableIn(all, glyphs, fields, turn) {
  const grid = withoutEdges(withoutStrikes(all, glyphs), glyphs);
  const found = cellsOf(grid);
  if (!found) return null;
  // Lines that go through words belong to a drawing.
  const crossed = glyphs.filter(({ isSpace, form, turn, u0, u1, base, size }) => {
    if (isSpace || form || turn !== 0) return false;
    const room = 0.2 * (u1 - u0);
    return (
      grid.upright.some(
        ({ at, from, to }) =>
          // A value that is too long reaches over the edge of its table.
          at > grid.box[0] + 3 &&
          at < grid.box[2] - 3 &&
          at > u0 + room &&
          at < u1 - room &&
          from < base &&
          to > base + 0.4 * size
      ) ||
      grid.level.some(
        ({ at, from, to }) =>
          at > base + 0.12 * size && at < base + 0.4 * size && from < u0 && to > u1
      )
    );
  }).length;
  if (
    crossed > 3 &&
    crossed > 0.007 * glyphs.filter(({ u0, base }) => isInside(grid.box, u0, base)).length
  ) {
    return null;
  }
  const { cells } = found;
  if (cells.length < 2) return { cells, isTable: false, found };
  const finder = cellFinder(found);
  for (const cell of cells) cell.glyphs = [];
  let inside = 0;
  for (const word of wordsOf(glyphs)) {
    const places = word.map(glyph => finder(...placeOf(glyph, turn)));
    // A word that reaches over a line stays in one cell.
    const count = cell => places.filter(place => place === cell).length;
    const main = places.reduce(
      (best, cell) => (count(cell) > count(best) ? cell : best),
      places[0]
    );
    if (!main) continue;
    for (const glyph of word) {
      main.glyphs.push(glyph);
      if (!glyph.isSpace) inside += 1;
    }
  }
  if (!inside) return null;
  // Lines that part the words of a sentence are the edges of pictures and grounds.
  const place = new Map(cells.flatMap(cell => cell.glyphs.map(glyph => [glyph, cell])));
  let torn = 0;
  glyphs.forEach((glyph, index) => {
    const before = glyphs[index - 1]?.isSpace ? glyphs[index - 2] : glyphs[index - 1];
    if (!before || !/\p{L}/u.test(glyph.char) || !/\p{L}/u.test(before.char)) return;
    if (Math.abs(before.base - glyph.base) > 0.1 * glyph.size) return;
    const gap = glyph.u0 - before.u1;
    const [a, b] = [place.get(before), place.get(glyph)];
    if (gap >= 0 && gap < 0.35 * glyph.size && a && b && a !== b) torn += 1;
  });
  if (torn > 2 && torn > 0.05 * cells.length) return null;
  // A field to fill in is as good as a text.
  const hasText = cell =>
    cell.glyphs.some(({ isSpace }) => !isSpace) ||
    fields.some(({ box: [l, b, r, t] }) => isInside(cell.box, (l + r) / 2, (b + t) / 2));
  const kept = cells.filter(
    cell => hasText(cell) || (widthOf(cell.box) > 7 && heightOf(cell.box) > 5)
  );
  // Rows and columns without any text are gaps, or lines nobody has written on.
  for (const [at, span] of [
    ['row', 'rowSpan'],
    ['column', 'colSpan']
  ]) {
    const used = new Set(kept.filter(hasText).map(cell => cell[at]));
    for (const cell of [...kept]) {
      if (used.has(cell[at]) || hasText(cell)) continue;
      if (cell[span] === 1) kept.splice(kept.indexOf(cell), 1);
    }
  }
  compact(kept);
  closeGap(kept);
  const full = kept.filter(hasText);
  const rows = mostOf(kept.map(({ row, rowSpan }) => row + rowSpan));
  const columns = mostOf(kept.map(({ column, colSpan }) => column + colSpan));
  const rowsUsed = new Set(full.map(({ row }) => row)).size;
  const columnsUsed = new Set(full.map(({ column }) => column)).size;
  // Rows with one text over all columns are lines on a coloured ground.
  const byRow = new Map();
  for (const cell of full) byRow.set(cell.row, [...(byRow.get(cell.row) || []), cell]);
  const single = [...byRow.values()].filter(
    own => own.length === 1 && own[0].colSpan > 1 && own[0].colSpan >= 0.5 * columns
  ).length;
  const longest = mostOf(full.map(cell => cell.glyphs.filter(({ isSpace }) => !isSpace).length));
  const named = full.filter(
    cell =>
      cell.glyphs.some(({ form }) => form && form.fieldType !== 'Btn') &&
      cell.glyphs.some(({ isSpace, form }) => !isSpace && !form)
  ).length;
  // A list to fill in: only its head and the names of its rows are printed.
  const isToFill =
    kept.filter(({ row }) => row === 0).every(hasText) &&
    kept.filter(({ column }) => column === 0).every(hasText);
  // Nearly all the text in one column: the others are margins.
  const perColumn = new Map();
  for (const { column, glyphs: own } of full) {
    const letters = own.filter(({ isSpace }) => !isSpace).length;
    perColumn.set(column, (perColumn.get(column) || 0) + letters);
  }
  const isMargin = inside > 300 && mostOf(perColumn.values()) > 0.9 * inside;
  // Boxes to tick, each with its name beside it.
  const isOptions =
    columns === 2 &&
    full.every(
      ({ column, colSpan, glyphs: own }) =>
        column > 0 ||
        colSpan > 1 ||
        own.every(({ isSpace, form }) => isSpace || form?.fieldType === 'Btn')
    );
  // Lines on all sides and a short name above every column: a table with one long column.
  const heads = kept.filter(({ row }) => row === 0);
  const isNamed =
    heads.length >= 3 &&
    // A box drawn over one row parts a column that has one name.
    heads.reduce((sum, { colSpan }) => sum + colSpan, 0) === columns &&
    heads.every(cell => hasText(cell) && cell.glyphs.length < 40);
  // `1.2 | a long text | 5,60 €` in every row: a number and a value are no margins of the text.
  const isNumbered =
    columns >= 3 &&
    full.length >= 0.9 * kept.length &&
    full.every(
      ({ column, glyphs: own }) => column || /^\W?\d/.test(own.map(({ char }) => char).join(''))
    );
  // Below a name for each of two columns: numbers or short names, and what each of them stands for.
  const isKey =
    columns === 2 &&
    rows > 3 &&
    full.length === 2 * rows &&
    full.every(({ row, column, glyphs: own }) => {
      const text = own.map(({ char }) => char).join('');
      if (!row) return own.length < 40 && /\p{L}{3}/u.test(text);
      return (
        column > 0 || /^\s*\d{1,3}\s*$/.test(text) || (text.length < 40 && /\p{L}{3}/u.test(text))
      );
    });
  // A paragraph in every cell, and no name of a column or a row: boxes that touch each other.
  const isBoxes =
    full.length > 2 &&
    full.every(({ glyphs: own }) => own.filter(({ isSpace }) => !isSpace).length > 60);
  // Short names above cells whose lines are rows.
  const isBelowNames =
    heads.length === columns && heads.every(cell => hasText(cell) && cell.glyphs.length < 40);
  const long = isBelowNames
    ? full
        .filter(({ row }) => row)
        .map(cell => ({ cell, lines: linesOf(cell.glyphs, []).lines }))
        .filter(({ lines }) => lines.length)
    : [];
  const isInRows =
    rows === 2 &&
    long.length === columns &&
    !full.some(isUpright) &&
    isFullText(long, basesOf(long));
  // Questions with their answers to tick from the first line on, in fields of any width.
  const hasTick = ({ glyphs: own }) => own.some(({ form }) => form?.tick && !form.tick.isBlackened);
  const isQuestions =
    full.some(({ colSpan }) => colSpan > 1) &&
    full.some(cell => cell.row === 0 && hasTick(cell)) &&
    full.filter(hasTick).length >= 3;
  const isLayout =
    isBoxes ||
    isQuestions ||
    (isMargin && !isNamed && !isNumbered && !isKey) ||
    isOptions ||
    (longest > 900 && full.length <= 6) ||
    (longest > 0.5 * inside &&
      inside > 300 &&
      full.length <= 6 &&
      !isNamed &&
      !isNumbered &&
      !isInRows) ||
    (longest > 0.85 * inside && inside > 300 && !isNamed && !isInRows);
  const isTable =
    rows >= 2 &&
    columns >= 2 &&
    rowsUsed >= 2 &&
    columnsUsed >= 2 &&
    full.length >= 4 &&
    (full.length >= 0.25 * kept.length || isToFill) &&
    single <= 0.5 * byRow.size &&
    !(rows === 2 && kept.filter(({ row }) => row === 0).length === 1) &&
    // Boxes to fill in, each with its name inside.
    named < 0.4 * full.length &&
    !isLayout;
  const starts = startsOf(kept, columns);
  const isMeltedLayout = isLayout && rows === 2 && isMelted(long);
  return { cells: kept, rows, columns, isTable, inside, found, starts, isMelted: isMeltedLayout };
}

/**
 * A table without the rows above and below that hold the text of the page in one cell over all
 * columns: lines drawn around the page, or to a note beside it, made them a part of the table.
 */
function withoutPage(table, walls) {
  const isText = ({ glyphs }) => {
    const lines = glyphs.length ? linesOf(glyphs, walls).lines : [];
    return lines.filter(({ text }) => text.length > 5).length > 3;
  };
  let { cells } = table;
  const cut = [];
  const drop = gone => {
    addTo(cut, gone);
    cells = cells.filter(cell => !gone.includes(cell));
  };
  for (;;) {
    const from = leastOf(cells.map(({ row }) => row));
    const to = mostOf(cells.map(({ row, rowSpan }) => row + rowSpan));
    const end = mostOf(cells.map(({ column, colSpan }) => column + colSpan));
    const start = leastOf(cells.map(({ column }) => column));
    // A box beside all rows is no column.
    const beside = cells.find(
      ({ column, colSpan, rowSpan }) =>
        rowSpan === to - from && (column === start || column + colSpan === end)
    );
    const width = end - start - (beside?.colSpan || 0);
    const isAll = ({ colSpan }) => colSpan === width;
    const page = cells.find(
      cell =>
        cell !== beside &&
        isAll(cell) &&
        (cell.row === from || cell.row + cell.rowSpan === to) &&
        isText(cell)
    );
    if (!page || cells.length < 4) break;
    drop(beside ? [page, beside] : [page]);
  }
  if (!cut.length) return table;
  compact(cells);
  const columns = mostOf(cells.map(({ column, colSpan }) => column + colSpan));
  return {
    ...table,
    cells,
    cut,
    columns,
    rows: mostOf(cells.map(({ row, rowSpan }) => row + rowSpan)),
    starts: startsOf(cells, columns)
  };
}

/**
 * Cells that reach into rows with nothing else in them: a line was not drawn there.
 *
 * @returns {number} How many rows below are left over: they only held empty columns.
 */
function shortenCells(row, rows, at) {
  const isEmpty = ({ glyphs }) => glyphs.every(({ isSpace }) => isSpace);
  const long = row.filter(({ rowSpan }) => rowSpan > 1);
  if (!long.length) return 0;
  const reach = mostOf(long.map(({ rowSpan }) => rowSpan));
  const next = rows.slice(at + 1, at + reach);
  if (!next.every(own => own.every(isEmpty))) return 0;
  // Most columns reach down: the rows below are not there. Else the few that do end here.
  const isOne = long.length > 0.5 * row.length;
  if (isOne && long.some(({ rowSpan }) => rowSpan !== reach)) return 0;
  next.forEach((own, more) => {
    if (!isOne) {
      for (const cell of long.filter(({ rowSpan }) => rowSpan > more + 1))
        own.push({ ...cell, row: at + more + 1, rowSpan: 1, glyphs: [] });
      return;
    }
    for (const cell of own.splice(0))
      if (!row.some(({ column }) => column === cell.column))
        row.push({ ...cell, row: at, rowSpan: 1 });
  });
  for (const cell of long) cell.rowSpan = 1;
  row.sort((a, b) => a.column - b.column);
  return isOne ? next.length : 0;
}

/** Rows without a line between them: the texts of all columns stand beside each other. */
function splitRows(table, walls) {
  const rows = [];
  for (let row = 0; row < table.rows; row += 1) rows.push([]);
  for (const cell of table.cells) rows[cell.row].push(cell);
  let added = 0;
  let left = 0;
  const cells = [];
  for (const [at, row] of rows.entries()) {
    // A row that was only the lower part of the one above.
    if (left) {
      left -= 1;
      added -= 1;
      continue;
    }
    if (row.some(isUpright)) {
      for (const cell of row) cells.push({ ...cell, row: cell.row + added });
      continue;
    }
    left = shortenCells(row, rows, at);
    const lined = row.map(cell => ({
      cell,
      lines: cell.glyphs.length ? linesOf(cell.glyphs, walls).lines : []
    }));
    const start = added;
    for (const { cell } of lined) cell.row += start;
    const bases = [];
    const isPlain = row.every(({ rowSpan }) => rowSpan === 1);
    const filled = lined.filter(({ lines }) => lines.length);
    // `Fee for work of the town on` above `public sewers`, with a value beside both: one name.
    const names = filled[0]?.cell.column === 0 && filled[0].lines.length < 5 ? filled[0].lines : [];
    const hasValue = ({ base, size }) =>
      filled
        .slice(1)
        .some(({ lines }) =>
          lines.some(line => isNumeric(line.text) && Math.abs(line.base - base) < 0.4 * size)
        );
    const isOneName = names.some(
      (line, no) =>
        no && hasValue(line) && hasValue(names[no - 1]) && isOpenName(names[no - 1].text)
    );
    if (isPlain && isOneName) {
      addTo(
        cells,
        row.map(cell => ({ ...cell }))
      );
      continue;
    }
    const within =
      isPlain && (filled.length >= 0.4 * lined.length || filled.length > 2)
        ? rowsWithin(lined.map(({ lines }) => lines))
        : null;
    if (within) {
      const rowAt = within.map(levels => levels.map(({ base }) => base));
      const middle = (rowAt[0][0] + last(last(rowAt))) / 2;
      const height = rowAt[0][0] - last(last(rowAt));
      // Words in the middle of all rows, over fewer lines than there are rows, name all of them.
      const isShared = ({ lines }) =>
        lines.length > 0 &&
        lines.length <= 0.7 * within.length &&
        lines !== filled[0].lines &&
        lines.some(({ text }) => /\p{L}{3}/u.test(text)) &&
        !lines.some(({ text }) => isNumeric(text)) &&
        Math.abs((lines[0].base + last(lines).base) / 2 - middle) < 0.15 * height;
      const shared = lined.filter(isShared);
      for (const { cell } of shared) cells.push({ ...cell, rowSpan: within.length });
      within.forEach((levels, at) => {
        const own = levels.flatMap(({ entries }) => entries);
        const low = leastOf(own.map(({ line }) => line.v0));
        const top = mostOf(own.map(({ line }) => line.v1));
        lined.forEach((each, column) => {
          if (shared.includes(each)) return;
          const { cell } = each;
          const lines = own.filter(entry => entry.column === column).map(({ line }) => line);
          cells.push({
            ...cell,
            row: cell.row + at,
            box: [cell.box[0], low, cell.box[2], top],
            glyphs: lines.flatMap(({ glyphs }) => glyphs)
          });
        });
      });
      added += within.length - 1;
      continue;
    }
    if (isPlain && filled.length >= 2 && filled.length >= 0.6 * lined.length) {
      addTo(bases, basesOf(filled));
    }
    // Every line of text has something in nearly every column, and numbers beside words.
    const wide = bases.filter(({ count }) => count >= Math.max(2, 0.7 * filled.length)).length;
    const numbers = filled.filter(
      ({ lines }) =>
        lines.length >= 3 &&
        lines.filter(({ text }) => /^[\d\s.,%€+\-–/()x]+$/.test(text)).length > 0.7 * lines.length
    ).length;
    // Two rows are enough when every line of them is full: a name and its numbers.
    const isFullPair =
      bases.length === 2 &&
      bases.every(({ count }) => count === filled.length) &&
      filled[0].cell.column === 0 &&
      filled.slice(1).filter(({ lines }) => lines.every(({ text }) => isNumeric(text))).length > 1;
    // The same with the name of both rows, or of the group, on one line of its own.
    const values = filled.filter(
      ({ lines }) => lines.length === 2 && lines.every(({ text }) => isNumeric(text))
    ).length;
    const isNamedPair =
      bases.length === 2 &&
      values > 2 &&
      filled.every(
        ({ cell, lines }) =>
          (lines.length === 2 && lines.every(({ text }) => isNumeric(text))) ||
          (cell.column === 0 && lines.length === 1)
      );
    // A name and a number in every line, though not all columns have one there.
    const isInEach = own =>
      bases.every(({ base, size }) =>
        own.lines.some(line => Math.abs(line.base - base) <= 0.4 * size)
      );
    const isNamedRows =
      bases.length >= 3 &&
      filled[0].cell.column === 0 &&
      isInEach(filled[0]) &&
      filled.slice(1).some(own => isInEach(own) && own.lines.every(({ text }) => isNumeric(text)));
    if (
      isNamedPair ||
      isNamedRows ||
      isFullPair ||
      isFullText(filled, bases) ||
      (bases.length >= 3 && wide >= 0.8 * bases.length && numbers >= 1)
    ) {
      // Words over fewer lines than there are rows name all of these rows.
      const isGroup = ({ lines }) =>
        lines.length > 0 &&
        lines.length <= 0.7 * bases.length &&
        lines.some(({ text }) => /\p{L}{3}/u.test(text)) &&
        !lines.some(({ text }) => isNumeric(text));
      for (const own of lined.filter(isGroup)) {
        cells.push({ ...own.cell, rowSpan: bases.length });
      }
      bases.forEach(({ base, size }, at) => {
        for (const own of lined) {
          if (isGroup(own)) continue;
          const { cell, lines } = own;
          const level = lines.filter(line => Math.abs(line.base - base) <= 0.4 * size);
          cells.push({
            ...cell,
            row: cell.row + at,
            box: [cell.box[0], base - 0.3 * size, cell.box[2], base + size],
            glyphs: level.flatMap(({ glyphs }) => glyphs)
          });
        }
      });
      added += bases.length - 1;
    } else {
      table.isMelted ||= isPlain && isMelted(filled);
      addTo(cells, row);
    }
  }
  return { ...table, cells, rows: table.rows + added };
}

/** A text turned to the side, as one item. */
function turnedAtoms(lines, state, context) {
  const atoms = [];
  for (const turn of [1, 2, 3]) {
    const own = lines.filter(line => line.turn === turn).map(line => itemOf(line, state.turn));
    if (!own.length) continue;
    const size = median(own.map(({ line }) => line.size));
    for (const group of clustersOf(own, 1.1 * size)) {
      group.sort((a, b) => b.line.base - a.line.base || a.line.u0 - b.line.u0);
      const box = around(group.map(item => item.box));
      atoms.push({
        kind: 'group',
        box,
        isTurned: true,
        order: leastOf(group.map(({ order }) => order)),
        blocks: paragraphsOf(group, { ...context, level: [] }).map(block => ({
          ...block,
          isTurned: true
        }))
      });
    }
  }
  return atoms;
}

/**
 * Lines and atoms of a part of the page as blocks in reading order.
 *
 * @param {Object[]} glyphs
 * @param {Object[]} atoms
 * @param {Object[]} boxes - Frames and grounds, with text that is read in one go.
 */
/** Notes right beside the text stand as far from it as columns do. */
function widenMargin({ box, line }, margins = []) {
  for (const { gap, isRight, v0, v1 } of margins) {
    if (line.base < v0 || line.base > v1) continue;
    const room = 1.2 * line.size + 4;
    if (!isRight && box[2] < gap[0] + 1)
      box[2] = Math.max(box[0] + 1, Math.min(box[2], gap[1] - room));
    if (isRight && box[0] > gap[1] - 1)
      box[0] = Math.min(box[2] - 1, Math.max(box[0], gap[0] + room));
  }
}

/**
 * Whether a dot or a dash is one of several signs that are explained, as in a list of what the signs in
 * a table mean: they stand below each other, each with its words right of it. The signs of a plain
 * list are all alike, and of no meaning.
 */
function isExplained({ text, u0, u1, base, size }, lines) {
  if (!/^[_.…·=|–—-]+$/.test(text.trim())) return false;
  const wordsBeside = line =>
    lines.find(
      other =>
        Math.abs(other.base - line.base) < 0.3 * size &&
        other.u0 > line.u1 &&
        other.u0 - line.u1 < 8 * size &&
        /\p{L}{3}/u.test(other.text)
    );
  const own = wordsBeside({ u1, base });
  if (!own) return false;
  const others = lines.filter(
    line =>
      line.turn === 0 &&
      Math.abs(line.u0 - u0) < 1 &&
      Math.abs(line.base - base) < 12 * size &&
      line.text.trim().length <= 5 &&
      !LONE.test(line.text) &&
      Math.abs((wordsBeside(line)?.u0 ?? -99) - own.u0) < 1
  );
  return new Set(others.map(line => line.text.trim())).size > 1;
}

function layRegion(glyphs, atoms, boxes, state, context, notes) {
  const ticks = tickWalls(glyphs, state.parts.marks);
  const { lines, doubles } = linesOf(
    glyphs,
    ticks.length ? context.walls.concat(ticks) : context.walls
  );
  for (const { drawn } of doubles) for (const glyph of drawn) glyph.isExtra = true;
  // A dash beside numbers says that there is no value.
  const isNone = ({ text, base, size }) =>
    /^[-–—]$/.test(text) &&
    lines.some(
      other =>
        Math.abs(other.base - base) < 0.3 * size && /\d/.test(other.text) && isNumeric(other.text)
    );
  const isSign = line =>
    (context.isCell ? BLANK : LONE).test(line.text) && !isNone(line) && !isExplained(line, lines);
  for (const line of lines) {
    if (isSign(line)) for (const glyph of line.drawn) glyph.isExtra = true;
  }
  if (!context.isCell) {
    // A sign in another size than its text, or behind a line, comes as a line of its own.
    const signs = lines.filter(line => line.turn === 0 && BULLET.test(line.text));
    const boxes = signs.map(line => ({ box: signBox(line) }));
    markBullets(lines, [...boxes, ...state.parts.marks]);
  }
  const items = lines
    .filter(line => line.turn === 0 && !isSign(line))
    .map(line => itemOf(line, state.turn));
  for (const item of items) widenMargin(item, context.margins);
  const turned = turnedAtoms(
    lines.filter(line => !isSign(line)),
    state,
    context
  );
  const all = [...items, ...[...atoms, ...turned].map(atomItem)];
  return layItems(all, boxes, state, context, notes);
}

function layItems(all, boxes, state, context, notes) {
  let open = all;
  // The smallest boxes first: a box in a box is part of it.
  for (const box of [...boxes].sort((a, b) => areaOf(a) - areaOf(b))) {
    const inside = open.filter(item => shareInside(item.box, box) > 0.75);
    if (inside.length < 2 || inside.length === open.length) continue;
    const crossing = open.some(
      item => !inside.includes(item) && shareInside(item.box, box) > 0.25 && item.line
    );
    if (crossing) continue;
    const blocks = inOrder(inside, state, context, notes);
    // A coloured ground can reach into the gap between two columns; its text does not. The
    // cells of a grid stand side by side as they are.
    const [left, , right, top] = state.cells?.has(box) ? box : around(inside.map(item => item.box));
    const group = atomItem({
      kind: 'group',
      box: [Math.max(left, box[0]), box[1], Math.min(right, box[2]), Math.min(top, box[3])],
      order: leastOf(inside.map(({ order }) => order)),
      blocks
    });
    open = [...open.filter(item => !inside.includes(item)), group];
  }
  return inOrder(withNames(open, context), state, context, notes);
}

/** One name right above each of several boxes that stand side by side belongs into its box. */
function withNames(items, context) {
  const groups = items.filter(({ atom }) => atom?.kind === 'group' && !atom.isTurned);
  const gone = new Set();
  for (const first of groups) {
    const row = groups.filter(({ box }) => Math.abs(box[3] - first.box[3]) < 3);
    if (row[0] !== first || row.length < 2) continue;
    const names = row.map(({ box }) =>
      items.filter(
        ({ line, box: own }) =>
          line &&
          own[1] > box[3] - 3 &&
          own[1] - box[3] < 2 * line.size &&
          Math.min(own[2], box[2]) > Math.max(own[0], box[0])
      )
    );
    const isNamed = names.every(
      ([name, ...more], at) =>
        name && !more.length && name.line.text.length < 40 && name.box[2] < row[at].box[2] + 1
    );
    if (!isNamed || new Set(names.flat()).size < row.length) continue;
    row.forEach(({ atom, box }, at) => {
      const [name] = names[at];
      gone.add(name);
      atom.blocks = [...paragraphsOf([name], context), ...atom.blocks];
      box[3] = name.box[3];
    });
  }
  return items.filter(item => !gone.has(item));
}

/** The lines of a title in large letters, also when only some of them stand beside something. */
function joinTitles(blocks, { body }) {
  const result = [];
  for (const block of blocks) {
    const before = last(result);
    const [a, b] = [before?.lines && last(before.lines), block.lines?.[0]];
    const step = a && b ? a.base - b.base : 0;
    const isTitle =
      step > 0.8 * a?.size &&
      step < 1.3 * a?.size &&
      a.size > 1.5 * body &&
      Math.abs(a.size - b.size) < 0.03 * a.size &&
      Math.abs(a.u0 - b.u0) < 0.3 * a.size &&
      isBold(a) === isBold(b) &&
      sharesColor(a, b) &&
      !before.mark &&
      !block.mark &&
      before.lines.length + block.lines.length < 6 &&
      !/[.!?:;…]$/.test(a.text);
    if (isTitle) addTo(before.lines, block.lines);
    else result.push(block);
  }
  return result;
}

function inOrder(items, state, context, notes) {
  // What lies behind or over text has no place of its own: it comes before the text.
  const lines = items.filter(({ line }) => line);
  const behind = [];
  const placed = items.filter(item => {
    if (!item.atom || !['figure', 'link', 'form'].includes(item.atom.kind)) return true;
    const on = lines.filter(line => shareInside(line.box, item.box) > 0.5);
    const share = on.length ? 1 : 0;
    if (share) behind.push({ atom: item.atom, on });
    return !share;
  });
  const own = { ...context, count: placed.length };
  const blocks = joinTitles(
    pagesOf(placed, context.isCell ? null : state.fold)
      .flatMap(part => readingOrder(part, own, notes))
      .flatMap(group => paragraphsOf(group, own)),
    own
  );
  for (const { atom, on } of behind) {
    // A title at the top of a drawing names it.
    const isTitle = ({ line }) =>
      line.size > 1.8 * context.body && (line.v0 + line.v1) / 2 > atom.box[3] - line.size;
    const holds = own => block =>
      block.kind === 'text' && block.lines.some(line => own.some(item => item.line === line));
    const at = blocks.findIndex(holds(on.filter(item => !isTitle(item))));
    const title = blocks.findLastIndex(holds(on.filter(isTitle)));
    const isBelow = title >= 0 && (at < 0 || at > title);
    blocks.splice(isBelow ? title + 1 : Math.max(0, at), 0, atom);
  }
  finishTables(blocks, state, context);
  return blocks.flatMap(block => (block.kind === 'group' ? block.blocks : [block]));
}

/** Coloured bars, as behind a heading. One can be drawn in pieces beside each other. */
function barsOf({ areas }) {
  const pieces = areas
    .filter(({ isBlank, box }) => !isBlank && heightOf(box) > 7 && heightOf(box) < 40)
    .map(({ box }) => [...box])
    .sort((a, b) => a[0] - b[0]);
  if (pieces.length > 300) return [];
  const bars = [];
  for (const box of pieces) {
    const bar = bars.find(
      own =>
        Math.abs(own[1] - box[1]) < 1.5 && Math.abs(own[3] - box[3]) < 1.5 && box[0] < own[2] + 3
    );
    if (bar) bar[2] = Math.max(bar[2], box[2]);
    else bars.push(box);
  }
  return bars.filter(box => widthOf(box) > 100);
}

/** Coloured stripes of one width behind every other row of a table: they frame no text. */
function stripesOf({ areas, sheet }) {
  const flat = areas
    .filter(
      ({ isBlank, box }) =>
        !isBlank && heightOf(box) > 7 && heightOf(box) < 45 && widthOf(box) > 0.3 * widthOf(sheet)
    )
    .map(({ box }) => box);
  if (flat.length > 300) return [];
  const isNext = (a, b) => {
    const gap = Math.max(a[1] - b[3], b[1] - a[3]);
    return (
      Math.abs(a[0] - b[0]) < 1.5 &&
      Math.abs(a[2] - b[2]) < 1.5 &&
      gap > 6 &&
      gap < 2.7 * Math.min(heightOf(a), heightOf(b))
    );
  };
  return flat.filter(box => {
    const near = flat.filter(other => isNext(box, other));
    return near.length > 1 || near.some(other => flat.filter(own => isNext(other, own)).length > 1);
  });
}

/** Frames around text: sidebars, notes, cells of a grid that is no table. */
function boxesOf(parts, tables, grids, sheet) {
  const boxes = [
    ...parts.areas.filter(({ isBlank }) => !isBlank).map(({ box }) => box),
    ...parts.areas.filter(({ isBlank, isLine }) => isBlank && isLine).map(({ box }) => box),
    ...parts.drawn.map(({ box }) => box),
    ...grids
  ];
  const unique = [];
  const stripes = stripesOf(parts);
  for (const box of boxes) {
    if (stripes.some(stripe => shareInside(box, stripe) > 0.9)) continue;
    if (areaOf(box) > 0.75 * areaOf(sheet) || heightOf(box) < 20 || widthOf(box) < 40) continue;
    if (tables.some(table => shareInside(box, table) > 0.8)) continue;
    if (unique.some(other => other.every((value, at) => Math.abs(value - box[at]) < 3))) continue;
    unique.push(box);
    if (unique.length > 60) break;
  }
  return unique;
}

/**
 * The blocks of a page.
 *
 * @param {Object} state - From `readPage`; glyphs with `isRunning` are left out.
 * @returns {{ blocks: Object[], doubt: number, isUnsureTable: boolean }}
 */
export function layPage(state) {
  const { parts, turn } = state;
  const { sheet } = parts;
  const readable = state.glyphs.filter(({ isRunning, isExtra }) => !isRunning && !isExtra);
  state.fold = state.isScan ? null : foldOf(state.glyphs, state.parts.sheet);
  let glyphs = readable.filter(({ isFootNote }) => !isFootNote);
  const notes = { doubt: 0, unsureTable: false };
  const letters = glyphs.filter(({ isSpace, form, turn: own }) => !isSpace && !form && own === 0);
  const together = wordsOf(glyphs);
  const words = together
    .filter(word => word.length > 1 && word[0].turn === 0)
    .map(word => ({ ...word[0], u1: last(word).u1 }));
  const between = state.isScan ? [] : uprightsBetween(parts, words);
  const rules = gridRules(parts);
  // By where they stand, so that a line is held against those around it only.
  const [low, high] = [
    leastOf(rules.upright.map(({ at }) => at)),
    mostOf(rules.upright.map(({ at }) => at))
  ].map(at => Math.floor(at / 50));
  const placed = across => {
    const places = new Map();
    for (const each of across) {
      const final = Math.min(high, Math.floor(each.u1 / 50));
      for (let at = Math.max(low, Math.floor(each.u0 / 50)); at <= final; at += 1) {
        if (!places.has(at)) places.set(at, []);
        places.get(at).push(each);
      }
    }
    return at => places.get(Math.floor(at / 50)) || [];
  };
  const [wordsAt, lettersAt] = [placed(words), placed(letters)];
  const walls = rules.upright
    .filter(({ from, to }) => to - from > 16)
    .filter(
      ({ at, from, to }) =>
        // The edge of a picture between two letters of a word parts nothing.
        !wordsAt(at).some(
          ({ u0, u1, base, size }) =>
            at > u0 + 0.1 * size && at < u1 - 0.1 * size && from < base && to > base + 0.4 * size
        ) &&
        !lettersAt(at).some(
          ({ u0, u1, base, size }) =>
            at > u0 + 0.25 * (u1 - u0) &&
            at < u1 - 0.25 * (u1 - u0) &&
            from < base &&
            to > base + 0.4 * size
        )
    )
    .map(({ at, from, to }) => ({ u: at, v0: from, v1: to }));
  const body = median(letters.map(({ size }) => size)) || 10;
  const context = { level: visibleRules(parts), walls, body, bars: barsOf(parts) };

  const atoms = [];
  const tables = [];
  let frames = [];
  const taken = new Set();
  const heads = [];
  const drawn = state.isScan ? [] : figuresOf(parts, [], glyphs);
  const charts = drawn.filter(({ isChart, isRich }) => isChart || isRich);
  const nameStrips = state.isScan ? [] : stripsOverTables(glyphs, parts, walls);
  let open = glyphs;
  let known = 0;
  const byArea = grids => grids.sort((a, b) => areaOf(b.box) - areaOf(a.box));
  // Columns that only the pieces of the level lines tell count where they make a table.
  const pieced = between.length
    ? gridsOf(gridRules({ ...parts, upright: [...parts.upright, ...between] })).filter(
        ({ upright }) => upright.some(({ isBetween }) => isBetween)
      )
    : [];
  for (const grid of [...byArea(pieced), ...byArea(gridsOf(rules))]) {
    if (grid.level.length + grid.upright.length < 4) continue;
    if (tables.some(box => shareInside(grid.box, box) > 0.8)) continue;
    if (isOnlyStrip(grid.box, nameStrips)) continue;
    if (
      charts.some(
        ({ box, isChart, isPlain }) =>
          ((shareInside(box, grid.box) > 0.6 && areaOf(box) > 0.25 * areaOf(grid.box)) ||
            shareInside(grid.box, box) > 0.6) &&
          (isChart || isPlain || !isFull(grid, glyphs))
      )
    )
      continue;
    if (taken.size > known) {
      known = taken.size;
      open = open.filter(glyph => !taken.has(glyph));
    }
    const isPieced = pieced.includes(grid);
    let table = tableIn(withSides(grid, open), open, state.forms, turn);
    if (!table || (isPieced && !(hasNamedColumns(table) && isWhole(grid, words)))) continue;
    if (table.isTable && isSheetFrame(table, grid, drawn, sheet)) table.isTable = false;
    if (!table.isTable) {
      if (isPieced) continue;
      notes.unsureTable ||= table.isMelted;
      // A row of boxes can be the head of what stands below it.
      const { cells, rows: count, columns } = table;
      if (count === 1 && columns > 3 && cells.length === columns) {
        const { box } = grid;
        if (cells.every(({ glyphs: own }) => own.length))
          heads.push({ kind: 'table', box, cells, rows: 1, columns, isDrawn: true });
      }
      if (table.cells.length > 1 || areaOf(grid.box) < 0.75 * areaOf(sheet)) {
        // The grounds of two boxes that touch are no frame around what stands between them.
        for (const { box } of table.cells) if (isFramed(grid, box)) frames.push(box);
      }
      continue;
    }
    table = withoutPage(table, walls);
    // What is left without the text around it can be a single row.
    if (table.rows < 2 || table.columns < 2) {
      for (const { box } of [...table.cells, ...table.cut])
        if (isFramed(grid, box)) frames.push(box);
      continue;
    }
    const box = table.cut ? around(table.cells.map(cell => cell.box)) : grid.box;
    for (const cell of table.cut || []) if (isFramed(grid, cell.box)) frames.push(cell.box);
    table = withLevelValues(withRowsInGaps(withRowsOfFields(table), walls), walls);
    table = splitRows(splitColumns(partRows(splitSpans(splitNames(table), walls))), walls);
    notes.unsureTable ||= Boolean(table.isMelted);
    for (const cell of table.cells) {
      for (const glyph of cell.glyphs) taken.add(glyph);
      cell.blocks = cell.glyphs.some(({ isSpace }) => !isSpace)
        ? layRegion(cell.glyphs, [], [], state, { ...context, isCell: true }, { doubt: 0 })
        : [];
    }
    const parted = isPieced ? partedAtNotes(table) : { parts: [table], notes: [] };
    for (const glyph of parted.notes) taken.delete(glyph);
    const parts = parted.parts.flatMap(part => partedAtNames(part, walls));
    for (const { cells, rows: count, columns, headRows } of parts) {
      const own = parts.length > 1 ? around(cells.map(cell => cell.box)) : box;
      tables.push(own);
      atoms.push({
        kind: 'table',
        box: own,
        cells,
        rows: count,
        columns,
        ...(headRows ? { headRows, isParted: true } : {}),
        isDrawn: true,
        order: leastOf(cells.flatMap(cell => cell.glyphs.map(({ order }) => order)))
      });
    }
  }
  glyphs = glyphs.filter(glyph => !taken.has(glyph));
  if (!state.isScan) {
    for (const [at, table] of [...atoms, ...heads].entries()) {
      const added = new Set(addRowsBelow(table, glyphs, rules, walls, state));
      if (table.rows < 2) continue;
      if (heads.includes(table)) {
        const own = table.cells.flatMap(cell => cell.glyphs);
        for (const glyph of own) added.add(glyph);
        frames = frames.filter(box => !table.cells.some(cell => cell.box === box));
        table.order = leastOf(own.map(({ order }) => order));
        atoms.push(table);
        tables.push(table.box);
      } else tables[at] = table.box;
      if (added.size) glyphs = glyphs.filter(glyph => !added.has(glyph));
      for (const glyph of added) taken.add(glyph);
      for (const strip of nameStrips) {
        if (strip.names.flat().some(glyph => taken.has(glyph))) continue;
        for (const glyph of addStrip(table, strip)) taken.add(glyph);
        glyphs = glyphs.filter(glyph => !taken.has(glyph));
        if (at < atoms.length) tables[at] = table.box;
      }
      splitTwins(table);
      for (const cell of table.cells) {
        cell.blocks ??= cell.glyphs.some(({ isSpace }) => !isSpace)
          ? layRegion(cell.glyphs, [], [], state, { ...context, isCell: true }, { doubt: 0 })
          : [];
      }
    }
  }
  const openAtoms = new Map();
  if (!state.isScan) {
    const named = nameStrips.map(strip => tableOfStrip(strip, walls));
    const open = [
      ...named,
      ...bandTablesOf(glyphs, parts),
      ...openTablesOf(glyphs, rules, walls, state),
      ...stripedTablesOf(glyphs, parts, walls, state),
      ...ruledTablesOf(glyphs, parts, walls),
      ...tickTablesOf(glyphs)
    ];
    for (const entry of open) {
      const { glyphs: own, ...table } = entry;
      const isInChart = charts.some(({ box, isChart }) => isChart && isCrossing(box, table.box));
      if (isInChart || own.some(glyph => taken.has(glyph))) continue;
      if (losesTick(table.box, own, glyphs)) continue;
      table.box = withGrounds(table.box, parts.areas);
      for (const glyph of own) taken.add(glyph);
      tables.push(table.box);
      atoms.push(table);
      // No other way to read it knows more than the names in the strip.
      if (!named.includes(entry)) openAtoms.set(table, own);
    }
    glyphs = glyphs.filter(glyph => !taken.has(glyph));
    for (const atom of atoms) if (isHeadOnly(atom, glyphs)) openAtoms.set(atom, inCells(atom));
  }
  const margins = marginsOf(
    together
      .filter(([first]) => !first.isSpace && !first.form && first.turn === 0 && !taken.has(first))
      .map(word => ({ ...word[0], u1: last(word).u1, glyphs: word }))
  );
  addTo(walls, margins);
  context.margins = margins;

  // The shapes of a strip are the grounds of names.
  const inStrips = new Set(
    nameStrips
      .filter(({ names }) => names.flat().every(glyph => taken.has(glyph)))
      .flatMap(({ shapes }) => shapes)
  );
  let figures = state.isScan ? [] : figuresOf(parts, tables, glyphs);
  if (inStrips.size)
    figures = figures.filter(({ shapes }) => !shapes.every(shape => inStrips.has(shape)));
  const inFigure = new Set();
  const { lines: loose, doubles } = figures.length
    ? linesOf(glyphs, walls)
    : { lines: [], doubles: [] };
  // Text a reader reads line by line is never part of a drawing.
  const prose = figures.length ? proseOf(loose) : new Set();
  figures = figures.flatMap(figure => {
    if (figure.isPicture) return [figure];
    const inside = loose.filter(line => shareInside(itemOf(line, turn).box, figure.box) > 0.5);
    if (!figure.isChart) for (const line of blocksOf(inside)) prose.add(line);
    const read = inside.filter(line => prose.has(line)).map(line => itemOf(line, turn).box);
    if (!read.length) return [figure];
    // What was drawn around the text falls apart; the pictures in it stay.
    const left = besideText(figure, read);
    const kept = new Set(left.flatMap(({ shapes }) => shapes));
    const pictures = figure.shapes.filter(
      shape =>
        shape.isPicture &&
        !kept.has(shape) &&
        Math.min(widthOf(shape.box), heightOf(shape.box)) > 14 &&
        !read.some(box => shareInside(box, shape.box) > 0.5)
    );
    return [
      ...left,
      ...pictures.map(shape => ({ box: shape.box, shapes: [shape], isPicture: true }))
    ];
  });
  figures = onOneGround(figures, parts.grounds, glyphs);
  if (!state.isScan) figures = joinPieces(figures, loose, body);
  figures = withOutlined(figures, state.outlined, sheet);
  // With hardly a word on the page, the picture over all of it is what the page shows.
  if (!state.isScan && state.letters < 300) {
    const whole = parts.pictures.find(({ box }) => shareInside(sheet, box) > 0.85);
    if (whole) figures.push({ box: whole.box, shapes: [whole], isPicture: true });
  }
  const strips =
    state.isScan || !parts.pictures.length
      ? []
      : stripsOf(parts, loose.length ? loose : linesOf(glyphs, walls).lines, body);
  for (const shape of strips) {
    if (figures.some(({ shapes }) => shapes.includes(shape))) continue;
    figures.push({ box: shape.box, shapes: [shape], isPicture: true });
  }
  // Nobody hears what they say until a person has written it down.
  if (strips.length) notes.doubt += 0.3;
  const drawnFigures = [];
  const usual = median(loose.flatMap(({ size, drawn }) => drawn.map(() => size))) || 10;
  /** The lines by where they begin. */
  let looseAt;
  const free = new Set(
    loose.filter(line => !prose.has(line) && !line.drawn.some(({ form }) => form))
  );
  const fields = [
    ...glyphs.filter(({ form }) => form).map(({ place }) => place),
    ...state.forms.map(({ box }) => box)
  ];
  for (const figure of figures) {
    // Lines around fields are a form.
    if (!figure.outlined && fields.filter(box => shareInside(box, figure.box) > 0.7).length >= 2)
      continue;
    const host = tables.find(box => shareInside(figure.box, box) > 0.8);
    if (host) {
      // What reaches over half of a table is the ground of its rows.
      if (figure.isPicture || areaOf(figure.box) < 0.4 * areaOf(host)) placeInCell(figure, atoms);
      continue;
    }
    const inside = (figure.isPicture ? loose : [...free]).filter(
      line => shareInside(itemOf(line, turn).box, figure.box) > 0.6
    );
    const count = own => own.reduce((sum, { drawn }) => sum + drawn.length, 0);
    let words = [];
    if (figure.outlined) {
      // Letters the file has as text are read beside those it has not.
    } else if (figure.isPicture) {
      const read = inside.filter(({ drawn }) => isUnseen(drawn[0]));
      // A scanned text is read as text; its picture shows nothing more.
      if (count(read) > READ) continue;
      // A picture under a text is a background.
      const over = parts.areas.filter(
        ({ order, isFilled }) => isFilled !== false && order > figure.shapes[0].order
      );
      const text = inside.filter(
        line =>
          !isUnseen(line.drawn[0]) &&
          !over.some(({ box }) => shareInside(itemOf(line, turn).box, box) > 0.9)
      );
      const covered = text.reduce((sum, line) => sum + areaOf(itemOf(line, turn).box), 0);
      const isBehind = covered > 0.15 * areaOf(figure.box) || count(text) > 0.5 * state.letters;
      const isGround =
        covered > 0.3 * areaOf(figure.box) || areaOf(figure.box) < 0.05 * areaOf(sheet);
      if (count(text) > 250 && isBehind && isGround) {
        // Pictures that lie on it are read on their own.
        addTo(figures, picturesOn(figure, text));
        continue;
      }
      const isName = line => free.has(line) && /^[\d.,%]{1,9}$/.test(line.text);
      // With a whole page of text on it, the numbers are those of the text.
      const hasNames = figure.hasDrawing && count(inside) < 600;
      words = hasNames ? inside.filter(line => read.includes(line) || isName(line)) : read;
    } else {
      const isHuge = areaOf(figure.box) > 0.3 * areaOf(sheet);
      words = inside.filter(({ size }) => size < (isHuge ? 1.12 : 1.5) * usual);
      if (isHuge && count(words) < 200) words = [];
      if (count(words) > 500 && !isHuge) words = [];
      // A flag or a sign beside a word does not hold it; what is set in small letters is its own.
      const isSmall = Math.max(widthOf(figure.box), heightOf(figure.box)) < 100;
      if (figure.isChart || isSmall || figure.shapes.length > 5) {
        const labels = withLabels(figure, words, free, usual, parts, turn);
        // The shares around a small circle do belong to it, and so does its legend, but not a name
        // or the first lines of a text that goes on below.
        const legend = [...legendOf(figure, labels, parts)];
        looseAt ??= byPlace(loose, line => [line.u0]);
        const goesOn = ({ base, u0, size }) =>
          looseAt(u0 - 3, u0 + 3).some(
            line =>
              Math.abs(line.u0 - u0) < 3 &&
              Math.abs(line.size - size) < 0.5 &&
              base - line.base > 0 &&
              base - line.base < 1.7 * size &&
              !labels.includes(line)
          );
        const hasLegend = legend.length > 2 && !legend.some(goesOn);
        const isShare = ({ text }) => /^[\d.,]+\s?%$/.test(text);
        const hasShares = labels.filter(isShare).length > 1;
        const isSign = !figure.isChart && isSmall && !hasShares && !hasLegend;
        if (isSign) words = words.filter(({ size }) => size < 0.9 * usual);
        else if (figure.isChart || figure.shapes.length > 5) words = labels;
      }
      words = onlyLabels(words, {
        isHuge,
        loose,
        usual,
        legend: legendOf(figure, words, parts),
        read: loose.filter(
          line => prose.has(line) && shareInside(itemOf(line, turn).box, figure.box) > 0.6
        ).length
      });
      if (figure.isChart) words = [...words, ...restOfNames(words, free)];
    }
    for (const line of words) {
      free.delete(line);
      for (const glyph of line.glyphs) inFigure.add(glyph);
    }
    drawnFigures.push(figure);
    atoms.push({
      kind: 'figure',
      box: figure.box,
      shapes: figure.shapes,
      isPicture: figure.isPicture,
      ...(figure.outlined ? { outlined: figure.outlined } : {}),
      glyphs: words.flatMap(line => line.glyphs),
      order: NO_ORDER
    });
  }
  const marks = state.isScan
    ? { figures: [], isUnsure: false }
    : marksInCells(
        atoms.filter(({ kind }) => kind === 'table'),
        { shapes: parts.all, lines: loose.length ? loose : linesOf(glyphs, walls).lines }
      );
  const standing = marks.figures.length ? atoms.flatMap(atomsInCells) : [];
  for (const figure of marks.figures) {
    // A sign that is a picture of its own can stand in its cell already, without words.
    const known = standing.find(
      ({ shapes }) => shapes?.length && shapes.every(shape => figure.shapes.includes(shape))
    );
    if (known) Object.assign(known, figure);
    else placeInCell(figure, atoms);
  }
  notes.unsureTable ||= marks.isUnsure;
  // What came into a figure that is none after all still has to be heard of.
  const heard = new Set(
    [...atoms, ...atoms.flatMap(atomsInCells)].flatMap(({ shapes }) => shapes || [])
  );
  for (const { box, shapes, lines } of state.outlined) {
    if (shapes.some(shape => heard.has(shape))) continue;
    const figure = { box, shapes, isPicture: false, outlined: lines };
    if (!placeInCell(figure, atoms))
      atoms.push({ kind: 'figure', ...figure, glyphs: [], order: NO_ORDER });
  }
  for (const glyph of secondOf(doubles, inFigure)) {
    glyph.isExtra = true;
    inFigure.add(glyph);
  }
  glyphs = glyphs.filter(glyph => !inFigure.has(glyph));
  if (state.isScan && parts.all.length) {
    // Nobody has read this page yet: a reader must hear at least that something is there.
    atoms.push({
      kind: 'figure',
      box: around(parts.all.map(({ box }) => box)),
      shapes: [...parts.all],
      isPicture: true,
      isScan: true,
      glyphs: [],
      order: NO_ORDER
    });
  }
  for (const extra of [...state.links, ...state.forms]) {
    const host = atoms.find(
      ({ kind, box }) => kind === 'figure' && shareInside(extra.box, box) > 0.5
    );
    if (extra.kind === 'link' && host) (host.links ??= []).push(extra.link);
    else if (!placeInCell(extra, atoms)) atoms.push(extra);
  }
  state.cells = new Set(frames);
  const boxes = boxesOf(parts, tables, frames, sheet).filter(
    box => !drawnFigures.some(figure => shareInside(box, figure.box) > 0.8)
  );
  const before = notes.doubt;
  const lay = () => {
    notes.doubt = before;
    return joinHeads(layRegion(glyphs, atoms, boxes, state, context, notes));
  };
  let blocks = lay();
  const turnedHeads = (_, read) => withTurned(read, turn);
  for (const find of [betterTables, withHeads, turnedHeads, groupedAmounts]) {
    const isBetter = find === betterTables;
    const better = find(
      isBetter ? [...glyphs, ...[...openAtoms.values()].flat()] : glyphs,
      blocks,
      rules.level
    ).filter(
      ({ atom, glyphs: own }) =>
        !isBarChart(parts.areas, atom.box) && !losesTick(atom.box, own, glyphs)
    );
    if (!better.length) continue;
    const own = new Set(better.flatMap(table => table.glyphs));
    // A table between lines that the new one takes the place of; what it had besides is text.
    for (const [atom, inside] of isBetter ? openAtoms : []) {
      if (!inside.some(glyph => own.has(glyph))) continue;
      atoms.splice(atoms.indexOf(atom), 1);
      addTo(glyphs, inside);
    }
    glyphs = glyphs.filter(glyph => !own.has(glyph));
    for (const { table, atom } of better) {
      const at = atoms.findIndex(({ cells }) => cells && cells === table?.cells);
      atoms.splice(at < 0 ? atoms.length : at, at < 0 ? 0 : 1, atom);
    }
    blocks = lay();
  }

  const grids = gridsOf(rules).map(({ box }) => box);
  blocks = blocks.flatMap(cutNotes).flatMap(block => cutFramed(block, grids));
  blocks = pagesBehindEntries(withoutRepeated(blocks));
  blocks = partSignatures(valuesToNames(blocks)).flatMap(asInStatutes);
  const footNotes = linesOf(readable.filter(({ isFootNote }) => isFootNote)).lines;
  for (const line of footNotes) blocks.push({ kind: 'text', lines: [line], mark: null });
  for (const lines of askewLines(state.askew)) {
    const isCurved = lines[0].drawn[0].curve !== undefined;
    blocks.push({ kind: 'text', lines, mark: null, isAskew: true, isCurved });
  }
  // Nobody can tell from the places of the names in a drawing which one comes first.
  notesLast(blocks, body);
  marginLast(blocks, turn);
  footLast(blocks, state.glyphs);
  // Letters that stand over others: one of the two lines is wrong, or both are cut.
  if (readable.some(glyph => glyph.isClash && !inFigure.has(glyph))) notes.doubt += 0.3;
  const said = blocks.filter(isNew);
  if (isScattered(said, parts) || isTornText(said) || isBackwards(said)) notes.doubt += 0.3;
  return { blocks, doubt: notes.doubt, isUnsureTable: notes.unsureTable };
}

/** An upright line in the margin, as the number of a form, does not belong between the texts. */
function marginLast(blocks, turn) {
  const boxOf = ({ lines }) => around(lines.map(line => itemOf(line, turn).box));
  const texts = blocks.filter(({ kind, isAskew }) => kind === 'text' && !isAskew);
  const level = texts.filter(({ isTurned }) => !isTurned).map(boxOf);
  if (level.length < 3) return;
  const [left, , right] = around(level);
  const outer = texts.filter(block => {
    if (!block.isTurned) return false;
    const [l, , r] = boxOf(block);
    return r < left || l > right;
  });
  // More of them are the names below a chart.
  if (outer.length > 2) return;
  for (const block of outer) addTo(blocks, blocks.splice(blocks.indexOf(block), 1));
}

/**
 * The foot of a page, where it is read, comes last, also below a line to sign beside a name: a line
 * that other pages have, or one level with the number of the page, and nothing below it.
 */
function footLast(blocks, glyphs) {
  const running = glyphs.filter(({ isRunning, turn, isSpace }) => isRunning && !turn && !isSpace);
  const isFoot = ({ drawn, base, size }) =>
    drawn.every(({ isKept }) => isKept) ||
    running.some(other => Math.abs(other.base - base) < 0.15 * size);
  const texts = blocks.filter(({ kind, isTurned, isAskew }) => {
    return kind === 'text' && !isTurned && !isAskew;
  });
  const own = texts.filter(({ lines }) => lines.length === 1 && isFoot(lines[0]));
  const others = texts.filter(block => !own.includes(block));
  const low = leastOf(others.flatMap(({ lines }) => lines.map(({ base }) => base)));
  for (const block of own) {
    const [{ base, size }] = block.lines;
    if (base < low - size) addTo(blocks, blocks.splice(blocks.indexOf(block), 1));
  }
}

/** Footnotes at the foot of the first column are read after the text of the page, not within it. */
function notesLast(blocks, body) {
  const isText = ({ kind, isTurned, isAskew }) => kind === 'text' && !isTurned && !isAskew;
  const large = blocks.filter(block => isText(block) && block.lines[0].size > 0.94 * body);
  if (!large.length) return;
  const low = leastOf(large.map(({ lines }) => last(lines).base));
  const isLow = block =>
    isText(block) && block.lines[0].size < 0.92 * body && block.lines[0].v1 < low;
  const isNote = block =>
    isLow(block) && (noteMark(block) || /^\d{1,3}[.)]?\s+\S/.test(block.lines[0].text));
  const start = blocks.findIndex(isNote);
  if (start < 0) return;
  let end = start + 1;
  while (end < blocks.length && isLow(blocks[end])) end += 1;
  if (!blocks.slice(end).some(block => large.includes(block))) return;
  const notes = blocks.splice(start, end - start);
  // Those of the next columns come after them.
  let at = blocks.length;
  while (at > start && isNote(blocks[at - 1])) at -= 1;
  blocks.splice(at, 0, ...notes);
}

/** All but the heads of a table that were said on the page before, and are not said again. */
const isNew = ({ kind, lines }) =>
  kind !== 'text' ||
  !lines.every(({ glyphs }) => glyphs.every(glyph => glyph.isSpace || glyph.isRepeatedHead));

/** Whether what stands on one line is read from right to left, several times: a field before its name. */
function isBackwards(blocks) {
  const texts = blocks.filter(
    ({ kind, isAskew, isTurned, lines }) =>
      kind === 'text' && !isAskew && !isTurned && lines.length === 1
  );
  const back = texts.slice(1).filter(({ lines: [line] }, at) => {
    const [before] = texts[at].lines;
    return Math.abs(line.base - before.base) < 0.7 * line.size && line.u1 < before.u0 + 1;
  }).length;
  return back > 2;
}

/** Whether a sentence goes on right below, but something else is read before that. */
function isTornText(blocks) {
  const texts = blocks.filter(
    ({ kind, isAskew, isTurned }) => kind === 'text' && !isAskew && !isTurned
  );
  return texts.some(({ lines }, at) => {
    const line = last(lines);
    if (line.isRow || line.text.length < 12 || /[.!?:;…"“”»]$/.test(line.text)) return false;
    return texts.some((other, index) => {
      const [next] = other.lines;
      if (index === at || index === at + 1 || next.isRow) return false;
      const step = line.base - next.base;
      const shared = Math.min(line.u1, next.u1) - Math.max(line.u0, next.u0);
      return (
        step > 0.8 * line.size &&
        step < 1.6 * line.size &&
        Math.abs(next.size - line.size) < 0.05 * line.size &&
        shared > 0.6 * Math.min(line.u1 - line.u0, next.u1 - next.u0) &&
        /^\p{Ll}{2}/u.test(next.text)
      );
    });
  });
}

/**
 * Pictures as high as a line and far longer, in line with the text around them
 * and without letters on them: lines of text that somebody put in as pictures.
 */
function stripsOf({ pictures }, lines, usual) {
  const boxes = lines
    .filter(({ turn, text }) => !turn && text.length > 12)
    .map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1]);
  return pictures.filter(({ box }) => {
    const [width, height] = [widthOf(box), heightOf(box)];
    if (height < 0.7 * usual || height > 2.2 * usual || width < 6 * height) return false;
    if (lines.some(line => shareInside([line.u0, line.v0, line.u1, line.v1], box) > 0.3)) {
      return false;
    }
    return boxes.some(([l, b, r, t]) => {
      const gap = Math.max(b - box[3], box[1] - t);
      const shared = Math.min(r, box[2]) - Math.max(l, box[0]);
      return gap < 1.5 * usual && shared > 0.6 * Math.min(r - l, width);
    });
  });
}

/**
 * Whether many short texts stand here and there, in line with no other: the
 * names in a map, a plan or a diagram that was not seen as one picture.
 */
function isScattered(blocks, { pictures, grounds, drawn, level, sheet }) {
  const texts = blocks.filter(({ kind }) => kind === 'text');
  const askew = texts.filter(({ isAskew, isCurved }) => isAskew && !isCurved).length;
  const lines = texts.filter(block => !block.isAskew && !block.isTurned).flatMap(own => own.lines);
  const short = lines.filter(({ text }) => text.length < 26);
  const isInLine = (a, b) =>
    Math.abs(a.base - b.base) < 6 * a.size &&
    Math.abs(a.base - b.base) > 1 &&
    (Math.abs(a.u0 - b.u0) < 1 ||
      Math.abs(a.u1 - b.u1) < 1 ||
      Math.abs(a.u0 + a.u1 - b.u0 - b.u1) < 2);
  const alone = short.filter(
    line => !line.isRow && !lines.some(other => other !== line && isInLine(line, other))
  ).length;
  if (alone + askew > 12) return true;
  const figures = blocks.filter(({ kind }) => kind === 'figure');
  const boxOf = ({ u0, v0, u1, v1 }) => [u0, v0, u1, v1];
  // Names on the outlines of areas, as on a map, that are not read as one picture.
  const outlines = drawn.filter(
    ({ box, hasCurves, points }) =>
      (hasCurves || points > 20) &&
      areaOf(box) > 0.05 * areaOf(sheet) &&
      areaOf(box) < 0.8 * areaOf(sheet) &&
      !figures.some(figure => shareInside(box, figure.box) > 0.5)
  );
  const names = texts.filter(
    ({ lines: own, isAskew }) =>
      own.length < 3 &&
      own.every(({ text }) => text.length < 26) &&
      (isAskew || !lines.some(other => !own.includes(other) && isInLine(own[0], other))) &&
      outlines.some(({ box }) => own.every(line => shareInside(boxOf(line), box) > 0.9))
  );
  if (names.length > 5) return true;
  // Names beside and in a drawing of which only some were taken for a part of it.
  const drawings = figures.filter(({ box }) => areaOf(box) > 0.02 * areaOf(sheet));
  const beside = short.filter(line => {
    // The numbers of an axis can stand apart from their chart, also when that is a picture.
    const isNumber = /^[\d.,]+$/.test(line.text);
    const room = isNumber ? 4 * line.size : 0;
    return drawings.some(
      ({ box: [l, b, r, t], isPicture }) =>
        (!isPicture || isNumber) &&
        shareInside(boxOf(line), [l - room, b - room, r + room, t + room]) > 0.02
    );
  }).length;
  if (beside > 3) return true;
  // Words with lines through them stand on a chart.
  const struck = lines.filter(
    ({ u0, u1, base, size }) =>
      level.filter(
        ({ at, from, to }) =>
          at > base + 0.1 * size && at < base + 0.6 * size && from < u1 - size && to > u0 + size
      ).length > 1
  ).length;
  if (struck > 3) return true;
  // A map: many small shapes on one large picture that is not read as a picture.
  const behind = [...pictures, ...grounds].filter(
    ({ box }) =>
      widthOf(box) > 0.4 * widthOf(sheet) &&
      !figures.some(figure => shareInside(box, figure.box) > 0.5)
  );
  if (!behind.length) return false;
  const ground = around(behind.map(({ box }) => box));
  const shapes = drawn.filter(({ box }) => shareInside(box, ground) > 0.9);
  const inside = short.filter(line => shareInside(boxOf(line), ground) > 0.9).length;
  return areaOf(ground) > 0.25 * areaOf(sheet) && shapes.length > 19 && inside > 3;
}

/** Where the text of each column of a table starts and ends, by its cells of one column. */
function columnsOf({ cells, columns }) {
  return Array.from({ length: columns }, (_, column) => {
    const boxes = cells
      .filter(cell => cell.column === column && cell.colSpan === 1)
      .flatMap(({ glyphs, lines }) => glyphs || (lines || []).flatMap(line => line.drawn))
      .filter(({ isSpace }) => !isSpace)
      .map(({ u0, u1, base, size }) => [u0, base, u1, base + size]);
    return boxes.length ? around(boxes) : null;
  });
}

/**
 * A table without the notes below its last row: `*) without the branch offices`, a source, or
 * `- = nothing`. They stand in line with its first column, and are read after it.
 */
function cutNotes(block) {
  if (block.kind !== 'table' || block.isDrawn || !block.cells.every(cell => cell.lines))
    return [block];
  const lined = Array.from({ length: block.rows }, () => []);
  for (const cell of block.cells) if (cell.lines.length) lined[cell.row]?.push(cell);
  const isNote = own =>
    own.length > 0 &&
    own[0].column === 0 &&
    TABLE_NOTE.test(own[0].lines[0].text) &&
    !own.some(({ lines }) => lines.some(({ text }) => isNumeric(text)));
  const from = lined.findIndex((own, at) => at > 2 && isNote(own));
  const isEnd = from > 0 && lined.slice(from).every(own => own.length < 2 || isNote(own));
  if (!isEnd) return [block];
  const notes = lined
    .slice(from)
    .flatMap(own =>
      own
        .sort((a, b) => a.column - b.column)
        .map(({ lines }) => ({ kind: 'text', lines, mark: null }))
    );
  const cells = block.cells.filter(({ row }) => row < from);
  const low = leastOf(cells.flatMap(({ lines }) => lines.map(({ v0 }) => v0)));
  const [left, , right, top] = block.box;
  return [{ ...block, cells, rows: from, box: [left, low, right, top] }, ...notes];
}

/**
 * Names of columns that come back on every page are only read again as the head of a table. Where
 * the page was read as text, they say nothing new. Above a table that could not take them they are
 * still the only names of its columns.
 */
function withoutRepeated(blocks) {
  if (blocks.some(({ kind }) => kind === 'table')) return blocks;
  return blocks.filter(({ kind, lines }) => {
    if (kind !== 'text') return true;
    const glyphs = lines.flatMap(line => line.glyphs);
    if (!glyphs.every(({ isSpace, isRepeatedHead }) => isSpace || isRepeatedHead)) return true;
    for (const glyph of glyphs) glyph.isRunning = true;
    return false;
  });
}

/**
 * Names of columns that run up the page, right above a table that has no head, as its first row.
 *
 * @returns {Object[]} As `withHeads` does.
 */
function withTurned(blocks, turn) {
  const upright = blocks.flatMap(block =>
    block.kind === 'text' && block.isTurned ? block.lines.map(line => itemOf(line, turn)) : []
  );
  if (upright.length < 2) return [];
  const taken = new Set();
  return blocks.flatMap(table => {
    if (table.kind !== 'table' || table.headRows || !table.cells.every(cell => cell.lines))
      return [];
    const first = table.cells.filter(({ row, lines }) => row === 0 && lines.length);
    if (first.filter(({ lines }) => lines.some(({ text }) => isNumeric(text))).length < 2)
      return [];
    const columns = Array.from({ length: table.columns }, (_, at) => {
      const lines = table.cells
        .filter(({ column, colSpan }) => column === at && (colSpan ?? 1) === 1)
        .flatMap(cell => cell.lines);
      return lines.length ? [leastOf(lines.map(l => l.u0)), mostOf(lines.map(l => l.u1))] : null;
    });
    if (columns.includes(null)) return [];
    const top = mostOf(first.flatMap(({ lines }) => lines.map(({ v1 }) => v1)));
    const columnAt = ([l, , r]) => {
      const middle = (l + r) / 2;
      const away = columns.map(([from, to]) => Math.max(from - middle, middle - to, 0));
      const at = away.indexOf(leastOf(away));
      return away[at] < r - l ? at : -1;
    };
    const names = columns.map(() => []);
    for (const item of upright) {
      const at = columnAt(item.box);
      const { size } = item.line;
      const isAbove = item.box[1] > top - 0.5 * size && item.box[1] < top + 3 * size;
      if (at >= 0 && isAbove && !taken.has(item.line)) names[at].push(item);
    }
    if (names.filter(({ length }) => length).length < Math.max(2, 0.6 * (table.columns - 1)))
      return [];
    const high = mostOf(names.flat().map(({ box }) => box[3]));
    // The names beside them that run along the page as usual.
    const level = blocks.flatMap(({ kind, lines, isTurned }) =>
      kind === 'text' && !isTurned ? lines : []
    );
    for (const line of level) {
      const isAbove = line.v0 > top - 0.5 * line.size && line.v1 < high + 0.5 * line.size;
      const at = columns.findIndex(
        ([from, to], index) =>
          !names[index].some(({ line: own }) => own.turn) && line.u0 < to && line.u1 > from
      );
      const next = names.findIndex((own, index) => index > at && own.length);
      const isWithin = next < 0 || line.u1 < columns[next][0] + line.size;
      if (isAbove && at >= 0 && isWithin && line.text.length < 40)
        names[at].push(itemOf(line, turn));
    }
    const added = names.map((own, column) => {
      // The lines of a name that runs up the page follow each other from left to right.
      const isUp = own.some(({ line }) => line.turn === 1);
      own.sort((a, b) =>
        own.some(({ line }) => line.turn)
          ? (isUp ? 1 : -1) * (a.box[0] - b.box[0])
          : b.box[3] - a.box[3]
      );
      const lines = own.map(({ line }) => line);
      for (const line of lines) taken.add(line);
      return {
        row: 0,
        column,
        rowSpan: 1,
        colSpan: 1,
        box: own.length
          ? around(own.map(({ box }) => box))
          : [columns[column][0], top, columns[column][1], high],
        glyphs: lines.flatMap(({ glyphs }) => glyphs),
        lines,
        blocks: lines.length ? [{ kind: 'text', lines, mark: null }] : []
      };
    });
    const atom = {
      ...table,
      box: around([table.box, ...added.map(({ box }) => box)]),
      cells: [...added, ...table.cells.map(cell => ({ ...cell, row: cell.row + 1 }))],
      rows: table.rows + 1,
      headRows: 1
    };
    const glyphs = [...added, ...(table.isDrawn ? [] : table.cells)].flatMap(cell =>
      cell.lines.flatMap(line => line.glyphs)
    );
    return [{ table, atom, glyphs }];
  });
}

/** The lines of a cell, each with its pieces from left to right. */
function piecesByLine(glyphs) {
  const levels = [];
  for (const glyph of glyphs.filter(({ isSpace }) => !isSpace).sort((a, b) => b.base - a.base)) {
    const level = last(levels);
    if (level && level[0].base - glyph.base < 0.4 * glyph.size) level.push(glyph);
    else levels.push([glyph]);
  }
  return levels.map(piecesOf);
}

/** Where the values of one column stand in two, side by side with a clear gap all the way down. */
function gapIn(cells) {
  const lines = cells.flatMap(({ glyphs }) => piecesByLine(glyphs));
  const values = lines.filter(pieces => pieces.every(isValue));
  const spans = [];
  const sorted = values.flat().sort((a, b) => a[0].u0 - b[0].u0);
  for (const piece of sorted) {
    const span = last(spans);
    if (span && piece[0].u0 < span[1] + 0.6 * piece[0].size)
      span[1] = Math.max(span[1], last(piece).u1);
    else spans.push([piece[0].u0, last(piece).u1]);
  }
  if (spans.length < 2) return null;
  const edge = (spans[0][1] + spans[1][0]) / 2;
  const both = values.filter(
    pieces => pieces[0][0].u0 < edge && last(pieces)[0].u0 > edge && pieces.length < 4
  ).length;
  return both > 3 && both >= 0.35 * values.length ? edge : null;
}

/** A line between two columns that nobody drew: each side of the gap is a column of its own. */
function splitTwins(table) {
  for (let column = 0; column < table.columns && table.columns < 40; column += 1) {
    const own = table.cells.filter(
      cell => cell.column === column && cell.colSpan === 1 && !isUpright(cell)
    );
    const edge = gapIn(own);
    if (edge === null) continue;
    const isAcross = ({ glyphs }) =>
      piecesByLine(glyphs).some(pieces =>
        pieces.some(piece => piece[0].u0 < edge && last(piece).u1 > edge)
      );
    const across = new Set(own.filter(isAcross));
    if (across.size > 0.3 * own.length) continue;
    const rows = new Set(own.map(({ row }) => row));
    table.cells = table.cells.flatMap(cell => {
      if (cell.column > column) return [{ ...cell, column: cell.column + 1 }];
      if (cell.column + cell.colSpan <= column) return [cell];
      if (cell.colSpan > 1 || !rows.has(cell.row) || across.has(cell) || isUpright(cell))
        return [{ ...cell, colSpan: cell.colSpan + 1 }];
      const [l, b, r, t] = cell.box;
      const part = (isRight, more) => ({
        ...cell,
        ...more,
        glyphs: cell.glyphs.filter(({ u0 }) => u0 > edge === isRight),
        blocks: null
      });
      return [
        part(false, { box: [l, b, edge, t] }),
        part(true, { box: [edge, b, r, t], column: column + 1 })
      ];
    });
    table.columns += 1;
    column -= 1;
  }
}

/** A dash and the number of the next column. */
const DASHED = /^[-–—] ?[\d.,]+$/;

/**
 * Rows without lines right below the head of a table that has them. The lines of the head say
 * where the columns are, also for values that nearly touch, and for a column nobody has values in.
 */
function addRowsBelow(table, glyphs, { level }, walls, state) {
  const { cells, columns, box } = table;
  if (columns < 4 || table.rows > 6) return [];
  const textIn = cell =>
    (cell.glyphs || [])
      .filter(({ isSpace }) => !isSpace)
      .map(({ char }) => char)
      .join('');
  const filled = cells.map(textIn).filter(Boolean);
  if (filled.filter(text => VALUE.test(text)).length > 0.3 * filled.length) return [];
  const edges = Array.from({ length: columns }, (_, column) =>
    leastOf(cells.filter(cell => cell.column === column).map(cell => cell.box[0]))
  );
  if (!edges.every(Number.isFinite)) return [];
  const own = glyphs
    .filter(
      ({ turn, form, isSpace, base, u0, u1 }) =>
        !turn && !form && !isSpace && base < box[1] && u0 > box[0] - 3 && u1 < box[2] + 3
    )
    .sort((a, b) => b.base - a.base);
  const levels = [];
  for (const glyph of own) {
    const level = last(levels);
    if (level && level.base - glyph.base < 0.4 * glyph.size) level.glyphs.push(glyph);
    else levels.push({ base: glyph.base, size: glyph.size, glyphs: [glyph] });
  }
  const columnAt = ({ u0, u1 }) =>
    Math.max(
      0,
      edges.findLastIndex(edge => (u0 + u1) / 2 >= edge)
    );
  const rows = [];
  let [low, count, values] = [box[1], 0, 0];
  for (const { base, size, glyphs: letters } of levels) {
    if (low - base > 4 * size) break;
    const parts = new Map();
    for (const letter of letters) {
      const at = columnAt(letter);
      if (!parts.has(at)) parts.set(at, []);
      parts.get(at).push(letter);
    }
    // `27 U` in two narrow columns: the line between them falls into the gap.
    const isParted = (before, after) => {
      const edge = edges[columnAt(after)];
      const room = 0.1 * size;
      return (
        after.u0 - before.u1 > 0.25 * size && before.u1 < edge + room && after.u0 > edge - room
      );
    };
    const isTorn = piecesOf(letters).some(
      piece =>
        !DASHED.test(plain(piece)) &&
        piece.some(
          (after, at) =>
            at > 0 && columnAt(after) !== columnAt(piece[at - 1]) && !isParted(piece[at - 1], after)
        )
    );
    // The first rows can have a name over them, as the letter in a list from A to Z.
    if (isTorn || (parts.size < 2 && !rows.length && !parts.has(0))) break;
    for (const part of parts.values()) if (isValue(part.sort((a, b) => a.u0 - b.u0))) values += 1;
    count += parts.size;
    rows.push(letters);
    low = base;
  }
  // A source or a note below the last values is no row.
  while (rows.length && last(rows).every(glyph => columnAt(glyph) === 0)) {
    rows.pop();
    count -= 1;
    if (rows.length) low = last(rows)[0].base;
  }
  // The name of the last row can go on below its values.
  const rest = levels[rows.length];
  const isRest =
    rows.length > 2 &&
    rest &&
    low - rest.base < 1.45 * rest.size &&
    rest.glyphs.every(glyph => columnAt(glyph) === 0) &&
    /^\p{L}/u.test(plain(rest.glyphs)) &&
    last(rows).some(glyph => columnAt(glyph) === 0) &&
    [rest.glyphs, last(rows)].every(own => isBold({ drawn: own })) &&
    !rows.slice(0, -1).every(own => isBold({ drawn: own }));
  if (isRest) rows.push(rest.glyphs);
  // Many rows that keep to five columns or more are rows, also with a good part of names in them.
  const isSure = rows.length > 7 && columns > 4 && count > 0.6 * columns * rows.length;
  if (rows.length < 3 || count < 0.4 * columns * rows.length) return [];
  const added = rows.flat();
  const upright = edges.slice(1).map(u => ({ u, v0: low - 20, v1: box[1] }));
  const byColumn = edges.map(() => []);
  for (const line of linesOf(added, [...walls, ...upright]).lines)
    byColumn[columnAt(line)].push(itemOf(line, state.turn));
  const isOfValues = values >= (isSure ? 0.4 : 0.6) * count;
  // Below names in boxes, words in rows of several lines are as good as values.
  const body = isOfValues
    ? textTableOf(byColumn.flat(), byColumn, { level, isSure: true })?.atom
    : rowsBelowNames(byColumn);
  if (!body || body.columns !== columns) return [];
  const head = table.rows;
  for (const { row, column, lines } of body.cells) {
    const right = edges[column + 1] ?? box[2];
    cells.push({
      row: row + head,
      column,
      rowSpan: 1,
      colSpan: 1,
      glyphs: lines.flatMap(line => line.glyphs),
      box: lines.length
        ? around(lines.map(({ u0, v0, u1, v1 }) => [u0, v0, u1, v1]))
        : [edges[column], body.box[1], right, body.box[3]]
    });
  }
  table.rows += body.rows;
  table.headRows ??= head;
  table.box = around([box, body.box]);
  return added;
}

/** The box of a table with the coloured bars its rows stand on. */
function withGrounds(box, areas) {
  const bars = areas.filter(
    ({ isBlank, box: own }) =>
      !isBlank &&
      heightOf(own) < 40 &&
      own[1] < box[3] &&
      own[3] > box[1] &&
      own[0] > box[0] - 12 &&
      own[2] < box[2] + 60 &&
      own[2] > box[0]
  );
  return bars.length ? around([box, ...bars.map(({ box: own }) => own)]) : box;
}

const inCells = ({ cells }) => cells.flatMap(({ glyphs = [] }) => glyphs);

/**
 * Whether a table with lines may be nothing but the head of the amounts below it: it holds more
 * names than it has columns, and stands right above more columns of amounts than it has.
 */
function isHeadOnly({ isDrawn, rows, columns, cells, box }, glyphs) {
  if (!isDrawn || rows > 6) return false;
  const own = cells.filter(cell => cell.glyphs?.some(({ isSpace }) => !isSpace));
  if (own.length < 2) return false;
  const below = glyphs.filter(
    ({ turn, form, isSpace, base, u0, u1 }) =>
      !turn &&
      !form &&
      !isSpace &&
      base < box[1] &&
      base > box[1] - 40 &&
      u0 > box[0] - 3 &&
      u1 < box[2] + 3
  );
  if (!below.length) return false;
  const first = mostOf(below.map(({ base }) => base));
  const row = below.filter(({ base, size }) => first - base < 0.4 * size);
  const values = piecesOf(row.sort((a, b) => a.u0 - b.u0)).filter(isValue);
  return values.length > Math.max(3, columns);
}

/** A head with lines and the rows below it without any are one table. */
function joinHeads(blocks) {
  const result = [];
  for (const block of blocks) {
    const head = last(result);
    const gap = head?.box && block.box ? head.box[1] - block.box[3] : NaN;
    // Every group of rows in a frame of its own, right below each other.
    const isSame =
      head?.kind === 'table' &&
      block.kind === 'table' &&
      !block.isParted &&
      head.isDrawn &&
      block.isDrawn &&
      head.columns === block.columns &&
      gap > -3 &&
      gap < 3 &&
      Math.abs(head.box[0] - block.box[0]) < 4 &&
      Math.abs(head.box[2] - block.box[2]) < 4;
    if (isSame) {
      for (const cell of block.cells) head.cells.push({ ...cell, row: cell.row + head.rows });
      head.rows += block.rows;
      head.box = around([head.box, block.box]);
      continue;
    }
    const isPair =
      head?.kind === 'table' &&
      block.kind === 'table' &&
      head.isDrawn &&
      !block.isDrawn &&
      head.rows <= 6 &&
      block.rows > head.rows &&
      head.columns === block.columns &&
      gap > -3 &&
      gap < 40;
    if (isPair) {
      const [upper, lower] = [columnsOf(head), columnsOf(block)];
      const isAligned = upper.every(
        (box, at) =>
          !box || !lower[at] || Math.min(box[2], lower[at][2]) > Math.max(box[0], lower[at][0])
      );
      const isWords = head.cells.every(({ glyphs }) => {
        const text = glyphs
          .map(({ char }) => char)
          .join('')
          .trim();
        return !/^[\d.,]{4,}$/.test(text) || /^(19|20)\d\d$/.test(text);
      });
      if (isAligned && isWords) {
        for (const cell of block.cells) head.cells.push({ ...cell, row: cell.row + head.rows });
        head.rows += block.rows;
        head.box = around([head.box, block.box]);
        head.isDrawn = false;
        head.isJoined = true;
        continue;
      }
    }
    result.push(block);
  }
  return result;
}

/** The cells of tables without drawn cells get their paragraphs as well. */
function finishTables(blocks, state, context) {
  for (const block of blocks) {
    if (block.kind !== 'table' || block.isDrawn) continue;
    spreadNames(block);
    for (const cell of block.cells) {
      cell.blocks = cell.lines.length
        ? paragraphsOf(
            cell.lines.map(line => itemOf(line, state.turn)),
            { ...context, isCell: true }
          )
        : [];
      if (cell.extras) addTo(cell.blocks, cell.extras);
    }
  }
}

/** Put a figure or a field into the cell it lies in. */
function placeInCell(item, atoms) {
  const table = atoms.find(({ kind, box }) => kind === 'table' && shareInside(item.box, box) > 0.6);
  if (!table) return false;
  const [u, v] = [(item.box[0] + item.box[2]) / 2, (item.box[1] + item.box[3]) / 2];
  let cell = table.cells.find(({ box }) => box && isInside(box, u, v));
  if (!cell && !table.isDrawn) {
    // Without lines the nearest text tells the cell.
    let nearest = Infinity;
    for (const other of table.cells) {
      for (const line of other.lines || []) {
        const away = Math.abs(line.base - v) * 3 + Math.max(0, line.u0 - u, u - line.u1);
        if (away < nearest) [nearest, cell] = [away, other];
      }
    }
  }
  if (!cell) return false;
  const atom = item.kind ? item : { kind: 'figure', ...item, glyphs: [] };
  if (cell.blocks) cell.blocks.push(atom);
  else (cell.extras ??= []).push(atom);
  return true;
}

/** The figures and fields in the cells of a table. */
const atomsInCells = ({ cells = [] }) =>
  cells.flatMap(({ blocks = [], extras = [] }) => [...blocks, ...extras]);

/** Slanted text, one line for each run of text objects, and for each word along a circle. */
function askewLines(glyphs) {
  const lines = [];
  let before = null;
  for (const glyph of glyphs) {
    const isNext =
      before &&
      before.curve === glyph.curve &&
      (glyph.curve !== undefined || glyph.order - before.order <= 2);
    // A sign behind a word along a circle that is none of its letters.
    const isSign = glyph.curve === undefined && !LETTERS.test(glyph.char);
    if (isNext || (isSign && before && glyph.order - before.order <= 2)) last(lines).push(glyph);
    else lines.push([glyph]);
    before = glyph;
  }
  return lines
    .filter(line => line.some(({ char }) => LETTERS.test(char)))
    .map(line => {
      line.forEach((glyph, index) => {
        glyph.isWord =
          glyph.curve === undefined
            ? index > 0 && (glyph.isAfterGap || line[index - 1].isSpace)
            : glyph.isCurveWord;
      });
      return [lineOf(line)];
    });
}

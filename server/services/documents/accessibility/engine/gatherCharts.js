// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A drawn chart is one figure with its labels: the numbers at its axes, the
 * names of its bars, its legend. Without this a reader hears them as loose
 * words around a picture. The title, the caption and the source stay text.
 *
 * Maps are gathered after the charts, see `gatherMaps.js`.
 *
 * Works on the plan. The labels keep their letters in the file: they are moved
 * into the figure, and only short pieces are ever moved.
 *
 * @module services/documents/accessibility/engine/gatherCharts
 */

import {
  areaOf,
  common,
  gapsOf,
  heightOf,
  isBeside,
  join,
  middleOf,
  padded,
  shareIn,
  widthOf,
  within
} from './boxes.js';
import { provenCharts } from './chartEvidence.js';
import { barsOf, isSolid } from './drawnBars.js';
import { drawnDiagrams, namedDiagrams } from './gatherDiagrams.js';
import { gatherMaps, hasLooseLegend, titleBlocksIn } from './gatherMaps.js';
import { stripsIn } from './joinStrips.js';
import { gatherRound } from './gatherRound.js';
import { linesOf } from './legends.js';
import { openTables } from './openTables.js';
import { ringsIn } from './rings.js';
import { sortLegends } from './sortLegends.js';
import { gatherPlanNumbers } from './planNumbers.js';
import { splitPanels } from './splitPanels.js';
import { gathererOf } from './readingView.js';
import { freeTitleBlocks } from './titleBlock.js';
import { nearIn } from './touching.js';

const HEADING = /^H[1-6]?$/;
/** What names a drawing or says where it comes from. */
const ABOUT =
  /^\W*(?:Abb(?:ildung)?|Bild|Fig(?:ure)?|Grafik|Graphik|Karte|Diagramm|Tab(?:elle)?|Table|Chart|Schaubild|Übersicht|Quellen?|Source|Datenquelle|Datenbasis|Daten|Stand|Anmerkung(?:en)?|Hinweis|Note|Seite|Page|Kartengrundlage|Eigene|Entwurf)(?![\p{L}-])|©|https?:|www\./iu;
/** Numbers with what belongs to them: `12,5 %`, `2015/16`, `1.200 €`, `65+`. */
const NUMBER =
  /^[^\p{L}\d]{0,3}\d[\d\s.,:'’/%‰€$§°+<>=()\-–−*²³]*(?:\s?(?:%|‰|€|EUR|TEUR|Mio|Mrd|Tsd|km|ha|m|t|kg|h|Jahre|u|ä|bis|unter|und|mehr|älter|über|J)[.²³]?\)?){0,3}$/iu;
const SENTENCE_END = /\p{L}{2}[)“”"]?\.$/u;
const SHORT_FORM =
  /(?:^|[\s(])(?:etc|usw|ggf|bzw|ca|inkl|zzgl|Nr|Mio|Mrd|Tsd|Str|EW|insg|sonst)\.$/iu;
const WORD = /\d[\d.,]*|\p{L}+/gu;
const LETTERS = /[\p{L}\p{N}]/gu;

/** Letters. */
const LONGEST_LABEL = 40;
/** A text beside a sign of the legend can be longer. */
const LONGEST_LEGEND = 90;
/** Of a small sign: what is so much larger than it is the ground it stands on, and no bar of it. */
const LARGE_GROUND = 10;
const SMALL_SIGN = 400;
/** Points: how thick a line is, and how far apart two parts of one drawing stand. */
const THIN_LINE = 1.5;
const NEXT_PART = 10;
/** Shapes of a drawing that lines with names point to. */
const FEWEST_DRAWN = 5;
/** In heights of a letter: what is smaller is a sign of a legend with its name. */
const LOWEST_DRAWING = 2.5;
const NARROWEST_DRAWING = 5;
const MOST_WORDS = 6;
/** Letters: `Mio. €` on each of some bars. */
const MOST_WORDS_ON_BARS = 60;
/** Points. What is smaller is a sign or a logo. */
const SMALLEST_SIDE = 45;
const SMALLEST_AREA = 5000;
/** Letters in a line of such names, and from one line to the next, in heights of its letters. */
const LONGEST_NAME = 25;
const LOOSE = 1.6;
const FEWEST_LABELS = 3;
/** Names of points in one chart. */
const MANY_NAMES = 6;
/** What an axis counts, and the line of an average. */
const MEASURE =
  /\s(?:in|je)\s(?:%|EUR|Euro|Prozent|Mio\.?|Tsd\.?|km²?|Jahren)(?:\s(?:EUR|Euro|€))?\)?$|^(?:\(?(?:in|je|pro|per)\s|Anzahl|Personen|Einwohner|Alter|Jahre?|Prozent|Anteile?|Angaben|Tsd|Mio|Mrd|Mill|TEUR|EUR|Euro|Index|Number|Percent|[%‰€])(?!\p{L})/iu;
const AVERAGE =
  /^\W*(?:Ø|(?:Durchschnitt|Mittelwert|Median|Mittel|Average|Mean)(?:swert|lich)?(?!\p{L}))/iu;
/** Share of the cells of a table that is no table. */
const MOST_FILLED = 0.85;
/** Points between a chart and its legend. */
const LEGEND_GAP = 40;
/** Points between the pieces of one drawing. */
const PIECE_GAP = 8;
/** Points two pieces of the same height may differ. */
const SAME_EDGE = 10;
/** Of a figure beside a chart that is a piece of it. */
const PIECE_SHARE = 0.12;
/** How far labels may make a chart larger, as a share of its side. */
const GROWTH = 0.75;
/** Points it may always grow, and by its legend. */
const SMALLEST_ROOM = 60;
const LEGEND_ROOM = 220;
/** Of the page. A larger frame is that of the page. */
const LARGEST_FRAME = 0.6;
/** Of a frame, the least that the picture of its chart fills. */
const LEAST_OF_FRAME = 0.5;
/** Share of the parts of two charts that lie in their two frames. */
const LEAST_FRAMED = 0.8;
/** Letters of a description that two drawings share by chance, and points between two of its pieces. */
const SHORT_ALT = 20;
const TWIN_GAP = 40;
/** Points a line of a logo is high, and how much lower one of its letters may be. */
const HIGHEST_LOGO = 80;
const LOWEST_LETTER = 0.6;
/** Of its height, between two letters of a logo. */
const LETTER_GAP = 0.3;
/** Points from a drawing to the text above it. */
const TITLE_ROOM = 60;
/** Points from a chart to a piece of it that looks like its others. */
const LIKE_GAP = 30;

/** Of the box of a photo: a larger picture is the photo, and a larger chart has it as its ground. */
const MOST_OF_PHOTO = 0.5;
/** Points between two things that a line ties together, also with a word between them. */
const TIED = 30;
/** Points for the names under a row of signs. */
const NAMES_ROOM = 32;

const isAnnotation = ({ annotation }) => annotation !== undefined;
const sideOf = box => Math.max(widthOf(box), heightOf(box));
const grownBy = ([left, low, right, top], by) => [left - by, low - by, right + by, top + by];
const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];
const cellsOf = node =>
  node.role === 'TD' || node.role === 'TH' ? [node] : (node.children || []).flatMap(cellsOf);

/**
 * The bars, curves and pieces among the shapes of a figure. Lines and grounds of a table are not:
 * its stripes are all equally wide, and as wide as the table.
 */
function drawnParts(shapes, core) {
  const solid = shapes.filter(
    ({ box, isPicture }) => !isPicture && Math.min(widthOf(box), heightOf(box)) >= 1.5
  );
  const isCurved = ({ hasCurves, points = 0, rects }) => hasCurves || (points > 6 && !rects);
  const curved = solid.filter(isCurved).map(({ box }) => box);
  const plain = solid
    .filter(shape => !isCurved(shape))
    .flatMap(({ rects, box }) => rects || [box])
    .filter(box => areaOf(box) < 0.8 * areaOf(core));
  const widths = new Set(plain.map(box => Math.round(widthOf(box) / 2)));
  const bars = plain.filter(
    box => widths.size >= FEWEST_LABELS || widthOf(box) < 0.8 * widthOf(core)
  );
  return { drawn: [...curved, ...bars], signs: curved.length * FEWEST_LABELS + bars.length };
}

const isSideways = matrix => Math.abs(matrix[1]) > 0.2 * Math.abs(matrix[0]);

/** The letters and the place of every node of a page. */
class Page {
  constructor({ characters, shapes, pageBox, annotations = [] }, index, gather, owned) {
    this.gather = gather;
    this.index = index;
    this.area = areaOf(pageBox);
    this.pageBox = pageBox;
    /** Places to fill in. */
    this.fields = annotations.filter(({ subtype }) => subtype === 'Widget').map(({ box }) => box);
    this.letters = new Map();
    for (const letter of characters) {
      if (!this.letters.has(letter.text.key)) this.letters.set(letter.text.key, []);
      this.letters.get(letter.text.key).push(letter);
    }
    this.shapes = shapes.map(shape => ({
      ...shape,
      box: shape.clip ? within(shape.box, shape.clip) : shape.box
    }));
    this.shapesNear = nearIn(this.shapes);
    // Of two shapes with one key the first one counts.
    this.shapeBoxes = new Map(this.shapes.map(({ key, box }) => [key, box]).reverse());
    this.signsNear = nearIn(this.shapes.filter(isSign));
    this.free = this.shapes.filter(({ key }) => key && !owned.has(key));
    this.bars = [];
    /** Figures that hold one of several drawings of the same kind. */
    this.panels = new Set();
    /** Photos behind a chart. */
    this.grounds = new Set();
    /** Places that are charts for sure, from `provenCharts`. */
    this.proven = [];
    this.owned = owned;
    /** The plan lies on its side: most of its letters run up or down the page. */
    this.isTurned =
      2 * characters.filter(({ text: { matrix } }) => isSideways(matrix)).length >
      characters.length;
  }

  textOf(node) {
    return node.text || this.gather(node).text;
  }

  /** With a space between two labels, which the text of the structure can lack. */
  spelled({ content = [], children }) {
    return this.gather({ content, children }).text;
  }

  lettersOf(node) {
    // A paragraph can go on on the next page, and the keys there are the same as here.
    return contentOf(node).flatMap(({ page = this.index, keys = [], from = 0, to = Infinity }) =>
      page === this.index ? keys.flatMap(key => (this.letters.get(key) || []).slice(from, to)) : []
    );
  }

  /**
   * A chart on a photo is no part of it: what is drawn at the chart, and what a line ties to it,
   * leaves the figure of the photo.
   */
  freeFromPhotos(nodes) {
    const photos = nodes.filter(node => isWholeOn(node, this) && node.isPicture);
    for (const chart of this.proven) {
      const photo = photos.find(
        ({ box }) =>
          shareIn(chart.box, box) > 0.8 && areaOf(chart.box) < MOST_OF_PHOTO * areaOf(box)
      );
      const drawn = photo ? this.shapesOf(photo) : [];
      const isGround = ({ box, isPicture }) =>
        isPicture && areaOf(box) > MOST_OF_PHOTO * areaOf(photo.box);
      if (!drawn.some(isGround)) continue;
      const rest = drawn.filter(
        shape => !isGround(shape) && heightOf(shape.box) < 1.5 * heightOf(chart.box)
      );
      const own = new Set(chart.shapes.filter(shape => rest.includes(shape)));
      let reach = [chart.box];
      while (reach.length) {
        const next = rest.filter(
          ({ box }, at) =>
            !own.has(rest[at]) && reach.some(other => Math.max(...gapsOf(box, other)) < TIED)
        );
        next.forEach(shape => own.add(shape));
        reach = next.map(({ box }) => box);
      }
      if (!own.size) continue;
      const whole = [chart.axis || chart.box, ...[...own].map(({ box }) => box)].reduce(join);
      const isUnder = ({ box }) =>
        box[3] < whole[1] && gapsOf(box, whole)[0] === 0 && whole[1] - box[3] < LEGEND_ROOM / 2;
      const signs = rest.filter(shape => !own.has(shape) && isSign(shape) && isUnder(shape));
      // A row of signs under the chart, each over its name.
      const row = signs.filter(
        ({ box }) => signs.filter(other => Math.abs(other.box[3] - box[3]) < 3).length > 1
      );
      row.forEach(shape => own.add(shape));
      if (row.length) {
        const [, bottom, , top] = row.map(({ box }) => box).reduce(join);
        chart.legend = [whole[0], bottom - NAMES_ROOM, whole[2], top];
      }
      const isAt = key => {
        const letters = this.letters.get(key)?.map(({ box }) => box);
        return Boolean(letters) && shareIn(letters.reduce(join), whole) > 0.9;
      };
      chart.texts = contentOf(photo)
        .flatMap(item => item.keys || [])
        .filter(isAt);
      const keys = new Set([...[...own].map(({ key }) => key), ...chart.texts]);
      photo.content = photo.content
        .map(item =>
          item.keys ? { ...item, keys: item.keys.filter(key => !keys.has(key)) } : item
        )
        .filter(item => !item.keys || item.keys.length);
      this.free.push(...own);
      chart.shapes = [...new Set([...chart.shapes, ...own])];
      chart.isOnPhoto = true;
      this.grounds.add(photo);
    }
  }

  /** How many shapes that are no lines of a table begin in a box. */
  drawnIn(place) {
    const [left, bottom, right, top] = place;
    return this.shapesNear(place).filter(({ box, isPicture }) => {
      const [x, y] = [middleOf(box, 0), middleOf(box, 1)];
      const isInside = x > left && x < right && y > bottom && y < top;
      return isInside && !isPicture && Math.min(widthOf(box), heightOf(box)) > 1.5;
    }).length;
  }

  boxOf(key) {
    const letters = this.letters.get(key)?.map(({ box }) => box);
    return letters?.length ? letters.reduce(join) : this.shapeBoxes.get(key);
  }

  /** How many texts of a place are numbers. */
  numbersIn(place) {
    return [...this.letters.values()].filter(letters => {
      const text = letters.map(({ code }) => String.fromCodePoint(code || 32)).join('');
      return shareIn(letters.map(({ box }) => box).reduce(join), place) > 0.9 && NUMBER.test(text);
    }).length;
  }

  /** Whether shapes are the ground of texts: numbers stand on bars, words on cards. */
  hasWordsOn(shapes) {
    let [words, digits] = [0, 0];
    for (const { code, box } of [...this.letters.values()].flat()) {
      if (code <= 32 || !shapes.some(shape => shareIn(box, shape.box) > 0.9)) continue;
      const char = String.fromCodePoint(code);
      if (/\p{L}/u.test(char)) words += 1;
      else if (/\d/.test(char)) digits += 1;
    }
    return words > MOST_WORDS_ON_BARS && words > 2 * digits;
  }

  /** Whether bars of a chart take most of a box. */
  barsIn(box) {
    return this.bars.some(bars => shareIn(box, bars) > 0.5);
  }

  hold(shape) {
    this.free.splice(this.free.indexOf(shape), 1);
    return shape.key;
  }

  /** Bars and slices that were left out, though they look like the ones a figure has. */
  complete(node) {
    const keys = new Set(contentOf(node).flatMap(({ keys: own = [] }) => own));
    const own = this.shapes.filter(shape => keys.has(shape.key) && isSolid(shape, this.area));
    if (own.length < FEWEST_LABELS) return;
    const size = areaOf(own.map(({ box }) => box).reduce(join));
    const most = size < SMALL_SIGN ? LARGE_GROUND * size : Infinity;
    const isAlike = ({ box, color }) =>
      areaOf(box) < most &&
      own.some(
        other =>
          Math.max(...gapsOf(other.box, box)) < LIKE_GAP &&
          (String(other.color) === String(color)
            ? Math.max(widthOf(box), heightOf(box)) > SAME_EDGE
            : Math.abs(widthOf(other.box) - widthOf(box)) < 1 ||
              Math.abs(heightOf(other.box) - heightOf(box)) < 1)
      );
    const found = [];
    for (let isMore = true; isMore;) {
      const next = this.free.filter(shape => isSolid(shape, this.area) && isAlike(shape));
      isMore = next.length > 0;
      for (const shape of next) {
        own.push(shape);
        found.push(this.hold(shape));
      }
    }
    if (found.length) node.content = [...contentOf(node), { page: this.index, keys: found }];
  }

  /** The frame or the ground around a chart, when there is one with nothing else in it. */
  frameOf(core, others) {
    return this.shapes
      .filter(({ box, isPicture }) => !isPicture && areaOf(box) < LARGEST_FRAME * this.area)
      .flatMap(({ box, rects }) => [box, ...(rects || [])])
      .filter(
        box =>
          shareIn(core, box) > 0.98 &&
          areaOf(box) > 1.1 * areaOf(core) &&
          !others.some(other => shareIn(other, box) > 0.3)
      )
      .sort((a, b) => areaOf(b) - areaOf(a))[0];
  }

  shapesOf(node) {
    const keys = new Set(contentOf(node).flatMap(({ keys: own = [] }) => own));
    return this.shapes.filter(({ key }) => keys.has(key));
  }

  /** What a figure draws, and what that covers: its own box can be wider. */
  drawnBy(node) {
    const shapes = this.shapesOf(node);
    const letters = this.lettersOf(node).map(({ box }) => box);
    const boxes = [...shapes.map(({ box }) => box), ...letters];
    const core = shapes.length ? boxes.reduce(join) : node.box;
    const { drawn, signs } = drawnParts(shapes, core);
    return { core, box: core, letters, drawn: node.isPicture ? [core] : drawn, signs };
  }

  /** A node as this module looks at it. */
  look(node) {
    const letters = this.lettersOf(node).filter(({ code }) => code > 32);
    if (!letters.length) return null;
    const box = letters.map(letter => letter.box).reduce(join);
    const [{ text }] = letters;
    const size = text.fontSize * Math.hypot(text.matrix[2], text.matrix[3]) || 1;
    return {
      node,
      box,
      size,
      letters,
      count: letters.length,
      isTurned: isSideways(text.matrix)
    };
  }
}

/** An entry of a list, or the second half of a word. */
const isListed = text =>
  /^(?:[^\p{L}\p{N}\s]{1,3}\s|[-\u00AD]\p{Ll}|[.•▪■●:]+)/u.test(text) &&
  !/^[=+Ø<>%‰€$]/u.test(text);

function kindOf(text) {
  const count = (text.match(LETTERS) || []).length;
  if (!text || ABOUT.test(text)) return null;
  if (NUMBER.test(text)) return 'number';
  if (count <= 2) return 'code';
  const words = text.split(/\s+/);
  // Numbers of an axis that came out as one line.
  if (words.length > 1 && words.every(word => NUMBER.test(word))) return 'number';
  // The end of a sentence, and what says that something follows.
  if (
    /[:;!?]$|(?<!\b(?:bzw|usw|inkl|zzgl|insg|sonst|Mio|Mrd|Tsd|Mill))(?<=\p{L}{3})\.\s\p{Lu}/u.test(
      text
    )
  )
    return null;
  if (words.length > 3 && SENTENCE_END.test(text) && !SHORT_FORM.test(text)) return null;
  if (isListed(text)) return null;
  if (count <= LONGEST_LABEL && words.length <= MOST_WORDS) return 'name';
  return count <= LONGEST_LEGEND ? 'long' : null;
}

/** Signs of a legend: small and of different looks. */
export const isSign = ({ box, isPicture }) =>
  !isPicture && widthOf(box) <= 36 && heightOf(box) <= 16 && widthOf(box) + heightOf(box) > 3;

/** The sign of the legend right before a text. */
export const signOf = ({ box, size }, signs) =>
  signs.find(
    sign =>
      sign.box[2] <= box[0] + 2 &&
      box[0] - sign.box[2] < 1.6 * size &&
      sign.box[3] > box[1] &&
      sign.box[1] < box[3] &&
      Math.abs(middleOf(sign.box, 1) - (box[3] - 0.5 * size)) < 0.8 * size
  );

const signsBefore = ({ box: [left, low, , high], size }, { signsNear }) =>
  signsNear([left - 2 * size, low, left + 2, high]);

/** The signs before a text or before the entries of a list. */
const signsAt = (node, seen, page) =>
  (node.role === 'L' ? (node.children || []).map(entry => page.look(entry)) : [seen])
    .map(part => part && signOf(part, signsBefore(part, page)))
    .filter(Boolean);

/** A sign belongs to a legend when others in its row or column look different. A bullet does not. */
const isLegend = (own, { signsNear }) =>
  own.some(({ box, ...look }) =>
    signsNear(box, 5 * LEGEND_GAP).some(
      other =>
        isDifferent(other, look) &&
        Math.abs(widthOf(other.box) - widthOf(box)) < 2 &&
        Math.abs(heightOf(other.box) - heightOf(box)) < 2 &&
        (Math.abs(other.box[0] - box[0]) < 3 || Math.abs(other.box[1] - box[1]) < 3) &&
        Math.max(...gapsOf(other.box, box)) < 5 * LEGEND_GAP
    )
  );

/** The entries of a legend stand beside several charts at times: each one is looked at alone. */
const partsOf = (node, page) =>
  node.role === 'L' && signsAt(node, null, page).length >= 0.5 * (node.children || []).length
    ? node.children
    : [node];

/** Nodes that can be labels of a chart, each with its text and its place. */
function candidatesOf(nodes, page) {
  const isOdd = ({ annotation, page: at }) => annotation !== undefined || at !== page.index;
  const found = [];
  for (const node of nodes.flatMap(each => partsOf(each, page))) {
    const { role } = node;
    const isHeading = HEADING.test(role);
    if (!isHeading && !['P', 'L', 'LI', 'Table'].includes(role)) continue;
    const seen = contentOf(node).some(isOdd) ? null : page.look(node);
    if (!seen) continue;
    const text = page.textOf(node);
    const isMany = role === 'L' || role === 'Table';
    const kind = isMany ? kindOfMany(node, page) : kindOfText(seen, text, role);
    if (!kind || (isHeading && kind !== 'number' && kind !== 'code')) continue;
    const signs = role === 'Table' ? [] : signsAt(node, seen, page);
    found.push({
      ...seen,
      text,
      kind,
      sign: signs[0],
      names: Math.max(isLegend(signs, page) ? 2 : 1, signs.length),
      reach: [seen.box, ...signs.map(({ box }) => box)].reduce(join),
      isLegend: isLegend(signs, page),
      isDrawnOver: page.drawnIn(seen.box) >= FEWEST_LABELS
    });
  }
  return found;
}

/** Texts of the page that no node holds: a legend or a number that was taken for the foot of the page. */
function leftOut(page) {
  const said = letters => letters.map(({ code }) => String.fromCodePoint(code || 32)).join('');
  const known = new Set();
  for (const [key, letters] of page.letters) {
    if (page.owned.has(key)) known.add(`${said(letters)} ${letters[0].box.map(Math.round)}`);
  }
  return [...page.letters]
    .filter(
      ([key, letters]) =>
        !page.owned.has(key) &&
        !letters[0].text.isHidden &&
        !known.has(`${said(letters)} ${letters[0].box.map(Math.round)}`)
    )
    .map(([key, letters]) => ({
      role: 'P',
      text: said(letters).trim(),
      content: [{ page: page.index, keys: [key] }],
      isLeftOut: true
    }))
    .filter(({ text }) => text);
}

/** Names of bars that came out as one text: short lines, further apart than those of a text. */
function isColumn({ letters, size, isTurned }) {
  if (isTurned) return false;
  const lines = [];
  for (const { y } of letters) {
    if (!lines.length || Math.abs(lines.at(-1) - y) > 0.5 * size) lines.push(y);
  }
  const steps = lines.slice(1).map((y, at) => lines[at] - y);
  return (
    steps.length > 1 &&
    steps.every(step => step > LOOSE * size) &&
    letters.length <= LONGEST_NAME * lines.length
  );
}

function kindOfText(seen, text, role) {
  const kind = kindOf(text);
  const isNames = kind === null || kind === 'name' || kind === 'long';
  return isNames && role === 'P' && !ABOUT.test(text) && isColumn(seen) ? 'column' : kind;
}

const rowsOf = node => (node.role === 'TR' ? [node] : (node.children || []).flatMap(rowsOf));

/** A real table has a value in most of its cells. Names of points in a chart leave most of them empty. */
function isFull(node, page) {
  const cells = cellsOf(node);
  const filled = cells.filter(cell => contentOf(cell).length && page.textOf(cell)).length;
  return rowsOf(node).length > 2 && filled > MOST_FILLED * cells.length;
}

/** A list or a table that is nothing but labels. */
function kindOfMany(node, page) {
  if (node.role === 'Table' && isFull(node, page)) {
    // Values that stand on bars, and nothing else.
    const { box } = page.look(node);
    const isValues = cellsOf(node).every(cell => NUMBER.test(page.textOf(cell) || '0'));
    return isValues && page.barsIn(box) ? 'table' : null;
  }
  const parts = node.role === 'Table' ? cellsOf(node) : node.children || [];
  const texts = parts.map(part => page.textOf(part)).filter(Boolean);
  const kinds = texts.map(kindOf);
  if (!texts.length || kinds.includes(null) || kinds.includes('long')) return null;
  return node.role === 'Table' ? 'table' : 'name';
}

/** Whether bars, curves, pieces or other labels are close to a label that stands inside the box of a chart. */
const isAtDrawing = ({ box, size }, { drawn, letters, labels }) =>
  drawn.some(shape => Math.max(...gapsOf(box, shape)) < 4 * size) ||
  letters.some(letter => Math.max(...gapsOf(box, letter)) < 0.6 * size) ||
  labels.some(label => Math.max(...gapsOf(box, label.box)) < size);

/**
 * A text in a proven chart: on its drawing, or short names in rows right under it. A row of names
 * can be one text.
 */
function isInProven({ box, size, node, lines }, { proven, labels }) {
  if (HEADING.test(node.role)) return false;
  return proven.some(({ box: chart, axis, legend, isOnPhoto, words, isLevel }) => {
    if (words?.length && lines.every(line => words.some(word => shareIn(line.box, word) > 0.8)))
      return true;
    const whole = axis ? join(chart, axis) : chart;
    if (shareIn(box, whole) > 0.9) return true;
    if (!lines.every(({ count }) => count <= LONGEST_LABEL)) return false;
    if (legend && shareIn(box, legend) > 0.9) return true;
    // `Max.` over the `942 mm` that a line ties to its bar.
    const isAtNumber = label =>
      Math.max(...gapsOf(label.box, box)) < 0.8 * Math.min(size, label.size);
    if (isOnPhoto && labels.some(isAtNumber)) return true;
    const [across, up] = gapsOf(box, chart);
    // The names of level bars stand beside them: what is under them belongs to the next chart.
    if (isLevel || across > 0 || box[3] > chart[1] + size) return false;
    const isUnderName = labels.some(
      label => label.box[1] >= box[3] - size && Math.max(...gapsOf(label.box, box)) < 0.8 * size
    );
    return up < 1.5 * size || (up < 5 * size && isUnderName);
  });
}

/** What an axis counts stands over its numbers or under the middle of the chart; an average beside its line. */
function isAxisName({ box, size, text, kind, count, node }, chartAround) {
  const { box: chart, core, frame, labels, drawn } = chartAround;
  if (kind !== 'name' && kind !== 'long') return false;
  if (HEADING.test(node.role) || heightOf(box) > 3 * size) return false;
  const sizes = labels.map(label => label.size).sort((a, b) => a - b);
  if (size > 1.2 * (sizes[sizes.length >> 1] ?? size)) return false;
  const [across, up] = gapsOf(box, chart);
  const isInFrame = Boolean(frame) && shareIn(box, frame) > 0.9;
  if (AVERAGE.test(text)) return Math.max(across, up) < 2.2 * size;
  // The legend in the frame of the chart.
  if (isInFrame && labels.length >= FEWEST_LABELS && box[3] <= core[1] && up < 5 * size)
    return true;
  const isMeasure = MEASURE.test(text);
  if (kind !== 'name' && !isMeasure) return false;
  const reach = (isInFrame ? 5 : 2.5) * size;
  if (up >= reach || across > size) return false;
  if (box[1] >= chart[3] - 2 * size)
    return count <= LONGEST_NAME && (isMeasure || drawn.every(part => box[0] < part[0] - size));
  const isCentered = Math.abs(middleOf(box, 0) - middleOf(core, 0)) < 0.12 * widthOf(core);
  return box[3] <= chart[1] + size && isCentered && (isMeasure || isInFrame);
}

/** Whether a label stands at the chart as only its labels do. */
function belongs(label, chart, labels, page) {
  const { box, reach, size, kind, sign } = label;
  if (kind === 'table')
    return shareIn(box, chart.box) > 0.6 && (label.isDrawnOver || page.barsIn(box));
  if (isAxisName(label, chart)) return true;
  if (
    shareIn(box, chart.box) > 0.5 &&
    kind !== 'column' &&
    (kind !== 'long' || sign) &&
    isAtDrawing(label, chart)
  )
    return true;
  const [across, up] = gapsOf(reach, chart.box);
  const isAtSide = up === 0 || isBeside(box, chart.box, 1, size);
  const isBelow = across === 0 || isBeside(box, chart.box, 0, size);
  const isNear = Math.hypot(across, up) < 2.2 * size;
  if (kind === 'number' || kind === 'code' || label.isTurned) {
    if (isNear && (isAtSide || isBelow)) return true;
  }
  if (kind === 'column') {
    const isLevel = box[1] > chart.box[1] - size && box[3] < chart.box[3] + size;
    return isLevel && isNear && (across > 0 || isAtDrawing(label, chart));
  }
  if (label.isLegend && Math.max(across, up) < LEGEND_GAP && (isAtSide || isBelow)) return true;
  // Names of bars stand in a row or in a column with others.
  if (!isNear) return false;
  const inRow = labels.filter(
    other =>
      other !== label &&
      Math.abs(other.box[3] - box[3]) < 0.5 * size &&
      Math.abs(other.size - size) < 0.15 * size &&
      isBeside(other.box, chart.box, 0, size)
  );
  if (across === 0 && up > 0) return inRow.length >= 2;
  const inColumn = labels.filter(
    other =>
      other !== label &&
      Math.abs(other.size - size) < 0.15 * size &&
      (Math.abs(other.reach[0] - reach[0]) < size || Math.abs(other.box[2] - box[2]) < size) &&
      isBeside(other.box, chart.box, 1, size)
  );
  const isNext = inColumn.some(other => chart.labels.includes(other));
  if (across === 0 && !isNext && !isAtDrawing(label, chart)) return false;
  // Lines of a text go on with small letters.
  const flowing = [label, ...inColumn].filter(({ text }) => /^\p{Ll}/u.test(text)).length;
  return up === 0 && inColumn.length >= 3 && flowing < Math.max(2, 0.3 * inColumn.length);
}

/** The entries of a legend that no rule took, such as `röm.-/alt-kath.` between three others. */
function completeLists(chart, nodes, taken, page) {
  const held = new Set(chart.labels.map(({ node }) => node));
  for (const list of nodes.filter(({ role }) => role === 'L')) {
    const entries = partsOf(list, page);
    if (!entries.some(entry => held.has(entry))) continue;
    for (const entry of entries) {
      const seen = held.has(entry) || taken.has(entry) ? null : page.look(entry);
      if (!seen || seen.count > LONGEST_LEGEND || shareIn(seen.box, chart.box) < 0.9) continue;
      chart.labels.push({ ...seen, node: entry, kind: 'name', names: 1, reach: seen.box });
    }
  }
}

const isDifferent = (a, b) =>
  String(a.color) !== String(b.color) ||
  String(a.lineColor) !== String(b.lineColor) ||
  a.points !== b.points;

/** A chart grows by its labels, but not over half the page. */
function grow(chart, { reach, isLegend: isWide }) {
  const next = join(chart.box, reach);
  if (chart.frame && shareIn(reach, chart.frame) > 0.95) {
    chart.box = next;
    return true;
  }
  const least = isWide ? LEGEND_ROOM : SMALLEST_ROOM;
  const room = axis => Math.max(least, GROWTH * (chart.core[axis + 2] - chart.core[axis]));
  for (const axis of [0, 1]) {
    if (chart.core[axis] - next[axis] > room(axis)) return false;
    if (next[axis + 2] - chart.core[axis + 2] > room(axis)) return false;
  }
  chart.box = next;
  return true;
}

function takeLabels(chart, labels, isFree, page) {
  let isMore = true;
  while (isMore) {
    isMore = false;
    for (const label of labels) {
      if (chart.labels.some(({ node }) => node === label.node) || !isFree(label)) continue;
      if (!belongs(label, chart, labels, page) || !grow(chart, label)) continue;
      chart.labels.push(label);
      isMore = true;
    }
  }
}

/** `Services -2.18`: the number of a bar that goes to the left stands right behind the name. */
const NAME_AND_NUMBER = /^.*?\p{L}{3}.*?\s([-−–]?\d[\d.,]*\s?%?)$/u;

/** The name in front of such a number, as a label of its own. */
function nameIn({ letters, size }, text) {
  const [, number] = NAME_AND_NUMBER.exec(text) || [];
  const own = number && letters.slice(0, -number.replace(/\s/g, '').length);
  if (!own?.length) return null;
  return {
    size,
    box: own.map(({ box }) => box).reduce(join),
    text: text.slice(0, -number.length).trim()
  };
}

/** Texts of about one line that no rule took, because one of them is long or stands alone. */
function restOf(nodes, page, taken) {
  return nodes.flatMap(node => {
    if (node.role !== 'P' || taken.has(node)) return [];
    if (contentOf(node).some(({ annotation }) => annotation !== undefined)) return [];
    const seen = page.look(node);
    const text = page.textOf(node);
    if (!seen || seen.isTurned || seen.count > LONGEST_LEGEND || ABOUT.test(text)) return [];
    if (/^[*¹²³]|^\d\)/u.test(text) || (SENTENCE_END.test(text) && !SHORT_FORM.test(text)))
      return [];
    const kind = NUMBER.test(text) ? 'number' : 'name';
    if (kind === 'name' && isListed(text)) return [];
    const name = nameIn(seen, text);
    return [{ ...seen, text, name, kind, names: 1, reach: seen.box, isLegend: false }];
  });
}

/** The usual step between things in one line, or nothing when there are too few. */
function stepOf(boxes, axis) {
  const places = boxes.map(box => middleOf(box, axis)).sort((a, b) => a - b);
  const steps = places.slice(1).map((place, at) => place - places[at]);
  const wide = steps.filter(step => step > 1).sort((a, b) => a - b);
  return wide.length >= FEWEST_LABELS - 1 ? wide[wide.length >> 1] : 0;
}

/** Whether a text continues a row or a column of labels that the chart has already. */
function isInLine({ box, size, text }, peers) {
  const isNumber = NUMBER.test(text);
  const alike = peers.filter(
    peer => Math.abs(peer.size - size) < 0.15 * size && NUMBER.test(peer.text) === isNumber
  );
  const isAt = edge => other => Math.abs(other.box[edge] - box[edge]) < 0.3 * size;
  return [
    [2, 1],
    [0, 1],
    [1, 0]
  ].some(([edge, along]) => {
    const line = alike.filter(isAt(edge)).map(peer => peer.box);
    const step = stepOf(line, along);
    // A title over the names can begin where they begin.
    if (!isNumber && edge === 0 && widthOf(box) > 1.5 * Math.max(...line.map(widthOf)))
      return false;
    const gap = Math.min(
      ...line.map(other => Math.abs(middleOf(other, along) - middleOf(box, along)))
    );
    return step > size && gap > 0.8 * size && gap < 1.7 * step;
  });
}

/** Names that end at one edge beside the bars. The lines of a text begin at one edge. */
const isColumnBeside = (label, rest, { box: chart, core }) => {
  const { box, size } = label;
  const [across] = gapsOf(box, chart);
  if (!isBeside(box, chart, 1, size) || across > SMALLEST_ROOM) return false;
  const column = rest.filter(
    other =>
      Math.abs(other.box[2] - box[2]) < 0.3 * size && Math.abs(other.size - size) < 0.15 * size
  );
  if (column.length <= FEWEST_LABELS) return false;
  const lefts = column.map(other => other.box[0]);
  const area = column.map(other => other.box).reduce(join);
  return (
    Math.max(...lefts) - Math.min(...lefts) > 2 * size && heightOf(area) > 0.6 * heightOf(core)
  );
};

/** Numbers at even steps in one row or column: an axis that nobody took. */
function isOnFreeAxis(label, rest, { box: chart }) {
  if (label.kind !== 'number' || Math.max(...gapsOf(label.box, chart)) > 2 * label.size)
    return false;
  return [
    [2, 1],
    [0, 1],
    [1, 0]
  ].some(([edge, along]) => {
    const line = rest.filter(
      ({ kind, box, size }) =>
        kind === 'number' &&
        Math.abs(box[edge] - label.box[edge]) < 0.3 * size &&
        isBeside(box, chart, along, size)
    );
    const step = stepOf(
      line.map(({ box }) => box),
      along
    );
    const places = line.map(({ box }) => middleOf(box, along)).sort((a, b) => a - b);
    const isEven = places.slice(1).every((at, i) => Math.abs(at - places[i] - step) < 0.1 * step);
    return line.length > FEWEST_LABELS && step > label.size && isEven;
  });
}

/** One more name among those of the points of a chart. */
const isAmongNames = ({ box, size, kind, count }, peers, { core }) =>
  kind === 'name' &&
  count <= LONGEST_NAME &&
  shareIn(box, core) > 0.9 &&
  peers.filter(
    peer =>
      Math.abs(peer.size - size) < 0.15 * size &&
      /\p{L}{3}/u.test(peer.text) &&
      shareIn(peer.box, core) > 0.9
  ).length >= MANY_NAMES;

const isShare = ({ text }) => /%$/.test(text) && NUMBER.test(text);

const isSameSize = (a, b) => Math.abs(a.size - b.size) < 0.15 * b.size;

const isNamedShare = ({ text }) => /%$/.test(text) && NAME_AND_NUMBER.test(text);

/** `Himbeeren 7,2 %` beside a pie whose other slices have such labels. */
const isNamedNumber = (label, peers, { box }) =>
  isNamedShare(label) &&
  label.count <= LONGEST_LABEL &&
  Math.max(...gapsOf(label.box, box)) < 2.5 * label.size &&
  peers.filter(peer => isSameSize(peer, label) && isNamedShare(peer)).length >= 2;

/** Whether each line of a text stands right over or under a number of its size. */
const isAtNumbers = (label, numbers, page) =>
  label.kind === 'name' &&
  label.count <= LONGEST_LABEL &&
  linesOf(page.lettersOf(label.node)).every(line =>
    numbers.some(number => {
      const [across, up] = gapsOf(line.box, number.box);
      const isOver = Math.abs(middleOf(line.box, 0) - middleOf(number.box, 0)) < 2 * line.size;
      return isSameSize(line, number) && across === 0 && up < 0.6 * line.size && isOver;
    })
  );

/** A figure that holds some slices of the ring of another one. */
const isOfRing = ({ node, core }, { proven }, page) =>
  !node.isPicture &&
  proven.some(
    ({ isRing, box, shapes }) =>
      isRing &&
      shareIn(core, [box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2]) > 0.9 &&
      page.shapesOf(node).some(({ key }) => shapes.some(shape => shape.key === key))
  );

/** The drawings of a chart that stand side by side, such as two pies with one legend. */
function drawingsIn({ drawn, pieces }) {
  const large = [...drawn, ...pieces.flatMap(piece => piece.drawn)]
    .filter(box => Math.min(widthOf(box), heightOf(box)) > SMALLEST_SIDE / 2)
    .sort((a, b) => a[0] - b[0]);
  const found = [];
  for (const box of large) {
    if (found.length && box[0] <= found.at(-1)[2] + 2) found.push(join(found.pop(), box));
    else found.push(box);
  }
  return found;
}

/** The name over one of two drawings side by side, when the name over the other is a label already. */
function isTwinName(label, peers, chart) {
  if (label.kind !== 'name' || label.count > LONGEST_NAME) return false;
  const drawings = drawingsIn(chart);
  const under = ({ box, size }) =>
    drawings.findIndex(
      drawing =>
        Math.abs(middleOf(box, 0) - middleOf(drawing, 0)) < 0.15 * widthOf(drawing) &&
        box[1] > drawing[3] - size &&
        box[1] - drawing[3] < 3 * size
    );
  const own = drawings.length > 1 ? under(label) : -1;
  return (
    own >= 0 &&
    peers.some(peer => {
      const other = under(peer);
      const isLevel = Math.abs(peer.box[1] - label.box[1]) < 0.3 * label.size;
      return other >= 0 && other !== own && isLevel && isSameSize(peer, label);
    })
  );
}

/**
 * All texts in the frame of a chart that is drawn as a picture, when they are only names and numbers:
 * they stand around a pie, each at its slice, and nobody can tell more from their places.
 */
function completeFrame(chart, nodes, taken, page) {
  const { core, node } = chart;
  // A pie with its ground and its names in one picture has no frame around it.
  const frame = chart.frame || chart.box;
  if (areaOf(frame) > 0.5 * page.area || areaOf(core) < LEAST_OF_FRAME * areaOf(frame))
    return false;
  const inside = nodes.filter(own => {
    if (own === node || HEADING.test(own.role)) return false;
    // `* Personal- und Fixkosten, die nicht zugeordnet werden konnten` stays text.
    if (/^\*+\)?\s?\p{L}/u.test(page.textOf(own))) return false;
    const box = own.box || page.look(own)?.box;
    return Boolean(box) && shareIn(box, frame) > 0.9;
  });
  if (inside.some(({ role }) => role !== 'P')) return false;
  const seen = inside.map(own => page.look(own)).filter(Boolean);
  const lines = [node, ...inside].flatMap(own => linesOf(page.lettersOf(own)));
  const isShort = ({ text }) =>
    (text.match(LETTERS) || []).length <= LONGEST_LABEL && !ABOUT.test(text) && !isListed(text);
  if (!lines.every(isShort) || lines.filter(isShare).length < FEWEST_LABELS) return false;
  for (const own of seen) {
    if (taken.has(own.node) || chart.labels.some(label => label.node === own.node)) continue;
    chart.labels.push({ ...own, text: page.textOf(own.node), kind: 'name', names: 1 });
    chart.box = join(chart.box, own.box);
  }
  return true;
}

/** Texts of a proven chart that no rule took. */
function completeProven(chart, nodes, taken, page) {
  const rest = nodes.flatMap(node => {
    if (node.role !== 'P' || taken.has(node) || ABOUT.test(page.textOf(node))) return [];
    if (contentOf(node).some(({ annotation }) => annotation !== undefined)) return [];
    const seen = page.look(node);
    if (!seen) return [];
    const lines = linesOf(seen.letters).map(({ text, box }) => ({
      box,
      count: (text.match(LETTERS) || []).length
    }));
    const sign = signOf(seen, signsBefore(seen, page));
    const box = sign ? join(seen.box, sign.box) : seen.box;
    return [{ ...seen, text: page.textOf(node), kind: 'name', names: 1, reach: box, lines }];
  });
  for (let isMore = true; isMore;) {
    const next = rest.filter(label => !chart.labels.includes(label) && isInProven(label, chart));
    isMore = next.length > 0;
    for (const label of next) {
      chart.labels.push(label);
      chart.box = join(chart.box, label.reach);
    }
  }
}

/** The names of slices, each over or under its number, when the numbers are labels already. */
function nameNumbers(chart, rest, peers, page) {
  const numbers = peers.filter(isShare);
  if (numbers.length < FEWEST_LABELS) return;
  const names = rest.filter(
    label => !chart.labels.includes(label) && isAtNumbers(label, numbers, page)
  );
  if (names.length < 2) return;
  for (const label of names) {
    if (grow(chart, { ...label, isLegend: true })) chart.labels.push(label);
  }
}

/** The labels that are missing in the rows and columns of a chart. */
function completeLines(chart, nodes, taken, page) {
  const rest = restOf(nodes, page, taken);
  if (!rest.length) return;
  const own = [chart.node, ...chart.labels.map(({ node }) => node)];
  const peers = own.flatMap(node => linesOf(page.lettersOf(node)));
  nameNumbers(chart, rest, peers, page);
  if (chart.node.isPicture) return;
  for (let isMore = true; isMore;) {
    isMore = false;
    for (const label of rest) {
      if (chart.labels.includes(label)) continue;
      const isLevel = [0, 1].some(axis => isBeside(label.box, chart.box, axis, label.size));
      const isMissing =
        isInLine(label, peers) ||
        (label.name && isInLine(label.name, peers)) ||
        isColumnBeside(label, rest, chart) ||
        isOnFreeAxis(label, rest, chart) ||
        isNamedNumber(label, peers, chart) ||
        isAmongNames(label, peers, chart) ||
        isTwinName(label, peers, chart);
      if (!isLevel || !isMissing) continue;
      if (!grow(chart, { ...label, isLegend: true })) continue;
      chart.labels.push(label);
      peers.push(label);
      isMore = true;
    }
  }
}

const isPiece = (piece, chart) => {
  const [across, up] = gapsOf(piece.box, chart.box);
  if (shareIn(piece.box, chart.box) > 0.6)
    return !piece.node.isPicture || areaOf(piece.box) < 0.5 * areaOf(chart.box);
  // Two halves with one scale between them, such as men and women of all ages.
  const isHalf = [0, 1].some(
    axis =>
      gapsOf(piece.core, chart.core)[1 - axis] === 0 &&
      Math.max(across, up) === 0 &&
      Math.abs(piece.core[axis] - chart.core[axis]) < SAME_EDGE &&
      Math.abs(piece.core[axis + 2] - chart.core[axis + 2]) < SAME_EDGE
  );
  if (isHalf) return !piece.node.isPicture && !chart.node.isPicture;
  if (areaOf(piece.box) > PIECE_SHARE * areaOf(chart.core)) return false;
  return (
    !piece.node.isPicture &&
    Math.max(across, up) < PIECE_GAP &&
    (isBeside(piece.box, chart.box, 0) || isBeside(piece.box, chart.box, 1))
  );
};

/** The frame or the ground most shapes of a figure lie in, and no shape of another figure. */
function groundOf(drawing, drawings, page) {
  const shareOf = (boxes, frame) =>
    boxes.filter(box => shareIn(box, frame) > 0.9).length / boxes.length;
  return page.shapes
    .filter(({ box, isPicture }) => !isPicture && areaOf(box) < LARGEST_FRAME * page.area)
    .map(({ box }) => padded(box))
    .filter(
      frame =>
        areaOf(frame) > SMALLEST_AREA &&
        shareOf(drawing.boxes, frame) > 0.6 &&
        drawings.every(other => other === drawing || shareOf(other.boxes, frame) < 0.4)
    )
    .sort((a, b) => areaOf(b) - areaOf(a))[0];
}

/** Texts and lines on the ground of another figure go to that one. */
function sortParts(figures, page) {
  const drawings = figures.flatMap(node => {
    const keys = new Set(contentOf(node).flatMap(({ keys: own = [] }) => own));
    const boxes = page.shapes.filter(({ key }) => keys.has(key)).map(({ box }) => padded(box));
    return boxes.length && !node.isPicture ? [{ node, boxes }] : [];
  });
  if (drawings.length < 2) return [];
  const sorted = new Map();
  for (const drawing of drawings) drawing.ground = groundOf(drawing, drawings, page);
  for (const { node, ground } of drawings) {
    if (!ground || node.children?.length) continue;
    const moved = new Map();
    const stays = key => {
      const box = page.boxOf(key);
      if (!box || common(padded(box), ground) > 0) return true;
      const home = drawings.find(
        other => other.ground && other.node !== node && shareIn(padded(box), other.ground) > 0.9
      );
      if (home) moved.set(home.node, [...(moved.get(home.node) || []), key]);
      return !home;
    };
    const content = node.content.map(item =>
      item.keys && item.from === undefined && item.to === undefined
        ? { ...item, keys: item.keys.filter(stays) }
        : item
    );
    if (!moved.size) continue;
    node.content = content.filter(({ keys }) => !keys || keys.length);
    for (const [home, keys] of moved) {
      const [shapes, texts] = [true, false].map(isShape =>
        keys.filter(key => page.letters.has(key) !== isShape)
      );
      home.content = [texts, home.content, shapes].flatMap(part =>
        !part.length ? [] : typeof part[0] === 'string' ? [{ page: page.index, keys: part }] : part
      );
    }
    for (const changed of [node, ...moved.keys()]) {
      changed.text = page.gather({ content: changed.content }).text;
      changed.box = page.drawnBy(changed).core.map(round);
      const { ground: frame } = drawings.find(own => own.node === changed);
      if (frame) sorted.set(changed, frame);
    }
  }
  return [...sorted];
}

/** The last text above a figure in its frame: its title. */
const titleIn = (nodes, figure, frame) =>
  nodes.findLast(
    own =>
      own !== figure &&
      own.role !== 'Figure' &&
      own.box &&
      shareIn(own.box, frame) > 0.9 &&
      own.box[1] >= middleOf(figure.box, 1)
  );

/** The text a figure is read after: its heading, or what stands right above it. */
const textAbove = (nodes, { box }, name) =>
  nodes
    .filter(own => own.role !== 'Figure' && own.box)
    .map(own => {
      const [across, up] = gapsOf(own.box, box);
      return { own, gap: Math.hypot(across, up), isName: name && own.text === name };
    })
    .filter(
      ({ own, gap, isName }) =>
        gap < TITLE_ROOM && (isName || (own.box[1] > middleOf(box, 1) && own.box[2] > box[0]))
    )
    .sort((a, b) => Number(b.isName || 0) - Number(a.isName || 0) || a.gap - b.gap)[0]?.own;

/** Two charts in one figure, each in a frame of its own, become two figures. */
function splitCharts(figure, page, nextId) {
  if (figure.isPicture || figure.children?.length) return [];
  const items = figure.content;
  if (items.some(({ from, to, annotation }) => (from ?? to ?? annotation) !== undefined)) return [];
  const parts = items.flatMap(({ keys }) =>
    keys.map(key => ({ key, isText: page.letters.has(key), box: page.boxOf(key) }))
  );
  const isIn = ({ box }, frame) => Boolean(box) && shareIn(padded(box), frame) > 0.9;
  const frames = [];
  for (const { box, isPicture } of [...page.shapes].sort((a, b) => areaOf(b.box) - areaOf(a.box))) {
    const frame = padded(box);
    if (isPicture || areaOf(box) > LARGEST_FRAME * page.area || areaOf(box) < 4 * SMALLEST_AREA)
      continue;
    if (frames.some(other => common(other, frame) > 0.05 * areaOf(frame))) continue;
    const inside = parts.filter(
      part => isIn(part, frame) && !isIn({ box: frame }, part.box || box)
    );
    const texts = inside.filter(({ isText }) => isText).length;
    if (texts >= 2 * FEWEST_LABELS && inside.length - texts >= FEWEST_LABELS) frames.push(frame);
  }
  if (frames.length < 2) return [];
  // The areas of a map are no frames: much of it lies between them.
  const framed = parts.filter(part => frames.some(frame => isIn(part, frame))).length;
  if (framed < LEAST_FRAMED * parts.length) return [];
  const homeOf = ({ box }) =>
    box
      ? frames.reduce((best, frame) =>
          Math.hypot(...gapsOf(box, frame)) < Math.hypot(...gapsOf(box, best)) ? frame : best
        )
      : frames[0];
  frames.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
  const nodes = frames.map((frame, at) => {
    const own = parts.filter(part => homeOf(part) === frame);
    const content = [true, false]
      .map(isText => own.filter(part => part.isText === isText).map(({ key }) => key))
      .filter(keys => keys.length)
      .map(keys => ({ page: page.index, keys }));
    const node = at ? { ...figure, id: nextId() } : figure;
    node.content = content;
    node.text = page.gather({ content }).text;
    node.box = page.drawnBy(node).core.map(round);
    return { node, frame };
  });
  return nodes.slice(1);
}

/** What is drawn in a real table belongs to the table, also beside a chart. */
function outsideTables(charts, nodes) {
  const tables = nodes.filter(({ role, box }) => role === 'Table' && box);
  if (!tables.length) return charts;
  return charts.flatMap(chart => {
    const isBehind = (box, table) =>
      Boolean(chart.axis) &&
      table.box[0] > chart.axis[2] + SMALLEST_SIDE &&
      gapsOf(table.box, chart.box)[1] === 0 &&
      box[2] > table.box[0];
    const shapes = chart.shapes.filter(
      ({ box }) =>
        !tables.some(table => shareIn(padded(box), table.box) > 0.5 || isBehind(box, table))
    );
    if (!shapes.length) return [];
    // Only some pieces of a shape can belong to the chart.
    const box = within(shapes.map(shape => shape.box).reduce(join), chart.box);
    return tables.some(table => shareIn(table.box, box) > 0.5) ? [] : [{ ...chart, shapes, box }];
  });
}

/** Charts that nobody took for one: their bars or curves are left, and their labels are loose texts. */
function addCharts(nodes, page, nextId) {
  const added = [];
  const found = [
    ...page.proven.map(({ shapes, texts }) => ({ shapes, texts, isProven: true })),
    ...barsOf(page.free, page.area).map(shapes => ({ shapes }))
  ];
  for (const { shapes, texts = [], isProven } of found) {
    const free = shapes.filter(shape => page.free.includes(shape));
    if (!free.length) continue;
    const box = shapes.map(shape => shape.box).reduce(join);
    const numbers = page.numbersIn([box[0] - 40, box[1] - 15, box[2] + 40, box[3] + 15]);
    if (!isProven && (numbers < FEWEST_LABELS || page.hasWordsOn(shapes))) continue;
    page.bars.push(box);
    const [host] = [...nodes, ...added]
      .filter(
        ({ role, box: other, isPicture }) =>
          role === 'Figure' && !isPicture && other && common(box, other) > 0
      )
      .sort((a, b) => common(box, b.box) - common(box, a.box));
    const content = { page: page.index, keys: [...texts, ...free.map(shape => page.hold(shape))] };
    if (host) host.content = [...contentOf(host), content];
    else {
      const node = { id: nextId(), role: 'Figure', box: box.map(round), content: [content] };
      node.isPicture = false;
      added.push(node);
    }
  }
  return added;
}

/** The first figure takes what the others draw. */
function mergeAll([first, ...others]) {
  first.content = [first, ...others].flatMap(contentOf);
  first.box = [first, ...others].map(({ box }) => box).reduce(join);
  first.isPicture &&= others.every(({ isPicture }) => isPicture);
  return others;
}

const isWholeOn = ({ role, box, children, content = [] }, { index }) =>
  role === 'Figure' && box && !children?.length && content.every(({ page }) => page === index);

/** The strips and tiles one picture is stored in. */
function joinStrips(nodes, page) {
  const pieces = nodes.filter(
    node => isWholeOn(node, page) && node.isPicture && !node.alt && !page.look(node)
  );
  const free = pieces.length > 1 ? page.free.filter(({ isPicture }) => isPicture) : [];
  return stripsIn(pieces, free).flatMap(({ figures, added }) => {
    const gone = mergeAll(figures);
    const [node] = figures;
    if (added.length)
      node.content.push({ page: page.index, keys: added.map(shape => page.hold(shape)) });
    return gone;
  });
}

/** Pieces of one drawing that all got its one description from the old structure. */
function joinTwins(nodes, page) {
  const gone = [];
  const byAlt = Map.groupBy(
    nodes.filter(node => isWholeOn(node, page) && node.alt?.length > SHORT_ALT),
    ({ alt }) => alt
  );
  for (const pieces of byAlt.values()) {
    const left = new Set(pieces);
    for (const first of pieces) {
      if (!left.delete(first)) continue;
      const own = [first];
      for (const piece of own) {
        for (const other of left) {
          if (Math.max(...gapsOf(piece.box, other.box)) > TWIN_GAP) continue;
          left.delete(other);
          own.push(other);
        }
      }
      if (own.length > 1) gone.push(...mergeAll(own));
    }
  }
  return gone;
}

/**
 * The letters of a logo, drawn one by one, are one figure: level, close and of one color. So is a
 * line of drawn letters with the logo it stands in.
 */
function joinLogos(nodes, page) {
  const isPlain = node => isWholeOn(node, page) && !node.alt && heightOf(node.box) <= HIGHEST_LOGO;
  const parts = nodes
    .filter(node => isPlain(node) && !node.isPicture && !page.look(node))
    .map(node => ({ node, box: node.box, shapes: page.shapesOf(node) }))
    .filter(({ shapes }) => shapes.length && shapes.every(({ isPicture }) => !isPicture))
    .map(part => ({ ...part, colors: new Set(part.shapes.map(({ color }) => String(color))) }))
    .sort((a, b) => a.box[0] - b.box[0]);
  const isNext = (last, part) => {
    const high = Math.max(heightOf(last.box), heightOf(part.box));
    const isLevel = [1, 3].some(side => Math.abs(last.box[side] - part.box[side]) < 0.1 * high);
    return (
      isLevel &&
      Math.min(heightOf(last.box), heightOf(part.box)) > LOWEST_LETTER * high &&
      Math.abs(part.box[0] - last.box[2]) < LETTER_GAP * high &&
      [...part.colors].every(color => last.colors.has(color))
    );
  };
  const gone = [];
  for (const { node, box } of parts) {
    const logo = parts.find(
      other =>
        other.node !== node &&
        !gone.includes(other.node) &&
        areaOf(other.box) > areaOf(box) &&
        shareIn(box, other.box) > 0.8
    );
    if (!logo) continue;
    gone.push(...mergeAll([logo.node, node]));
    logo.box = logo.node.box;
  }
  for (const part of parts) {
    if (gone.includes(part.node)) continue;
    const row = [part];
    for (const other of parts) {
      if (!row.includes(other) && !gone.includes(other.node) && isNext(row.at(-1), other))
        row.push(other);
    }
    if (row.length < 2) continue;
    gone.push(...mergeAll(row.map(({ node }) => node)));
  }
  return gone;
}

function chartsOf(nodes, page) {
  const figures = nodes
    .filter(
      node =>
        node.role === 'Figure' &&
        node.box &&
        !page.grounds.has(node) &&
        !node.children?.length &&
        contentOf(node).every(({ page: at }) => at === page.index)
    )
    .map(node => {
      if (!node.isPicture) page.complete(node);
      const drawing = page.drawnBy(node);
      const proven = node.isPicture
        ? []
        : page.proven.filter(({ box }) => shareIn(box, drawing.core) > 0.5);
      return { node, ...drawing, proven, labels: [], pieces: [] };
    })
    .sort((a, b) => areaOf(b.box) - areaOf(a.box));
  // The `1` on a slice at the foot of the page is no page number.
  const isOnDrawing = ({ box }) =>
    figures.some(
      ({ node, core }) =>
        !node.isPicture && areaOf(core) < 0.4 * page.area && shareIn(box, core) > 0.9
    );
  const labels = [
    ...candidatesOf(nodes, page),
    ...candidatesOf(leftOut(page), page).filter(
      label => label.isLegend || (label.kind === 'number' && isOnDrawing(label))
    )
  ];
  const known = new Set(labels.map(({ node }) => node));
  const running = nodes
    .flatMap(node => partsOf(node, page))
    .filter(node => node.role !== 'Figure' && !known.has(node))
    .map(node => page.look(node))
    .filter(Boolean);
  const taken = new Set();
  const isFree = ({ node }) => !taken.has(node);
  const charts = [];
  for (const figure of figures) {
    if (taken.has(figure.node)) continue;
    // One bar whose pieces are as long as their numbers say is a chart, however low it is.
    const side = Math.min(widthOf(figure.box), heightOf(figure.box));
    if (!figure.proven.length && side < SMALLEST_SIDE) continue;
    if (areaOf(figure.box) < SMALLEST_AREA) continue;
    // A ground or a frame behind the text of the page.
    const over = running.filter(({ box }) => shareIn(box, figure.box) > 0.5);
    const covered = over.reduce((sum, { count, size }) => sum + 0.5 * count * size ** 2, 0);
    const isWide = areaOf(figure.box) > 0.4 * page.area;
    if (!figure.proven.length && covered > (isWide ? 0.01 : 0.12) * areaOf(figure.box)) continue;
    if (!figure.node.isPicture && !figure.proven.length && figure.signs < FEWEST_LABELS) continue;
    // One pile of bars looks like the stripes of a table.
    if (figure.proven.length && !figure.drawn.length)
      figure.drawn = page.shapesOf(figure.node).map(({ box }) => box);
    const others = figures.filter(other => other !== figure && isFree(other));
    figure.frame = page.frameOf(
      figure.core,
      others.filter(({ core }) => areaOf(core) > SMALLEST_AREA).map(({ core }) => core)
    );
    // A label goes to the chart it is closest to, and what an axis counts to the one it stands beside.
    const isAxisOf = ({ box, isTurned }, { proven }) =>
      isTurned && proven.some(chart => isBeside(box, chart.box, 1));
    // The numbers of the axis and the names beside the bars of another chart.
    const isOfOther = node => {
      const box = node.box || page.look(node)?.box;
      return (
        Boolean(box) &&
        others.some(
          ({ proven }) =>
            !proven.some(chart => figure.proven.includes(chart)) &&
            proven.some(({ words = [] }) => words.some(word => shareIn(box, word) > 0.9))
        )
      );
    };
    const own = labels.filter(
      label =>
        isFree(label) &&
        !isOfOther(label.node) &&
        (isAxisOf(label, figure) || !others.some(other => isAxisOf(label, other))) &&
        !others.some(
          other =>
            areaOf(other.box) > SMALLEST_AREA &&
            Math.hypot(...gapsOf(label.reach, other.box)) <
              Math.hypot(...gapsOf(label.reach, figure.box)) - 0.5
        )
    );
    takeLabels(figure, own, isFree, page);
    const isFramed = figure.node.isPicture && completeFrame(figure, nodes, taken, page);
    const inside = (page.spelled(figure.node).match(WORD) || []).length;
    const numbers = figure.labels.filter(({ kind }) => kind === 'number').length;
    // Shares that stand on the picture of a pie can be a part of it already.
    const onPicture = figure.node.isPicture
      ? linesOf(page.lettersOf(figure.node)).filter(isShare).length
      : 0;
    const isChart = figure.node.isPicture
      ? numbers + onPicture >= FEWEST_LABELS
      : inside + figure.labels.reduce((sum, label) => sum + label.names, 0) >= FEWEST_LABELS;
    if (!isChart && !isFramed && !figure.proven.length) continue;
    for (const other of others) {
      if (page.panels.has(other.node)) continue;
      if (!isPiece(other, figure) && !isOfRing(other, figure, page)) continue;
      // Two charts, each with an axis of its own.
      if (figure.proven.length && other.proven.some(own => !figure.proven.includes(own))) continue;
      figure.pieces.push(other);
      figure.box = join(figure.box, other.box);
      taken.add(other.node);
    }
    takeLabels(figure, own, isFree, page);
    if (!figure.node.isPicture || inside) {
      const held = new Set([...taken, ...figure.labels.map(({ node }) => node)]);
      const isCloser = node =>
        others.some(({ core, node: other }) => {
          const { box } = node;
          if (!box || taken.has(other) || areaOf(core) < SMALLEST_AREA) return false;
          return Math.hypot(...gapsOf(box, core)) < Math.hypot(...gapsOf(box, figure.box));
        });
      completeLines(
        figure,
        nodes.filter(node => !isCloser(node) && !isOfOther(node)),
        held,
        page
      );
    }
    if (figure.proven.length)
      completeProven(
        figure,
        nodes.filter(node => !isOfOther(node)),
        new Set([...taken, ...figure.labels.map(({ node }) => node)]),
        page
      );
    completeLists(figure, nodes, taken, page);
    for (const { node } of figure.labels) taken.add(node);
    if (figure.labels.length || figure.pieces.length) charts.push(figure);
  }
  return charts;
}

/** Where a line ends: of one with corners its two ends, of a straight one both ends. */
function endsOf({ box: [left, low, right, top], ends, points, isLine }) {
  if (ends) return ends;
  if (!isLine || points !== 2) return [];
  // Only of a line that lies flat it is known where it ends.
  return top - low < THIN_LINE
    ? [
        [left, low],
        [right, low]
      ]
    : [];
}

/**
 * Names at the ends of lines that point into a drawing. Two drawings above each other that both have
 * such names are one, as the parts of a thing that are shown apart.
 *
 * @returns {Array<{ node: Object, labels: Object[], pieces: Object[], box: number[] }>}
 */
function pointedNames(nodes, page) {
  const texts = nodes
    .filter(({ role, content = [] }) => role === 'P' && !content.some(isAnnotation))
    .map(node => page.look(node))
    .filter(seen => seen && !seen.isTurned && seen.count <= LONGEST_LEGEND);
  const found = nodes
    .filter(
      node => node.role === 'Figure' && !node.isPicture && !node.isMap && node.box && !node.children
    )
    .flatMap(node => {
      const own = page.shapesOf(node);
      // Lines of the page end at many texts, and a sign has no names.
      if (own.length < FEWEST_DRAWN || areaOf(node.box) > 0.4 * page.area) return [];
      const ends = page.shapes
        .filter(({ isLine, box }) => isLine && shareIn(box, grownBy(node.box, 8)) > 0.5)
        .filter(({ box }) => sideOf(box) < sideOf(node.box))
        .flatMap(shape => endsOf(shape).map(end => ({ end, isBent: Boolean(shape.ends) })));
      const low = Math.min(widthOf(node.box), heightOf(node.box));
      const labels = texts.flatMap(label => {
        const { box, size } = label;
        const own = ends.filter(
          ({ end: [x, y] }) =>
            y > box[1] &&
            y < box[3] &&
            [box[0] - x, x - box[2]].some(gap => gap > 0.5 && gap < 0.6 * size)
        );
        if (low < LOWEST_DRAWING * size || !own.length) return [];
        return [{ ...label, isBent: own.some(({ isBent }) => isBent) }];
      });
      return labels.length ? [{ node, labels, pieces: [], box: node.box }] : [];
    });
  for (const chart of found) {
    for (const other of found) {
      if (other === chart || chart.isTaken || other.isTaken) continue;
      const [across, up] = gapsOf(chart.box, other.box);
      const shared = Math.min(chart.box[2], other.box[2]) - Math.max(chart.box[0], other.box[0]);
      const isOver = shared > 0.8 * Math.max(widthOf(chart.box), widthOf(other.box));
      if (across > 0 || up > NEXT_PART || !isOver) continue;
      other.isTaken = true;
      chart.pieces.push(other);
      chart.labels.push(...other.labels);
      chart.box = join(chart.box, other.box);
    }
  }
  return found
    .filter(({ isTaken, labels, box }) => {
      // The signs of a legend are straight lines, each beside its name.
      const led = new Set(labels.filter(({ isBent }) => isBent).map(({ node }) => node));
      const size = Math.max(...labels.map(label => label.size), 0);
      const isWide = Math.min(widthOf(box), heightOf(box)) > NARROWEST_DRAWING * size;
      return !isTaken && led.size > 1 && isWide;
    })
    .map(chart => ({
      ...chart,
      labels: [...new Map(chart.labels.map(label => [label.node, label])).values()],
      box: [chart.box, ...chart.labels.map(({ box }) => box)].reduce(join)
    }));
}

/** Behind the picture of a scan the letters are not drawn, and their places are not exact. */
const isScan = ({ characters }) =>
  characters.filter(({ text }) => text.isInvisible).length > 0.5 * characters.length;

const round = value => Math.round(value * 100) / 100;

/** The figure takes the letters and shapes of what belongs to it. */
function merge({ node, box, labels, pieces }, page) {
  const parts = [...pieces.map(piece => piece.node), ...labels.map(label => label.node)];
  node.content = [node, ...parts].flatMap(contentOf);
  node.box = box.map(round);
  const alt = [node, ...pieces.map(piece => piece.node)].map(part => part.alt).filter(Boolean);
  if (alt.length) node.alt = alt.join(' ');
  const { text } = page.gather({ content: node.content });
  if (text) node.text = text;
  return parts;
}

/** How many shares such as `21 %` stand on a picture. */
const sharesOn = ({ box }, lines) =>
  lines.filter(line => isShare(line) && shareIn(line.box, box) > 0.9).length;

/** The shapes and texts the plan names, page by page, and its highest number. */
function heldBy(plan) {
  const owned = new Map();
  let highest = 0;
  const visit = node => {
    highest = Math.max(highest, node.id || 0);
    for (const { page, keys = [] } of node.content || []) {
      if (!owned.has(page)) owned.set(page, new Set());
      keys.forEach(key => owned.get(page).add(key));
    }
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  return { owned, highest };
}

/** A person looks at a page whose legend lost its map. */
function noteLegend(plan, index) {
  const page = plan.pages?.[index];
  if (page) page.reasons = [...new Set([...(page.reasons || []), 'picture-text'])];
}

const holds = (node, wanted) =>
  wanted.has(node) || (node.children || []).some(child => holds(child, wanted));

/** The text that stands closest to a place, or else the figure it came from. */
function nextTo(box, nodes, figure) {
  const far = node => Math.hypot(...gapsOf(node.box, box));
  const texts = nodes.filter(({ role, box: own }) => own && role === 'P');
  return (
    texts.reduce((best, node) => (!best || far(node) < far(best) ? node : best), null) || figure
  );
}

/**
 * @param {Object} plan - Is changed: labels of charts move into their figures.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {{ charts: number, labels: number, pieces: number, maps: number }}
 */
export function gatherCharts(plan, pages) {
  let gather = null;
  const { owned, highest } = heldBy(plan);
  let id = highest;
  const nextId = () => (id += 1);
  const gone = new Set();
  const stats = { charts: 0, labels: 0, pieces: 0, maps: 0 };
  const byPage = new Map();
  for (const node of plan.children) {
    const at = contentOf(node)[0]?.page;
    if (at === undefined) continue;
    // A text that goes on on the next page is no label of a drawing.
    const isText = node.role !== 'Table' && node.role !== 'Figure';
    if (isText && contentOf(node).some(({ page }) => page !== at)) continue;
    if (!byPage.has(at)) byPage.set(at, []);
    byPage.get(at).push(node);
  }
  for (const [index, nodes] of byPage) {
    if (!pages[index] || isScan(pages[index])) continue;
    gather ??= gathererOf(pages);
    const page = new Page(pages[index], index, gather, owned.get(index) || new Set());
    const place = (node, before) => {
      for (const list of [nodes, plan.children]) {
        if (list.includes(node)) list.splice(list.indexOf(node), 1);
        list.splice(list.indexOf(before) + 1, 0, node);
      }
    };
    /** A new figure stands in place of the nodes whose words it has. */
    const takeWhole = ({ node, before, parts }) => {
      node.text = gather({ content: node.content }).text;
      node.box = node.box.map(round);
      place(node, before);
      for (const part of parts) {
        gone.add(part);
        nodes.splice(nodes.indexOf(part), 1);
      }
      stats.charts += 1;
      stats.labels += parts.length;
    };
    const rounds = gatherRound(nodes, page, nextId);
    rounds.forEach(takeWhole);
    // No other chart takes its words or its shapes.
    for (const { node } of rounds) nodes.splice(nodes.indexOf(node), 1);
    const lines = linesOf([...page.letters.values()].flat());
    page.proven = provenCharts(lines, page.shapes, page.area);
    page.proven.push(
      ...ringsIn(lines, page.shapes).filter(
        ring => !page.proven.some(({ box }) => common(ring.box, box) > 0)
      )
    );
    page.freeFromPhotos(nodes);
    for (const { tables, parts } of gatherPlanNumbers(nodes, page, nextId)) {
      for (const list of [nodes, plan.children]) {
        for (const { table, texts } of tables) list.splice(list.indexOf(table), 1, ...texts);
        for (const part of parts.filter(own => list.includes(own)))
          list.splice(list.indexOf(part), 1);
      }
    }
    const hasTable = () => nodes.some(({ role }) => role === 'Table');
    const hadTable = hasTable();
    const pies = nodes.filter(node => node.isPicture && node.box && sharesOn(node, lines) > 1);
    for (const { table, texts } of openTables(nodes, [...page.proven, ...pies], page, nextId)) {
      for (const list of [nodes, plan.children]) list.splice(list.indexOf(table), 1, ...texts);
    }
    page.proven = outsideTables(page.proven, nodes);
    const added = addCharts(nodes, page, nextId);
    for (const findDiagrams of [namedDiagrams, drawnDiagrams])
      findDiagrams(nodes, page, nextId).forEach(takeWhole);
    // The doubt was about the boxes of a diagram, or about the words of a chart.
    const ownPage = plan.pages?.[index];
    if (hadTable && !hasTable() && ownPage?.reasons)
      ownPage.reasons = ownPage.reasons.filter(reason => reason !== 'unsure-table');
    // What was measured as a diagram is no chart and no map, and takes no labels of others.
    for (const node of nodes.filter(({ isDiagram }) => isDiagram))
      nodes.splice(nodes.indexOf(node), 1);
    if (!added.length && !nodes.some(({ role }) => role === 'Figure')) {
      if (hasLooseLegend(nodes, page)) noteLegend(plan, index);
      continue;
    }
    for (const node of [...joinStrips(nodes, page), ...joinTwins(nodes, page)]) {
      gone.add(node);
      nodes.splice(nodes.indexOf(node), 1);
    }
    const own = nodes.filter(({ role }) => role === 'Figure');
    for (const [figure, frame] of sortParts(own, page)) {
      const title = titleIn(nodes, figure, frame);
      if (title && nodes.indexOf(title) > nodes.indexOf(figure)) place(figure, title);
    }
    for (const figure of own) {
      let before = figure;
      for (const { node, frame } of splitCharts(figure, page, nextId)) {
        place(node, titleIn(nodes, node, frame) || before);
        before = node;
      }
    }
    const figures = nodes.filter(({ role }) => role === 'Figure');
    const tables = nodes.filter(({ role, box }) => role === 'Table' && box);
    const panels = splitPanels(
      [...figures, ...added],
      page,
      nextId,
      tables.map(({ box }) => box)
    );
    if (panels.length) {
      const emptied = figures.filter(figure => !figure.content.length);
      let before = emptied[0] || figures[0] || nodes[0];
      for (const { node, name } of panels) {
        const above = textAbove(nodes, node, name);
        const isLater = above && nodes.indexOf(above) > nodes.indexOf(before);
        place(node, isLater ? above : before);
        page.panels.add(node);
        before = node;
      }
      for (const figure of emptied) {
        gone.add(figure);
        nodes.splice(nodes.indexOf(figure), 1);
      }
      added.splice(0, added.length, ...added.filter(({ content }) => content.length));
    }
    sortLegends(
      [...nodes, ...added].filter(({ role }) => role === 'Figure'),
      page
    );
    // The words of a title block look like names in a drawing.
    const blocks = titleBlocksIn(nodes, page);
    const isInBlock = ({ role, box }) =>
      role !== 'Figure' && box && blocks.some(block => shareIn(box, block) > 0.9);
    const charts = chartsOf(
      [...nodes, ...added].filter(node => !isInBlock(node)),
      page
    );
    for (const node of added) {
      const chart = charts.find(own => own.node === node);
      if (!chart) continue;
      const labels = new Set(chart.labels.map(label => label.node));
      const isOnPhoto = page.proven.some(own => own.isOnPhoto && shareIn(own.box, node.box) > 0.9);
      const title =
        isOnPhoto &&
        textAbove(
          nodes.filter(own => !labels.has(own)),
          chart,
          ''
        );
      if (title) {
        plan.children.splice(plan.children.indexOf(title) + 1, 0, node);
        continue;
      }
      const at = plan.children.findIndex(child => holds(child, labels));
      plan.children.splice(at, 0, node);
    }
    for (const chart of charts) {
      if (added.includes(chart.node) && !chart.labels.length) continue;
      merge(chart, page).forEach(node => gone.add(node));
      stats.charts += 1;
      stats.labels += chart.labels.length;
      stats.pieces += chart.pieces.length;
    }
    for (const drawing of pointedNames(
      nodes.filter(node => !gone.has(node)),
      page
    )) {
      merge(drawing, page).forEach(node => gone.add(node));
      stats.labels += drawing.labels.length;
    }
    joinLogos(
      nodes.filter(node => !gone.has(node)),
      page
    ).forEach(node => gone.add(node));
    const left = nodes.filter(node => !gone.has(node));
    for (const map of gatherMaps(left, page, kindOf, blocks)) {
      const { node, box, parts, keys } = map;
      if (keys.length) node.content = [...contentOf(node), { page: index, keys }];
      const isPiece = ({ role }) => role === 'Figure';
      const looks = own => ({ node: own });
      const pieces = parts.filter(isPiece).map(looks);
      const labels = parts.filter(part => !isPiece(part)).map(looks);
      merge({ node, box, labels, pieces }, page).forEach(part => gone.add(part));
      // Many names and points beside an axis are a chart.
      if (page.proven.some(({ box: chart }) => shareIn(chart, box) > 0.5)) delete node.isMap;
      stats.maps += 1;
    }
    const open = left.filter(node => !gone.has(node));
    for (const map of blocks.length
      ? open.filter(({ isMap, isPicture }) => isMap && !isPicture)
      : []) {
      for (const { content, box } of freeTitleBlocks(map, blocks, page)) {
        const node = { id: nextId(), role: 'P', box: box.map(round), content };
        node.text = page.textOf(node);
        place(node, nextTo(box, open, map));
        open.push(node);
      }
    }
    const kept = [...nodes, ...added].filter(node => !gone.has(node));
    if (hasLooseLegend(kept, page)) noteLegend(plan, index);
  }
  if (gone.size) {
    plan.children = plan.children.filter(node => {
      if (node.role === 'L') node.children = node.children.filter(entry => !gone.has(entry));
      return !gone.has(node) && (node.role !== 'L' || node.children.length);
    });
  }
  return stats;
}

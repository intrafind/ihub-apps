// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Puts the words somebody or something read on a scanned page onto that page,
 * as text that is not drawn. Each word lies over its picture, so the page looks
 * the same and its text can be found, copied and read out.
 *
 * @module services/documents/accessibility/engine/textLayer
 */
import { PDFDict, PDFName, PDFString } from 'pdf-lib';
import { instructionsOf, withoutTexts } from '../../../translation/engine/pdfContent.js';
import { dictAt, joinBytes, name, pageContent } from './pdfObjects.js';
import { LAST_RESORT, Source, newDescriptor, subsetName } from './fonts/embedMissing.js';
import { identityMap, writeTexts } from './fonts/characterMaps.js';
import { putStream } from './fonts/pdfObjects.js';
import { Sfnt, isTrueType } from './fonts/sfnt.js';

/** A font without serifs. Only the widths of its letters matter, and those are fitted. */
const FONT = 'Arial';
/** With fewer letters it is still a picture, and planStructure says so. */
const LEAST_LETTERS = 20;
/** From here on the words are the page, and what they were read from is its background. */
const TEXT_PAGE_LETTERS = 80;
/** Sizes of letters on scans are measured. Two that differ by less are the same. */
const SAME_SIZE = 0.12;
const SMALLEST = 2;
const LARGEST = 400;
/** Controls, and the characters PDF/UA forbids in the text of a font. */
const UNWANTED = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\uFFFD]/gu;

/** Along the text and up from it, for text that is turned by quarters, counterclockwise. */
const DIRECTIONS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1]
];

/** A box seen along the text: `[from, low, to, high]`. */
export function alongText([left, bottom, right, top], turn) {
  const [x, y] = DIRECTIONS[turn];
  const us = [left * x + bottom * y, right * x + top * y];
  const vs = [bottom * x - left * y, top * x - right * y];
  return [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)];
}

const lettersIn = lines =>
  lines.reduce(
    (sum, { words }) => sum + words.reduce((all, { text }) => all + [...text].length, 0),
    0
  );

const holds = ([left, bottom, right, top], x, y, room = 0) =>
  x >= left - room && x <= right + room && y >= bottom - room && y <= top + room;

const middleOf = ([left, bottom, right, top]) => [(left + right) / 2, (bottom + top) / 2];

/**
 * What was read on a page, without words the page has as text already and
 * without what stands in form fields.
 *
 * @param {{ lines: Array<{ words: Array<{ text: string, box: number[] }> }>, turn?: number,
 *   pictures?: number[][] }|null} read - `turn`: how the text runs on the page, in quarters
 *   counterclockwise; when left out it is upright on the page as it is shown. `pictures`: where maps,
 *   drawings and photos are, not text.
 * @param {Object} page - From `readDocument`.
 * @returns {{ page: number, turn: number, lines: Object[] }|null} Plain data, for the plan. Null when
 *   there is too little to call it text.
 */
export function scanOf(read, page) {
  if (!read?.lines?.length) return null;
  const taken = [
    ...page.characters.filter(({ code }) => code > 32).map(({ box }) => box),
    ...page.annotations.filter(({ subtype }) => subtype === 'Widget').map(({ box }) => box)
  ];
  const isFree = box => {
    const [x, y] = middleOf(box);
    return holds(page.pageBox, x, y) && !taken.some(other => holds(other, x, y));
  };
  const lines = read.lines
    .map(({ words }) => ({
      words: words.flatMap(({ text, box }) => {
        const clean = text.replace(UNWANTED, '').replace(/\s+/g, ' ').trim();
        const isBox = box?.length === 4 && box.every(Number.isFinite);
        if (!clean || !isBox || !(box[2] > box[0] && box[3] > box[1]) || !isFree(box)) return [];
        return [{ text: clean, box: box.map(value => Math.round(value * 100) / 100) }];
      })
    }))
    .filter(({ words }) => words.length);
  if (lettersIn(lines) < LEAST_LETTERS) return null;
  const pictures = (read.pictures || []).filter(
    box => box?.length === 4 && box.every(Number.isFinite) && box[2] > box[0] && box[3] > box[1]
  );
  return {
    page: page.index,
    turn: (read.turn ?? page.rotation / 90) % 4,
    lines,
    ...(pictures.length ? { pictures: pictures.map(box => box.map(Math.round)) } : {}),
    ...(read.unsureNumbers ? { unsureNumbers: read.unsureNumbers } : {}),
    ...(read.isTextUnsure ? { isTextUnsure: true } : {})
  };
}

/** The middle one of values that count more or less. */
function middle(entries) {
  const sorted = [...entries].sort((a, b) => a.value - b.value);
  let left = sorted.reduce((sum, { weight }) => sum + weight, 0) / 2;
  return sorted.find(({ weight }) => (left -= weight) <= 0)?.value;
}

/** One font for all words: the letters it needs, each with a number, a width and its extent. */
class LayerFont {
  static async make(doc, characters, fontProgram) {
    const bytes = (await fontProgram(FONT, {})) || (await fontProgram(LAST_RESORT, {}));
    if (!bytes || !isTrueType(bytes)) return null;
    const font = new LayerFont();
    const repair = { context: doc.context, fontProgram };
    const main = new Sfnt(bytes);
    const source = new Source(repair, main);
    const wanted = [];
    font.letters = new Map();
    for (const character of [...characters].sort()) {
      const place = await source.find(character);
      const from = place?.font ?? main;
      // No font has it: it gets a place without a drawing, and its text all the same.
      const width = place ? Math.round(from.widthOf(place.glyph)) || 1 : 500;
      wanted.push(place ? { ...place, width } : { glyph: null, width });
      const outline = place && from.glyphs[place.glyph];
      const isDrawn = outline?.length > 10;
      const view = isDrawn && new DataView(outline.buffer, outline.byteOffset, 10);
      font.letters.set(character, {
        code: wanted.length,
        width,
        low: isDrawn ? view.getInt16(4) / from.unitsPerEm : null,
        high: isDrawn ? view.getInt16(8) / from.unitsPerEm : null
      });
    }
    font.ref = font.write(doc, repair, main, wanted);
    return font;
  }

  write(doc, repair, main, wanted) {
    const { context } = doc;
    const newName = subsetName(main, wanted);
    const program = main.subset(wanted).save();
    const descriptor = newDescriptor(repair, newName, main, {}, true);
    putStream(doc, descriptor, 'FontFile2', program, { Length1: program.length });
    const letters = [...this.letters];
    const font = context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: newName,
      Encoding: 'Identity-H',
      DescendantFonts: [
        context.register(
          context.obj({
            Type: 'Font',
            Subtype: 'CIDFontType2',
            BaseFont: newName,
            CIDSystemInfo: context.obj({
              Registry: PDFString.of('Adobe'),
              Ordering: PDFString.of('Identity'),
              Supplement: 0
            }),
            CIDToGIDMap: 'Identity',
            DW: 0,
            W: [1, letters.map(([, { width }]) => width)],
            FontDescriptor: context.register(descriptor)
          })
        )
      ]
    });
    const texts = new Map(letters.map(([character, { code }]) => [code, character]));
    putStream(doc, font, 'ToUnicode', writeTexts(texts, identityMap()));
    return context.register(font);
  }

  widthOf(text) {
    return [...text].reduce((sum, character) => sum + this.letters.get(character).width, 0) / 1000;
  }

  codesOf(text) {
    return [...text]
      .map(character => this.letters.get(character).code.toString(16).padStart(4, '0'))
      .join('');
  }

  /** How far a word reaches below and above its line, for a font size of 1. */
  extentOf(text) {
    let [low, high] = [Infinity, -Infinity];
    for (const character of text) {
      const letter = this.letters.get(character);
      if (letter.low === null) continue;
      low = Math.min(low, letter.low);
      high = Math.max(high, letter.high);
    }
    return high - low > 0.3 ? { low, high } : null;
  }
}

/** The size of the letters of a line, and where they stand, from the boxes of its words. */
function measure({ words }, turn, font) {
  const boxes = words.map(({ box }) => alongText(box, turn));
  const found = words.flatMap(({ text }, index) => {
    const extent = font.extentOf(text);
    if (!extent) return [];
    const [, low, , high] = boxes[index];
    const size = (high - low) / (extent.high - extent.low);
    return [{ size, base: low - extent.low * size, weight: [...text].length }];
  });
  const size =
    middle(found.map(entry => ({ value: entry.size, weight: entry.weight }))) ??
    Math.max(...boxes.map(([, low, , high]) => high - low));
  const base =
    middle(found.map(entry => ({ value: entry.base, weight: entry.weight }))) ??
    Math.min(...boxes.map(([, low]) => low));
  return { size: Math.min(LARGEST, Math.max(SMALLEST, size)), base, boxes };
}

/** Lines of nearly the same size get the same one, or each would look like a heading of its own. */
function evenSizes(lines) {
  const open = [...lines];
  const lettersOf = ({ words }) => lettersIn([{ words }]);
  while (open.length) {
    // The size most of the text has goes first.
    const counts = new Map();
    for (const line of open) {
      const step = Math.round(Math.log(line.size) / (SAME_SIZE / 2));
      counts.set(step, (counts.get(step) || 0) + lettersOf(line));
    }
    const [step] = [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best));
    const own = open.filter(({ size }) => Math.round(Math.log(size) / (SAME_SIZE / 2)) === step);
    const usual = middle(own.map(line => ({ value: line.size, weight: lettersOf(line) })));
    for (let at = open.length - 1; at >= 0; at -= 1) {
      if (Math.abs(open[at].size / usual - 1) > SAME_SIZE) continue;
      open[at].size = usual;
      open.splice(at, 1);
    }
  }
}

const number = value => String(Math.round(value * 1000) / 1000);

/** The instructions for the words of a page. */
function instructionsFor(lines, turn, font, fontName) {
  const [x, y] = DIRECTIONS[turn];
  const out = ['q BT 3 Tr 0 g 0 Tc 0 Tw 0 Ts'];
  for (const { words, size, base, boxes } of lines) {
    out.push(`/${fontName} ${number(size)} Tf`);
    words.forEach(({ text }, index) => {
      const [from, , to] = boxes[index];
      const stretch = (100 * (to - from)) / (font.widthOf(text) * size);
      const place = [from * x - base * y, from * y + base * x];
      // Also at the end of a line, or its last word and the next one are read as one.
      const space = /\p{L}-$/u.test(text) && index === words.length - 1 ? '' : ' ';
      out.push(
        `${number(stretch)} Tz ${[x, y, -y, x, ...place].map(number).join(' ')} Tm ` +
          `<${font.codesOf(text + space)}> Tj`
      );
    });
  }
  out.push('ET Q');
  return out.join('\n');
}

/**
 * The drawing of a page between `q` and `Q`, whatever it leaves open. A `Q`
 * without its `q` does nothing in a reader, and would end ours too early.
 */
function enclosed(bytes) {
  const extra = [];
  let depth = 0;
  let isInText = false;
  for (const { name: operator, start, end } of instructionsOf(bytes)) {
    if (operator === 'q') depth += 1;
    else if (operator === 'Q') {
      if (depth) depth -= 1;
      else extra.push([start, end]);
    } else if (operator === 'BT') isInText = true;
    else if (operator === 'ET') isInText = false;
  }
  const own = bytes.slice();
  for (const [start, end] of extra) own.fill(32, start, end);
  const encoder = new TextEncoder();
  return joinBytes([
    encoder.encode('q\n'),
    own,
    encoder.encode(`\n${isInText ? 'ET ' : ''}${'Q '.repeat(depth + 1)}\n`)
  ]);
}

/** The page without texts that are not drawn. What follows one on its line is none that is drawn. */
const withoutHidden = (bytes, texts) =>
  new Uint8Array(withoutTexts(bytes, texts, () => ({ matrix: [1, 0, 0, 1, 0, 0], fontSize: 0 })));

/** Resources of its own for a page, with the font under a name that is free. */
function addFont(page, ref) {
  const { context } = page.doc;
  const copy = dict => {
    const own = PDFDict.withContext(context);
    for (const [key, value] of dict?.entries() || []) own.set(key, value);
    return own;
  };
  const resources = copy(page.node.Resources());
  const fonts = copy(dictAt(resources, 'Font'));
  let fontName = 'ReadText';
  while (fonts.has(PDFName.of(fontName))) fontName += 'X';
  fonts.set(name(fontName), ref);
  resources.set(name('Font'), fonts);
  page.node.set(name('Resources'), resources);
  return fontName;
}

/**
 * @param {import('pdf-lib').PDFDocument} doc - Is changed.
 * @param {Object[]} scans - From `scanOf`. `instead`: the numbers of the texts of the page that go,
 *   because these words take their place.
 * @param {{ fontProgram: Function }} options
 * @returns {Promise<boolean>} False without a font to write with; the file is then as it was.
 */
export async function addTextLayer(doc, scans, { fontProgram }) {
  const characters = new Set([' ']);
  for (const { lines } of scans) {
    for (const { words } of lines) {
      for (const { text } of words) for (const character of text) characters.add(character);
    }
  }
  const hasWords = scans.some(({ lines }) => lines.length);
  const font = hasWords ? await LayerFont.make(doc, characters, fontProgram) : null;
  if (hasWords && !font) return false;
  const measured = scans.map(({ page, turn, lines, instead }) => ({
    page,
    turn,
    instead,
    lines: lines.map(line => ({ ...line, ...measure(line, turn, font) }))
  }));
  evenSizes(measured.flatMap(({ lines }) => lines));
  const pages = doc.getPages();
  for (const { page: index, turn, lines, instead } of measured) {
    const page = pages[index];
    const own = instead ? withoutHidden(pageContent(page), new Set(instead)) : pageContent(page);
    // A page that is only a picture loses its old text and gets no new one.
    const content = lines.length
      ? joinBytes([
          enclosed(own),
          new TextEncoder().encode(instructionsFor(lines, turn, font, addFont(page, font.ref)))
        ])
      : own;
    page.node.set(name('Contents'), doc.context.register(doc.context.flateStream(content)));
  }
  return true;
}

const areaOf = ([left, bottom, right, top]) =>
  Math.max(0, right - left) * Math.max(0, top - bottom);

/**
 * The page with the picture of the scan cut to the map, drawing or photo on it, so that this gets a
 * description of its own. Several of them are one, because the file has only one picture.
 *
 * @param {Object} page - From `readDocument`.
 * @param {Object} scan - From `scanOf`.
 */
export function withPicturePlace(page, { pictures }) {
  if (!pictures?.length) return page;
  const area = areaOf(page.pageBox);
  const whole = page.shapes
    .filter(({ isPicture, box }) => isPicture && areaOf(box) > 0.5 * area)
    .sort((a, b) => areaOf(b.box) - areaOf(a.box))[0];
  if (!whole) return page;
  const box = [0, 1, 2, 3].map(at =>
    (at < 2 ? Math.min : Math.max)(...pictures.map(picture => picture[at]))
  );
  const cut = { ...whole, box, clip: box, isCut: true };
  return { ...page, shapes: page.shapes.map(shape => (shape === whole ? cut : shape)) };
}

/**
 * The page as its structure is read: the words as if they were drawn, without
 * the picture or the outlines they were read from. What this leaves out gets no
 * place in the plan and so is not read out. A page with few words stays as it is.
 *
 * @param {Object} page - From `readDocument`, with the text layer.
 * @param {Object} scan - From `scanOf`.
 */
export function pageOfWords(page, scan) {
  const { lines, pictures = [], silent } = scan;
  if (silent) {
    const gone = new Set(silent);
    page = { ...page, characters: page.characters.filter(({ text }) => !gone.has(text.key)) };
  }
  if (!pictures.length && lettersIn(lines) < TEXT_PAGE_LETTERS) return page;
  const boxes = lines.flatMap(({ words }) => words.map(({ box }) => box));
  const [left, bottom, right, top] = page.pageBox;
  const area = (right - left) * (top - bottom);
  const sizeOf = box => (box[2] - box[0]) * (box[3] - box[1]);
  // Next to a picture of the whole page others can be real pictures; without one they are its parts.
  const hasWhole = page.shapes.some(({ isPicture, box }) => isPicture && sizeOf(box) > 0.5 * area);
  const isRead = ({ isPicture, box, isCut }) => {
    if (isCut) return false;
    if (isPicture) {
      return (
        !hasWhole ||
        sizeOf(box) > 0.5 * area ||
        sizeOf(box) < 0.01 * area ||
        boxes.some(word => holds(box, ...middleOf(word)))
      );
    }
    const [x, y] = middleOf(box);
    const height = Math.min(box[3] - box[1], box[2] - box[0]);
    return boxes.some(
      word =>
        holds(word, x, y, 1.5) && height < 1.5 * Math.min(word[3] - word[1], word[2] - word[0]) + 2
    );
  };
  const words = new Map();
  const drawn = text => {
    if (!text.isInvisible) return text;
    if (!words.has(text)) words.set(text, { ...text, isInvisible: false });
    return words.get(text);
  };
  return {
    ...page,
    isRead: true,
    shapes: page.shapes.filter(shape => !isRead(shape)),
    texts: page.texts.map(drawn),
    characters: page.characters.map(character => ({ ...character, text: drawn(character.text) }))
  };
}

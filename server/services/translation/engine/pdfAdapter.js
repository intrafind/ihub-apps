// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PDF files of the document translation: read their texts, and write a copy in
 * which these texts are translated.
 *
 * Only the instructions that draw the old text are taken out of a page. The
 * new text is set in their place, with fonts of its own (`pdfFonts`). Pictures,
 * lines, colours and links stay as they are.
 *
 * @module services/translation/engine/pdfAdapter
 */
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString
} from 'pdf-lib';
import { plainText } from '../../../../shared/documentTranslation/markers.js';
import { TranslationError } from '../errors.js';
import { markText, piecesFor, splitAtReserved } from './markedText.js';
import { openStates, outlineOf, withoutTexts } from './pdfContent.js';
import { bytesOf, fontMaker, shape, useOwnFonts } from './pdfFonts.js';
import { layOut, NOTICEABLE, styleOf } from './pdfLayout.js';
import { readPages } from './pdfPages.js';
import { boxAlong, paragraphsOf } from './pdfParagraphs.js';
import { roomFinder } from './pdfRoom.js';

const isLink = () => false;
const DEEPEST = 8;
/** Drawings in drawings multiply; no real page comes near this. */
const MOST_DRAWINGS = 10_000;
/** Fonts of a file that are looked up among the uploaded ones. */
const MOST_FONTS = 300;
const name = value => PDFName.of(value);

async function openPdf(bytes) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    if (/encrypted/i.test(error.message)) {
      throw new TranslationError(
        'TRANSLATION_PDF_PROTECTED',
        'The PDF is protected. Save a copy without protection and try again.',
        { cause: error }
      );
    }
    throw new TranslationError('TRANSLATION_FILE_DAMAGED', 'The PDF is damaged', { cause: error });
  }
}

const contentOf = stream =>
  stream instanceof PDFRawStream
    ? decodePDFRawStream(stream).decode()
    : stream.getUnencodedContents?.() || new Uint8Array();

/** The instructions of a page: one stream or several that are read as one. */
function pageContent(page) {
  const contents = page.node.Contents();
  if (!contents) return new Uint8Array();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map(item => page.doc.context.lookup(item, PDFStream))
      : [contents];
  return Buffer.concat(
    streams.flatMap(stream => [Buffer.from(contentOf(stream)), Buffer.from('\n')])
  );
}

/**
 * The page and every form it draws, by the start of the addresses `readPages`
 * gives their texts: `''`, `0/`, `0/2/`.
 */
function drawingsOf(page) {
  const { context } = page.doc;
  const found = new Map();
  const outlines = new Map();
  const pageResources = page.node.Resources();
  const objectIn = (resources, key) =>
    resources?.lookupMaybe(name('XObject'), PDFDict)?.get(name(key || ''));
  const visit = (key, ref, contentOfThis, resources, depth) => {
    if (!outlines.has(ref)) {
      const content = contentOfThis();
      outlines.set(ref, { content, ...outlineOf(content) });
    }
    const { content, texts, paths, drawings } = outlines.get(ref);
    found.set(key, { ref, content, texts, paths });
    if (depth >= DEEPEST || found.size >= MOST_DRAWINGS) return;
    let at = 0;
    for (const drawing of drawings) {
      // What a form does not name itself is looked up in the page.
      const formRef = objectIn(resources, drawing) || objectIn(pageResources, drawing);
      const form = formRef && context.lookup(formRef);
      if (!(form instanceof PDFStream) || form.dict.lookup(name('Subtype')) !== name('Form'))
        continue;
      visit(
        `${key}${at}/`,
        formRef,
        () => Buffer.from(contentOf(form)),
        form.dict.lookupMaybe(name('Resources'), PDFDict) || resources,
        depth + 1
      );
      at += 1;
    }
  };
  visit('', page.ref, () => pageContent(page), pageResources, 0);
  return found;
}

const splitKey = key => {
  const at = key.lastIndexOf('/') + 1;
  return [key.slice(0, at), key.slice(at)];
};

/** Whether both libraries see the same texts, so that an address means the same text. */
function isSame(counts, drawings) {
  for (const [key, { texts }] of counts) {
    if ((drawings.get(key)?.texts || 0) !== texts) return false;
  }
  return [...drawings].every(([key, { texts }]) => texts === 0 || counts.get(key)?.texts === texts);
}

/** Text that belongs to a picture of a page: a scan with recognised text behind it. */
function isScan({ texts, characters, shapes }, [left, bottom, right, top]) {
  const area = (right - left) * (top - bottom);
  const hasPicture = shapes.some(
    ({ box, isPicture }) => isPicture && (box[2] - box[0]) * (box[3] - box[1]) > 0.5 * area
  );
  const drawn = characters.filter(({ text }) => !text.isInvisible).length;
  return (
    (hasPicture && drawn < 30) ||
    (texts.length > 0 && texts.every(({ isInvisible }) => isInvisible))
  );
}

/** A box along the text as a box of the page. */
const boxOnPage = (turn, [u0, v0, u1, v1]) =>
  [
    [u0, v0, u1, v1],
    [-v1, u0, -v0, u1],
    [-u1, -v1, -u0, -v0],
    [v0, -u1, v1, -u0]
  ][turn];

/** Where a paragraph stands on the page as a person sees it: left, top, width, height, as parts. */
function partOfPage({ turn, lines }, pageBox, rotation) {
  const u0 = Math.min(...lines.map(line => line.u0));
  const u1 = Math.max(...lines.map(line => line.u1));
  const v1 = lines[0].v + 0.85 * lines[0].size;
  const last = lines[lines.length - 1];
  const v0 = last.v - 0.25 * last.size;
  const [l, b, r, t] = boxOnPage(turn, [u0, v0, u1, v1]);
  // A page that is shown turned clockwise is read like text that runs the other way round.
  const quarters = (((rotation % 360) + 360) % 360) / 90;
  const seen = box => boxAlong(Number.isInteger(quarters) ? quarters : 0, box);
  const [left, bottom, right, top] = seen([l, b, r, t]);
  const [pageLeft, pageBottom, pageRight, pageTop] = seen(pageBox);
  const width = pageRight - pageLeft;
  const height = pageTop - pageBottom;
  return [
    (left - pageLeft) / width,
    (pageTop - top) / height,
    (right - left) / width,
    (top - bottom) / height
  ].map(value => Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000);
}

function boxOf(page) {
  const { x, y, width, height } = page.getCropBox();
  return [x, y, x + width, y + height];
}

/** The titles of the bookmarks, in their order. */
function bookmarksOf(doc) {
  const titles = [];
  const seen = new Set();
  const visit = item => {
    for (let at = item; at && !seen.has(at); at = at.lookupMaybe(name('Next'), PDFDict)) {
      seen.add(at);
      const title = at.lookup(name('Title'));
      if (title instanceof PDFString || title instanceof PDFHexString) {
        titles.push({ item: at, text: title.decodeText() });
      }
      visit(at.lookupMaybe(name('First'), PDFDict));
    }
  };
  visit(doc.catalog.lookupMaybe(name('Outlines'), PDFDict)?.lookupMaybe(name('First'), PDFDict));
  return titles;
}

/** Signature fields that are signed. A changed file is not what was signed. */
function signaturesOf(doc) {
  const found = [];
  const visit = (fields, inherited, depth) => {
    for (const ref of fields?.asArray() || []) {
      const field = doc.context.lookup(ref);
      if (!(field instanceof PDFDict) || depth > DEEPEST) continue;
      const type = field.lookup(name('FT')) || inherited;
      if (type === name('Sig') && field.has(name('V'))) found.push({ ref, field, fields });
      visit(field.lookupMaybe(name('Kids'), PDFArray), type, depth + 1);
    }
  };
  const form = doc.catalog.lookupMaybe(name('AcroForm'), PDFDict);
  visit(form?.lookupMaybe(name('Fields'), PDFArray), null, 0);
  return found;
}

const countOf = (doc, test) =>
  doc.getPages().reduce((sum, page) => {
    const annotations = page.node.Annots()?.asArray() || [];
    return (
      sum +
      annotations.filter(ref => {
        const annotation = doc.context.lookup(ref);
        return annotation instanceof PDFDict && test(annotation);
      }).length
    );
  }, 0);

const NO_COMMENT = new Set(
  ['Link', 'Widget', 'Popup', 'PrinterMark', 'TrapNet', 'Watermark'].map(name)
);

/** A file neither library can follow is damaged, however each of them says it. */
async function openTexts(bytes, onPage) {
  try {
    return await textsOf(bytes, onPage);
  } catch (error) {
    if (error instanceof TranslationError) throw error;
    throw new TranslationError('TRANSLATION_FILE_DAMAGED', 'The PDF is damaged', { cause: error });
  }
}

/**
 * Everything the reader and the writer need, page by page. Runs the same way
 * for both, so a text has the same id.
 */
async function textsOf(bytes, onPage) {
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) {
    throw new TranslationError('TRANSLATION_FORMAT_UNSUPPORTED', 'The file is not a PDF.');
  }
  const doc = await openPdf(bytes);
  const pages = doc.getPages();
  const leftOut = {
    scannedPages: 0,
    unreadableTexts: 0,
    formFields: countOf(doc, annotation => annotation.lookup(name('Subtype')) === name('Widget')),
    documentComments: countOf(
      doc,
      annotation => !NO_COMMENT.has(annotation.lookup(name('Subtype')))
    ),
    signatures: signaturesOf(doc).length,
    pictures: 0
  };
  let id = 0;
  const total = await readPages(bytes, (content, index) => {
    const page = pages[index];
    if (!page) return;
    const pageBox = boxOf(page);
    const drawings = drawingsOf(page);
    if (isScan(content, pageBox)) {
      leftOut.scannedPages += 1;
      // It stays as it is, and so does every drawing it shares with other pages.
      onPage({ index, page, pageBox, content, drawings, found: null, texts: [] });
      return;
    }
    leftOut.pictures += content.shapes.filter(({ isPicture }) => isPicture).length;
    const canChange = isSame(content.counts, drawings);
    // A line that cannot be moved with its words is no underline for us.
    const canMoveLines = [...drawings].every(
      ([key, { paths }]) => (content.counts.get(key)?.paths || 0) === paths
    );
    if (!canMoveLines) for (const shape of content.shapes) delete shape.key;
    const found = paragraphsOf(content, pageBox);
    const texts = [];
    for (const paragraph of found.paragraphs) {
      const read = markText(splitAtReserved(paragraph.pieces), { isLink });
      if (!read) continue;
      if (!canChange || [...paragraph.keys].some(key => found.kept.has(key))) {
        leftOut.unreadableTexts += 1;
        continue;
      }
      id += 1;
      texts.push({ id, part: index + 1, paragraph, read });
    }
    onPage({ index, page, pageBox, content, drawings, found, texts });
  });
  const bookmarks = bookmarksOf(doc)
    .map(({ item, text }) => ({ item, read: markText([{ text, look: '' }], { isLink }) }))
    .filter(({ read }) => read)
    .map(bookmark => ({ ...bookmark, id: (id += 1), part: 1 }));
  if (!total || total !== pages.length) {
    throw new TranslationError('TRANSLATION_FILE_DAMAGED', 'The PDF is damaged');
  }
  if (leftOut.scannedPages === total) {
    throw new TranslationError(
      'TRANSLATION_PDF_SCANNED',
      'The PDF holds pictures of pages and no text. Recognise the text first and try again.'
    );
  }
  return { doc, bookmarks, leftOut, total };
}

/**
 * Read the texts of a PDF.
 *
 * @param {Buffer|Uint8Array} bytes
 * @returns {Promise<{ segments: Object[], parts: number, words: number, leftOut: Object }>} A part is
 *   a page.
 */
export async function readPdf(bytes) {
  const segments = [];
  const fonts = new Set();
  const { bookmarks, leftOut, total } = await openTexts(bytes, ({ page, pageBox, texts }) => {
    const rotation = page.getRotation().angle;
    for (const { id, part, paragraph, read } of texts) {
      const box = partOfPage(paragraph, pageBox, rotation);
      segments.push({ id, part, kind: 'text', source: read.source, box });
      for (const { letters } of paragraph.lines) {
        for (const { text } of letters) if (fonts.size < MOST_FONTS) fonts.add(text.font.name);
      }
    }
  });
  for (const { id, part, read } of bookmarks) {
    segments.push({ id, part, kind: 'bookmark', source: read.source });
  }
  const words = segments.reduce(
    (sum, { source }) => sum + (plainText(source).match(/\S+/g)?.length || 0),
    0
  );
  return { segments, parts: total, words, leftOut, fonts: [...fonts] };
}

/** The fonts of the new text, each put into the file once. */
class Fonts {
  constructor(doc) {
    this.doc = doc;
    this.embedded = new Map();
    doc.registerFontkit(fontMaker);
  }

  async embed(keys) {
    for (const key of keys) {
      if (this.embedded.has(key)) continue;
      this.embedded.set(key, await this.doc.embedFont(bytesOf(key), { subset: true }));
    }
  }
}

/** How the text axes of a direction lie on the page. */
const MATRICES = [
  (u, v) => [1, 0, 0, 1, u, v],
  (u, v) => [0, 1, -1, 0, -v, u],
  (u, v) => [-1, 0, 0, -1, -u, -v],
  (u, v) => [0, -1, 1, 0, v, -u]
];
const number = value => String(Number(value.toFixed(4)));

/** One piece of text as instructions. */
function textInstruction({ font, text, size, stretch, turn, u, v, color, alpha }) {
  const [a, b, c, d, e, f] = MATRICES[turn](u, v);
  const matrix = [a * stretch, b * stretch, c, d, e, f].map(number).join(' ');
  const rgb = color.map(value => number(value / 255)).join(' ');
  return [
    ...(alpha ? [`${alpha} gs`] : []),
    `${rgb} rg`,
    `${font.name} ${number(size)} Tf`,
    `${matrix} Tm`,
    `${font.font.encodeText(text)} Tj`
  ].join('\n');
}

/** Everything that is drawn anew on a page: `{ key, text, … }`. */
function piecesOfLayout({ paragraph, layout }) {
  return layout.lines.flatMap(({ parts, v }) =>
    parts.map(({ key, text, u, ratio, style }) => ({
      key,
      text,
      u,
      v: v + style.rise * layout.size,
      size: layout.size * ratio,
      stretch: layout.stretch,
      turn: paragraph.turn,
      color: style.color,
      alpha: style.alpha
    }))
  );
}

/** The lines under the words of a text, each as far as its words go. */
function underlinesOf({ paragraph, layout }) {
  const { size, stretch } = layout;
  return layout.lines.flatMap(({ parts, v }) => {
    const lines = [];
    for (const { style, u, width, ratio } of parts) {
      if (!style.line) continue;
      const end = u + width * size * stretch;
      const before = lines[lines.length - 1];
      if (before?.line === style.line) before.u1 = end;
      else lines.push({ line: style.line, u0: u, u1: end, v, size: size * ratio });
    }
    return lines.map(({ line, u0, u1, v: base, size: own }) => {
      const middle = base + line.rise * own;
      const half = (line.height * own) / 2;
      return {
        box: boxOnPage(paragraph.turn, [u0, middle - half, u1, middle + half]),
        color: line.color
      };
    });
  });
}

/** Letters whose instruction went with a text that is translated: again where they stood. */
function piecesInPlace({ letters, turn }) {
  return letters.flatMap(letter => {
    const style = styleOf(letter);
    return shape(letter.char, style).map(({ key, text, width }) => ({
      key,
      text,
      u: letter.u0,
      v: letter.v,
      size: letter.size,
      stretch: width
        ? Math.min(1.2, Math.max(0.7, (letter.u1 - letter.u0) / width / letter.size))
        : 1,
      turn,
      color: style.color,
      alpha: style.alpha
    }));
  });
}

/** Put the new content of a page into the file, in place of the old one. */
function writePage({ doc, page, content, pieces, lines, fonts }) {
  const { context } = doc;
  const names = new Map();
  const alphas = new Map();
  const fontFor = key => {
    if (!names.has(key)) {
      const font = fonts.embedded.get(key);
      names.set(key, { font, name: page.node.newFontDictionary(font.name, font.ref) });
    }
    return names.get(key);
  };
  const alphaFor = value => {
    if (value >= 0.999) return null;
    if (!alphas.has(value)) {
      const state = context.obj({ Type: 'ExtGState', ca: value });
      alphas.set(value, page.node.newExtGState('GS', context.register(state)));
    }
    return alphas.get(value);
  };
  const drawn = pieces.map(piece =>
    // A state of its own for each see-through piece: there is no way to switch it off.
    piece.alpha < 0.999
      ? `q\nBT\n${textInstruction({ ...piece, font: fontFor(piece.key), alpha: alphaFor(piece.alpha) })}\nET\nQ`
      : `BT\n${textInstruction({ ...piece, font: fontFor(piece.key), alpha: null })}\nET`
  );
  for (const { box, color } of lines) {
    const [left, bottom, right, top] = box;
    const rgb = color.map(value => number(value / 255)).join(' ');
    drawn.push(
      `${rgb} rg\n${[left, bottom, right - left, top - bottom].map(number).join(' ')} re f`
    );
  }
  const parts = [
    Buffer.from('q\n'),
    content,
    Buffer.from(`\n${'Q\n'.repeat(openStates(content) + 1)}`)
  ];
  if (drawn.length) parts.push(Buffer.from(`q\n${drawn.join('\n')}\nQ\n`));
  const old = page.node.Contents();
  page.node.set(name('Contents'), context.register(context.flateStream(Buffer.concat(parts))));
  return old;
}

/** The underlines of a paragraph, by their address. */
const linesOf = ({ lines }) =>
  lines.flatMap(({ letters }) => letters.flatMap(({ line }) => (line ? [line.key] : [])));

/** Signed fields go: the copy is not what somebody signed. */
function removeSignatures(doc) {
  const signed = signaturesOf(doc);
  if (!signed.length) return;
  const isSigned = new Set();
  const add = (field, depth) => {
    if (!(field instanceof PDFDict) || depth > DEEPEST) return;
    isSigned.add(field);
    // The places a field is shown at can be entries of their own.
    const kids = field.lookupMaybe(name('Kids'), PDFArray)?.asArray() || [];
    for (const kid of kids) add(doc.context.lookup(kid), depth + 1);
  };
  for (const { field } of signed) add(field, 0);
  const without = list => {
    for (let at = list.size() - 1; at >= 0; at -= 1) {
      if (isSigned.has(doc.context.lookup(list.get(at)))) list.remove(at);
    }
  };
  for (const { fields } of signed) without(fields);
  for (const page of doc.getPages()) if (page.node.Annots()) without(page.node.Annots());
  doc.catalog.lookupMaybe(name('AcroForm'), PDFDict)?.delete(name('SigFlags'));
  doc.catalog.delete(name('Perms'));
}

/**
 * How often each text of a drawing is shown in the file. It can only go when
 * every page that draws it gets a new one in its place, so the pages that stay
 * as they are count too.
 */
function sharedTexts(pages) {
  const uses = new Map();
  for (const { drawings } of pages) {
    for (const [start, { ref, texts }] of drawings) {
      if (!start) continue;
      for (let at = 0; at < texts; at += 1) {
        const own = `${ref.tag}|${at}`;
        uses.set(own, (uses.get(own) || 0) + 1);
      }
    }
  }
  return uses;
}

/**
 * Write a PDF with translated texts. A text without a translation stays.
 *
 * @param {Buffer|Uint8Array} bytes - The same file `readPdf` read.
 * @param {Map<number, string>} translations - By segment id.
 * @param {{ language?: string, fonts?: Object[] }} [options] - `fonts` are the uploaded ones.
 * @returns {Promise<{ buffer: Buffer, findings: Array<{ code: string, part: number, id: number }> }>}
 */
export async function buildPdf(bytes, translations, { language, fonts: own = [] } = {}) {
  useOwnFonts(own);
  const pages = [];
  const { doc, bookmarks } = await openTexts(bytes, page => pages.push(page));
  const findings = [];
  const uses = sharedTexts(pages);
  const fonts = new Fonts(doc);

  // 1 · What each page sets anew.
  for (const page of pages) {
    page.set = [];
    if (!page.texts.length) continue;
    const roomFor = roomFinder(page.found, page.content.shapes, page.pageBox);
    for (const { id, part, paragraph, read } of page.texts) {
      const isShared = [...paragraph.keys].some(key => key.includes('/'));
      const text = translations.get(id) ?? (isShared ? read.source : undefined);
      if (text === undefined) continue;
      const pieces = piecesFor(read, text).map(({ piece, text: own }) => ({
        text: own,
        letter: piece.letter
      }));
      const layout = layOut(paragraph, pieces, roomFor(paragraph));
      if (!layout) {
        findings.push({ code: 'textNotSet', part, id });
        continue;
      }
      if (layout.isTooLong)
        findings.push({ code: 'textTooLong', part, id, percent: layout.percent });
      else if (layout.scale < NOTICEABLE)
        findings.push({ code: 'textSmaller', part, id, percent: Math.round(layout.scale * 100) });
      page.set.push({ id, part, paragraph, layout });
    }
  }

  // 2 · A text in a form several pages draw goes only when all of them set it anew.
  for (let isChanged = true; isChanged;) {
    isChanged = false;
    const gone = new Map();
    const ownOf = (page, key) => {
      const [start, at] = splitKey(key);
      return start ? `${page.drawings.get(start).ref.tag}|${at}` : null;
    };
    for (const page of pages) {
      const keys = new Set(page.set.flatMap(({ paragraph }) => [...paragraph.keys]));
      for (const key of keys) {
        const own = ownOf(page, key);
        if (own) gone.set(own, (gone.get(own) || 0) + 1);
      }
    }
    for (const page of pages) {
      const stays = page.set.filter(({ paragraph }) =>
        [...paragraph.keys].some(key => {
          const own = ownOf(page, key);
          return own && gone.get(own) !== uses.get(own);
        })
      );
      if (!stays.length) continue;
      isChanged = true;
      page.set = page.set.filter(item => !stays.includes(item));
      for (const { id, part } of stays) {
        if (translations.has(id)) findings.push({ code: 'textNotSet', part, id });
      }
    }
  }

  // 3 · Take the old texts out and set the new ones.
  const forms = new Map();
  const oldContents = [];
  for (const page of pages) {
    if (!page.set.length) continue;
    const { content, drawings, found } = page;
    const gone = new Set(page.set.flatMap(({ paragraph }) => [...paragraph.keys]));
    const goneLines = new Set(page.set.flatMap(({ paragraph }) => linesOf(paragraph)));
    // The dots behind an entry of the contents start where its new text ends.
    const starts = new Map();
    for (const { paragraph, layout } of page.set) {
      const { leaders } = paragraph;
      const keys = leaders.flatMap(leader => [...leader.keys]);
      if (keys.some(key => key.includes('/') || found.kept.has(key))) continue;
      for (const key of keys) gone.add(key);
      const start = layout.lines.at(-1).u1 + 0.15 * layout.size;
      for (const leader of leaders) starts.set(leader, start);
    }
    const isSet = new Set(page.set.map(({ paragraph }) => paragraph));
    const rest = [...found.paragraphs, ...found.others]
      .filter(paragraph => !isSet.has(paragraph))
      .flatMap(paragraph =>
        paragraph.lines.map(({ letters }) => ({
          turn: paragraph.turn,
          letters: letters.filter(
            ({ text, u0 }) => gone.has(text.key) && u0 >= (starts.get(paragraph) ?? -Infinity)
          )
        }))
      );
    const pieces = [...page.set.flatMap(piecesOfLayout), ...rest.flatMap(piecesInPlace)];
    await fonts.embed(new Set(pieces.map(({ key }) => key)));
    const textAt = new Map(content.texts.map(text => [text.key, text]));
    const numbers = new Map();
    for (const key of [...gone, ...goneLines]) {
      const [start, at] = splitKey(key);
      if (!numbers.has(start)) numbers.set(start, { texts: new Set(), paths: new Set() });
      const own = numbers.get(start);
      if (at.startsWith('p')) own.paths.add(Number(at.slice(1)));
      else own.texts.add(Number(at));
    }
    for (const [start, own] of numbers) {
      if (!start) continue;
      const { ref, content: before } = drawings.get(start);
      const known = forms.get(ref) || {
        texts: new Set(),
        paths: new Set(),
        before,
        textAt,
        start
      };
      for (const at of own.texts) known.texts.add(at);
      for (const at of own.paths) known.paths.add(at);
      forms.set(ref, known);
    }
    const own = numbers.get('') || { texts: new Set(), paths: new Set() };
    const left = withoutTexts(
      drawings.get('').content,
      own.texts,
      at => textAt.get(String(at)),
      own.paths
    );
    const lines = page.set.flatMap(underlinesOf);
    oldContents.push(writePage({ doc, page: page.page, content: left, pieces, lines, fonts }));
  }
  for (const [ref, { texts, paths, before, textAt, start }] of forms) {
    const form = doc.context.lookup(ref);
    const after = withoutTexts(before, texts, at => textAt.get(`${start}${at}`), paths);
    const stream = doc.context.flateStream(after);
    for (const [key, value] of form.dict.entries()) {
      if (!['Length', 'Filter', 'DecodeParms'].includes(key.decodeText()))
        stream.dict.set(key, value);
    }
    doc.context.assign(ref, stream);
  }

  for (const { id, item, read } of bookmarks) {
    if (!translations.has(id)) continue;
    const text = piecesFor(read, translations.get(id)).map(piece => piece.text);
    item.set(name('Title'), PDFHexString.fromText(text.join('')));
  }
  finish(doc, oldContents, language);
  removeSignatures(doc);
  return {
    buffer: Buffer.from(await doc.save()),
    findings: findings.sort((a, b) => a.id - b.id)
  };
}

/** Old text must not stay in the file where nobody sees it, and the marks for screen readers end. */
function finish(doc, oldContents, language) {
  const { context, catalog } = doc;
  const used = new Set();
  for (const page of doc.getPages()) {
    const contents = page.node.get(name('Contents'));
    if (contents instanceof PDFRef) used.add(contents);
    const list = page.node.Contents();
    if (list instanceof PDFArray) for (const ref of list.asArray()) used.add(ref);
    page.node.delete(name('StructParents'));
  }
  const drop = item => {
    if (item instanceof PDFRef && !used.has(item)) context.delete(item);
  };
  const refs = new Map(context.enumerateIndirectObjects().map(([ref, object]) => [object, ref]));
  for (const contents of oldContents) {
    if (contents instanceof PDFArray) contents.asArray().forEach(drop);
    drop(refs.get(contents));
  }
  // The tags name texts that are gone; without them a screen reader reads the page as it is drawn.
  catalog.delete(name('StructTreeRoot'));
  catalog.delete(name('MarkInfo'));
  if (language) catalog.set(name('Lang'), PDFString.of(language));
}

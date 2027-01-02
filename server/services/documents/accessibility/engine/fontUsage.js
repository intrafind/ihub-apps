// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which characters of which font a PDF really shows: on its pages, in the
 * drawings they take in, in patterns, in masks, in the pictures of form
 * fields and comments, and in glyphs that are small drawings themselves.
 *
 * @module services/documents/accessibility/engine/fontUsage
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream } from 'pdf-lib';
import { instructionsOf } from '../../../translation/engine/pdfContent.js';
import { arrayIn, bytesOfStream, codeMapOf, dictIn, name, nameIn } from './fonts/pdfObjects.js';
import { join, latin } from './fonts/bytes.js';
import { ENCODINGS } from './fonts/glyphNames.js';

const INVISIBLE = 3;
const DEEPEST = 12;
const ESCAPES = { n: 10, r: 13, t: 9, b: 8, f: 12 };

/** The bytes of `(…)` or `<…>`. */
export function bytesOfString(bytes, start, end) {
  if (bytes[start] === 60) {
    let digits = latin(bytes, start + 1, end - 1).replace(/[^0-9a-fA-F]/g, '');
    if (digits.length % 2) digits += '0';
    return Uint8Array.from({ length: digits.length / 2 }, (_, index) =>
      parseInt(digits.substr(index * 2, 2), 16)
    );
  }
  const out = [];
  for (let at = start + 1; at < end - 1; at += 1) {
    if (bytes[at] === 13) {
      out.push(10);
      if (bytes[at + 1] === 10) at += 1;
      continue;
    }
    if (bytes[at] !== 92) {
      out.push(bytes[at]);
      continue;
    }
    at += 1;
    const char = String.fromCharCode(bytes[at]);
    if (/[0-7]/.test(char)) {
      const digits = /^[0-7]{1,3}/.exec(latin(bytes, at, Math.min(at + 3, end - 1)))[0];
      out.push(parseInt(digits, 8) & 255);
      at += digits.length - 1;
    } else if (bytes[at] === 13) {
      if (bytes[at + 1] === 10) at += 1;
    } else if (bytes[at] !== 10) out.push(ESCAPES[char] ?? bytes[at]);
  }
  return Uint8Array.from(out);
}

/** So many codes of a font are kept in their order, for a look at the words. */
const LONGEST_SAMPLE = 4000;
/** A step to the right between two letters that is as wide as a space, in thousandths. */
const WORD_GAP = -180;

const newUse = () => ({ codes: new Set(), visible: new Set(), runs: [], hidden: [] });
const lengthOf = runs => runs.reduce((sum, { length }) => sum + length, 0);
const addRuns = (runs, more) => {
  let left = LONGEST_SAMPLE - lengthOf(runs);
  for (const run of more) {
    if (left <= 0) return;
    runs.push(run);
    left -= run.length;
  }
};

/** What one drawing shows: tag of the font → codes, and those that can be seen. */
class Shown extends Map {
  of(tag) {
    if (!this.has(tag)) this.set(tag, newUse());
    return this.get(tag);
  }

  take(other) {
    for (const [tag, { codes, visible, runs, hidden }] of other) {
      const own = this.of(tag);
      addRuns(own.runs, runs);
      addRuns(own.hidden, hidden);
      for (const code of codes) own.codes.add(code);
      for (const code of visible) own.visible.add(code);
    }
  }
}

class Walk {
  constructor(doc) {
    this.context = doc.context;
    this.known = new Map();
    this.maps = new Map();
    this.open = new Set();
    this.glyphs = new Set();
  }

  /** The tag of a font in the resources. A font that stands in them itself moves out of them. */
  fontNamed(resources, text) {
    const fonts = dictIn(resources, 'Font');
    if (!fonts || !text) return null;
    return this.tagOf(fonts.get(PDFName.of(text)), ref => fonts.set(PDFName.of(text), ref));
  }

  tagOf(value, replace) {
    let ref = value;
    // A reference to a reference would hide that two names mean the same font.
    if (value instanceof PDFDict) {
      ref = this.context.register(value);
      replace(ref);
    }
    return ref instanceof PDFRef && this.context.lookup(ref) instanceof PDFDict ? ref.tag : null;
  }

  mapOf(tag) {
    if (!this.maps.has(tag)) {
      const font = this.context.lookup(refOf(tag));
      const isComposite = nameIn(font, 'Subtype') === 'Type0';
      let map = null;
      try {
        if (isComposite) map = codeMapOf(font.get(name('Encoding')), this.context);
      } catch {
        map = codeMapOf(undefined, this.context);
      }
      this.maps.set(tag, map);
    }
    return this.maps.get(tag);
  }

  /** A form, a pattern or the drawing of a glyph. */
  stream(ref, resources, state, depth) {
    const stream = ref instanceof PDFRef ? this.context.lookup(ref) : ref;
    if (!(stream instanceof PDFStream) || depth > DEEPEST) return new Shown();
    const own = dictIn(stream.dict, 'Resources') || resources;
    const key = `${ref instanceof PDFRef ? ref.tag : ''} ${state.font} ${state.mode}`;
    if (!(ref instanceof PDFRef)) return this.#read(stream, own, state, depth);
    if (this.known.has(key)) return this.known.get(key);
    if (this.open.has(key)) return new Shown();
    this.open.add(key);
    const shown = this.#read(stream, own, state, depth);
    this.open.delete(key);
    this.known.set(key, shown);
    return shown;
  }

  #read(stream, resources, state, depth) {
    try {
      return this.content(bytesOfStream(stream), resources, state, depth);
    } catch {
      return new Shown();
    }
  }

  content(bytes, resources, start = { font: null, mode: 0 }, depth = 0) {
    const shown = new Shown();
    const saved = [];
    const patterns = new Set();
    let state = { ...start };
    /** The last text that was shown, while the pen stays on its line. */
    let last = null;
    let line = null;
    for (const { name: operator, operands } of instructionsOf(bytes)) {
      const textOf = operand => latin(bytes, operand.start, operand.end);
      if (operator === 'q') saved.push({ ...state });
      else if (operator === 'Q') state = saved.pop() ?? state;
      else if (operator === 'Tf') {
        state.font = this.fontNamed(resources, operands.at(-2)?.name);
      } else if (operator === 'Tr') {
        state.mode = operands.length ? Number(textOf(operands.at(-1))) || 0 : 0;
      } else if (['Tj', 'TJ', "'", '"'].includes(operator)) {
        if (!state.font) continue;
        const own = shown.of(state.font);
        const map = this.mapOf(state.font);
        const runs = state.mode === INVISIBLE ? own.hidden : own.runs;
        let run = [];
        const parts = [run];
        for (const operand of operands) {
          const { type, start: from, end } = operand;
          if (type !== 'string') {
            if (operator === 'TJ' && Number(textOf(operand)) < WORD_GAP) parts.push((run = []));
            continue;
          }
          const text = bytesOfString(bytes, from, end);
          for (const code of map ? map.codesIn(text) : text) {
            own.codes.add(code);
            run.push(code);
            if (state.mode !== INVISIBLE) own.visible.add(code);
          }
        }
        // Many programs show each letter by an instruction of its own.
        const isLetter = parts.length === 1 && run.length <= 2 && last?.runs === runs;
        if (isLetter) last.run.push(...run);
        else addRuns(runs, parts);
        last = { runs, run: isLetter ? last.run : run };
      } else if (operator === 'T*' || operator === 'BT') last = null;
      else if (operator === 'Td' || operator === 'TD' || operator === 'Tm') {
        const height = operands.length ? textOf(operands.at(-1)) : '';
        if (operator === 'Tm' ? height !== line : Number(height)) last = null;
        if (operator === 'Tm') line = height;
      } else if (operator === 'Do') {
        const ref = dictIn(resources, 'XObject')?.get(PDFName.of(operands.at(-1)?.name ?? ''));
        const form = ref instanceof PDFRef ? this.context.lookup(ref) : ref;
        if (form instanceof PDFStream && nameIn(form.dict, 'Subtype') === 'Form') {
          shown.take(this.stream(ref, resources, state, depth + 1));
        }
      } else if (operator === 'gs') {
        const look = dictIn(dictIn(resources, 'ExtGState'), operands.at(-1)?.name ?? '');
        const font = arrayIn(look, 'Font');
        if (font) state.font = this.tagOf(font.get(0), ref => font.set(0, ref)) ?? state.font;
        const mask = dictIn(look, 'SMask')?.get(name('G'));
        if (mask) shown.take(this.stream(mask, resources, { font: null, mode: 0 }, depth + 1));
      } else if (operator === 'scn' || operator === 'SCN') {
        const pattern = operands.at(-1)?.name;
        if (pattern) patterns.add(pattern);
      }
    }
    for (const pattern of patterns) {
      const ref = dictIn(resources, 'Pattern')?.get(PDFName.of(pattern));
      shown.take(this.stream(ref, resources, { font: null, mode: 0 }, depth + 1));
    }
    this.#readGlyphs(shown, resources, depth);
    return shown;
  }

  /** The glyphs of a Type 3 font are drawings, which can show text of other fonts. */
  #readGlyphs(shown, resources, depth) {
    for (const [tag, { codes }] of [...shown]) {
      const font = this.context.lookup(refOf(tag));
      if (nameIn(font, 'Subtype') !== 'Type3') continue;
      const drawings = dictIn(font, 'CharProcs');
      const names = namesOfType3(font);
      for (const code of codes) {
        const key = `${tag} ${code}`;
        if (this.glyphs.has(key) || !names[code]) continue;
        this.glyphs.add(key);
        const ref = drawings?.get(PDFName.of(names[code]));
        const own = dictIn(font, 'Resources') || resources;
        shown.take(this.stream(ref, own, { font: null, mode: 0 }, depth + 1));
      }
    }
  }
}

/** The names the codes of a font have in its own encoding. */
export function differencesOf(encoding) {
  const names = [];
  const list = arrayIn(encoding, 'Differences');
  let code = 0;
  for (let index = 0; index < (list?.size() ?? 0); index += 1) {
    const value = list.lookup(index);
    if (value instanceof PDFNumber) code = value.asNumber();
    else if (value instanceof PDFName) {
      if (code >= 0 && code < 256) names[code] = value.decodeText();
      code += 1;
    }
  }
  return names;
}

export function namesOfType3(font) {
  const encoding = font.lookup(name('Encoding'));
  if (encoding instanceof PDFName) return [...(ENCODINGS[encoding.decodeText()] ?? [])];
  const base = ENCODINGS[nameIn(encoding, 'BaseEncoding')] ?? [];
  return Object.assign([...base], differencesOf(encoding));
}

export function refOf(tag) {
  const [number, generation] = tag.split(' ').map(Number);
  return PDFRef.of(number, generation);
}

function contentOf(page) {
  const contents = page.node.Contents();
  if (contents instanceof PDFStream) return bytesOfStream(contents);
  if (!(contents instanceof PDFArray)) return new Uint8Array(0);
  const parts = [];
  for (let index = 0; index < contents.size(); index += 1) {
    const stream = contents.lookup(index);
    try {
      if (stream instanceof PDFStream) parts.push(bytesOfStream(stream), Uint8Array.of(10));
    } catch {
      // A reader leaves out what it cannot unpack, and shows the rest.
    }
  }
  return join(parts);
}

/** All pictures of an annotation: usual, under the mouse, pressed, and one for each state. */
function picturesOf(annotation) {
  const found = [];
  const looks = dictIn(annotation, 'AP');
  if (!looks) return found;
  for (const [, value] of looks.entries()) {
    const look = annotation.context.lookup(value);
    if (look instanceof PDFStream) found.push(value);
    else if (look instanceof PDFDict) for (const [, state] of look.entries()) found.push(state);
  }
  return found;
}

/** What one page and its annotations show. */
function shownOn(page, walk) {
  const shown = new Shown();
  const resources = page.node.Resources();
  try {
    shown.take(walk.content(contentOf(page), resources));
  } catch {
    // A page that cannot be read shows nothing.
  }
  const annotations = page.node.Annots();
  for (let index = 0; index < (annotations?.size() ?? 0); index += 1) {
    const annotation = annotations.lookup(index);
    if (!(annotation instanceof PDFDict)) continue;
    for (const picture of picturesOf(annotation)) {
      shown.take(walk.stream(picture, resources, { font: null, mode: 0 }, 1));
    }
  }
  return shown;
}

/**
 * The codes of some pages in their order, also those that are not drawn.
 *
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {Iterable<number>} wanted - Pages, from 0.
 * @returns {Map<number, Map<string, number[][]>>} By page and tag of the font.
 */
export function runsOnPages(doc, wanted) {
  const walk = new Walk(doc);
  const pages = doc.getPages();
  return new Map(
    [...wanted].map(number => [
      number,
      new Map(
        [...shownOn(pages[number], walk)].map(([tag, { runs, hidden }]) => [
          tag,
          [...runs, ...hidden]
        ])
      )
    ])
  );
}

/**
 * @param {import('pdf-lib').PDFDocument} doc
 * @returns {Map<string, { codes: Set<number>, visible: Set<number>, pages: Set<number>,
 *   runs: number[][], hidden: Map<number, number[][]> }>} By the tag of the font, such as `12 0 R`.
 *   `visible` leaves out text that is there but not drawn, as text recognition puts it behind a
 *   picture. `runs` has some of the drawn codes in their order. `hidden` has those that are not
 *   drawn, for each page that has more of them than of others. Pages count from 0.
 */
export function readFontUsage(doc) {
  const usage = new Map();
  const walk = new Walk(doc);
  doc.getPages().forEach((page, number) => {
    const shown = shownOn(page, walk);
    const count = kind => [...shown.values()].reduce((sum, each) => sum + lengthOf(each[kind]), 0);
    const isRecognised = count('hidden') > count('runs');
    for (const [tag, { codes, visible, runs, hidden }] of shown) {
      if (!usage.has(tag)) usage.set(tag, { ...newUse(), hidden: new Map(), pages: new Set() });
      const own = usage.get(tag);
      addRuns(own.runs, runs);
      if (isRecognised && hidden.length) own.hidden.set(number, hidden);
      for (const code of codes) own.codes.add(code);
      for (const code of visible) own.visible.add(code);
      own.pages.add(number);
    }
  });
  return usage;
}

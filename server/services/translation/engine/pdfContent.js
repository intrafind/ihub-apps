// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The drawing instructions of a PDF page, to take single texts out and leave
 * every other instruction as it is, byte for byte.
 *
 * Texts are counted like pdfium counts its text objects: one for each
 * instruction that shows at least one character. So the text a person sees is
 * found again by its number.
 *
 * @module services/translation/engine/pdfContent
 */

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITER = new Set([...'()<>[]{}/%'].map(char => char.codePointAt(0)));
const isRegular = byte => byte !== undefined && !SPACE.has(byte) && !DELIMITER.has(byte);

const [OPEN_PAREN, CLOSE_PAREN, LESS, GREATER, OPEN_LIST, CLOSE_LIST, SLASH, PERCENT, BACKSLASH] = [
  ...'()<>[]/%\\'
].map(char => char.codePointAt(0));

/** Instructions after which text starts at a place of its own, wherever the text before ended. */
const PLACING = new Set(['Td', 'TD', 'Tm', 'T*', 'BT', 'ET', "'", '"']);
const SHOWING = new Set(['Tj', 'TJ', "'", '"']);

/** A short piece as text. A page has a hundred thousand of them, and a `Buffer` for each takes longer. */
function wordAt(bytes, start, end) {
  let word = '';
  for (let at = start; at < end; at += 1) word += String.fromCharCode(bytes[at]);
  return word;
}

const isDigit = byte => byte >= 48 && byte <= 57;
const isHex = byte => isDigit(byte) || (byte >= 65 && byte <= 70) || (byte >= 97 && byte <= 102);
/** `-`, `+`, `.` or a digit. */
const startsNumber = byte => isDigit(byte) || byte === 45 || byte === 43 || byte === 46;

function endOfString(bytes, start) {
  let depth = 0;
  for (let at = start; at < bytes.length; at += 1) {
    if (bytes[at] === BACKSLASH) at += 1;
    else if (bytes[at] === OPEN_PAREN) depth += 1;
    else if (bytes[at] === CLOSE_PAREN) {
      depth -= 1;
      if (depth === 0) return at + 1;
    }
  }
  return bytes.length;
}

/** What a page mostly does after a picture. */
const AFTER_PICTURE = /^\s*(Q|q|BT|EMC|BI|\/\S+ (BDC|BMC|gs|Do))(\s|$)/;

/** `EI` without white space before it, or before text of other signs: what follows must fit. */
function endOfOddPicture(bytes, start) {
  for (let at = start; at < bytes.length; at += 1) {
    if (bytes[at] !== 69 || bytes[at + 1] !== 73 || isRegular(bytes[at + 2])) continue;
    if (AFTER_PICTURE.test(wordAt(bytes, at + 2, Math.min(at + 40, bytes.length)))) return at + 2;
  }
  return bytes.length;
}

/** The end of a picture that stands in the instructions: after `EI` between white space. */
function endOfPicture(bytes, start) {
  for (let at = start; at < bytes.length; at += 1) {
    if (
      bytes[at] === 69 &&
      bytes[at + 1] === 73 &&
      SPACE.has(bytes[at - 1]) &&
      !isRegular(bytes[at + 2])
    ) {
      // The two letters can be part of the picture; then no text follows them.
      const next = bytes.subarray(at + 2, at + 12);
      if (next.every(byte => (byte >= 32 && byte < 127) || SPACE.has(byte))) return at + 2;
    }
  }
  return endOfOddPicture(bytes, start);
}

/**
 * The instructions one after the other.
 *
 * @param {Uint8Array} bytes
 * @yields {{ name: string, start: number, end: number, operands: Array<{ type: string,
 *   start: number, end: number }> }} `start` is that of the first operand.
 */
export function* instructionsOf(bytes) {
  let operands = [];
  let at = 0;
  while (at < bytes.length) {
    const byte = bytes[at];
    const start = at;
    if (SPACE.has(byte)) {
      at += 1;
      continue;
    }
    if (byte === PERCENT) {
      while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at += 1;
      continue;
    }
    if (byte === OPEN_PAREN) {
      at = endOfString(bytes, at);
      operands.push({ type: 'string', start, end: at, isEmpty: at - start <= 2 });
      continue;
    }
    if (byte === LESS && bytes[at + 1] !== LESS) {
      let isEmpty = true;
      while (at < bytes.length && bytes[at] !== GREATER) {
        if (isEmpty && isHex(bytes[at])) isEmpty = false;
        at += 1;
      }
      at += 1;
      operands.push({ type: 'string', start, end: at, isEmpty });
      continue;
    }
    if (byte === LESS || byte === GREATER) {
      at += 2;
      operands.push({ type: byte === LESS ? 'dictStart' : 'dictEnd', start, end: at });
      continue;
    }
    if (byte === OPEN_LIST || byte === CLOSE_LIST) {
      at += 1;
      operands.push({ type: byte === OPEN_LIST ? 'listStart' : 'listEnd', start, end: at });
      continue;
    }
    if (byte === SLASH) {
      at += 1;
      while (isRegular(bytes[at])) at += 1;
      operands.push({ type: 'name', start, end: at, name: wordAt(bytes, start + 1, at) });
      continue;
    }
    if (!isRegular(byte)) {
      at += 1;
      continue;
    }
    while (isRegular(bytes[at])) at += 1;
    if (startsNumber(byte)) {
      operands.push({ type: 'value', start, end: at });
      continue;
    }
    const word = wordAt(bytes, start, at);
    if (word === 'true' || word === 'false' || word === 'null') {
      operands.push({ type: 'value', start, end: at });
      continue;
    }
    if (word === 'ID') at = endOfPicture(bytes, at);
    yield { name: word, start: operands[0]?.start ?? start, end: at, operands };
    operands = [];
  }
}

/** What makes a path longer; `re` alone is a whole rectangle. */
const PATH_POINTS = { m: 1, l: 1, c: 3, v: 3, y: 3, re: 5 };
const PAINTING = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'S', 's']);

/** Counts the drawn paths like pdfium does: one with a single point is none. */
function pathCounter() {
  let points = 0;
  let start = null;
  let isClip = false;
  return instruction => {
    const { name } = instruction;
    if (PATH_POINTS[name]) {
      start ??= instruction.start;
      points += PATH_POINTS[name];
      return null;
    }
    if (name === 'W' || name === 'W*') isClip = true;
    const isPainted = PAINTING.has(name);
    if (!isPainted && name !== 'n') return null;
    const path = isPainted && points > 1 ? { start, isClip } : null;
    points = 0;
    start = null;
    isClip = false;
    return path;
  };
}

const showsText = ({ name, operands }) =>
  SHOWING.has(name) && operands.some(({ type, isEmpty }) => type === 'string' && !isEmpty);

/**
 * What a page or a form draws: how many texts, and the names of the drawings
 * it takes in, in their order.
 *
 * @param {Uint8Array} bytes
 * @returns {{ texts: number, paths: number, drawings: string[] }}
 */
export function outlineOf(bytes) {
  let texts = 0;
  let paths = 0;
  const drawings = [];
  const pathOf = pathCounter();
  for (const instruction of instructionsOf(bytes)) {
    if (showsText(instruction)) texts += 1;
    if (pathOf(instruction)) paths += 1;
    if (instruction.name === 'Do') drawings.push(instruction.operands.at(-1)?.name);
  }
  return { texts, paths, drawings };
}

/** The numbers in a `TJ` before its first text, which move that text. */
function leadOf(bytes, { name, operands }) {
  if (name !== 'TJ') return 0;
  let sum = 0;
  for (const { type, start, end, isEmpty } of operands) {
    if (type === 'string' && !isEmpty) break;
    if (type === 'value') sum += Number(Buffer.from(bytes.subarray(start, end)).toString()) || 0;
  }
  return sum;
}

/** How far to move a text that started where a text ended that is gone now. */
function stepTo(from, to) {
  const [a, b] = from.text.matrix;
  const length = Math.hypot(a, b);
  if (!length || !to.text.fontSize) return 0;
  const dx = to.text.matrix[4] - from.text.matrix[4];
  const dy = to.text.matrix[5] - from.text.matrix[5];
  const along = (dx * a + dy * b) / length / length;
  // Where a text stands is after its own leading numbers; those of the second one still count.
  const lead = (from.lead * from.text.fontSize) / to.text.fontSize;
  return -(along / to.text.fontSize) * 1000 - to.lead + lead;
}

/**
 * The same instructions without some of the texts and lines.
 *
 * @param {Uint8Array} bytes
 * @param {Set<number>} gone - The numbers of the texts to take out.
 * @param {(number: number) => { matrix: number[], fontSize: number }} textAt - Where a text stands.
 * @param {Set<number>} [gonePaths] - The numbers of the drawn paths to take out.
 * @returns {Buffer}
 */
export function withoutTexts(bytes, gone, textAt, gonePaths = new Set()) {
  const out = [];
  let copied = 0;
  const replace = (start, end, text) => {
    out.push(bytes.subarray(copied, start), Buffer.from(text, 'latin1'));
    copied = end;
  };
  let number = -1;
  let pathNumber = -1;
  const pathOf = pathCounter();
  // The first text of a row that is gone: what follows it stands where it ends.
  let rowStart = null;
  let last = 0;
  for (const instruction of instructionsOf(bytes)) {
    const { name, start, end, operands } = instruction;
    last = end;
    if (PLACING.has(name)) rowStart = null;
    const path = pathOf(instruction);
    if (path) {
      pathNumber += 1;
      if (gonePaths.has(pathNumber) && !path.isClip) replace(path.start, end, 'n');
      continue;
    }
    if (name === 'BDC' && operands.length > 2) {
      // The words of a text can also stand in its mark; they would be the old ones.
      const holdsWords = operands.some(operand => operand.name === 'ActualText');
      if (holdsWords) replace(start, end, `/${operands[0].name} BMC`);
      continue;
    }
    if (!showsText(instruction)) continue;
    number += 1;
    if (!gone.has(number)) {
      if (rowStart !== null) {
        const step = stepTo(rowStart, { text: textAt(number), lead: leadOf(bytes, instruction) });
        replace(start, start, `[${step.toFixed(3)}] TJ `);
      }
      rowStart = null;
      continue;
    }
    rowStart ??= { text: textAt(number), lead: leadOf(bytes, instruction) };
    // `'` and `"` also go to the next line, and `"` sets the spaces.
    if (name === "'") replace(start, end, ' T*');
    else if (name === '"') {
      const [word, letter] = operands.map(operand =>
        Buffer.from(bytes.subarray(operand.start, operand.end)).toString('latin1')
      );
      replace(start, end, `${word} Tw ${letter} Tc T*`);
    } else {
      replace(start, end, '');
    }
  }
  // What stands behind the last instruction does nothing, but would swallow what comes next.
  out.push(bytes.subarray(copied, last));
  return Buffer.concat(out);
}

/** How many saved states a page leaves open at its end. */
export function openStates(bytes) {
  let depth = 0;
  for (const { name } of instructionsOf(bytes)) {
    if (name === 'q') depth += 1;
    else if (name === 'Q') depth = Math.max(0, depth - 1);
  }
  return depth;
}

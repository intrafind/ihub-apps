// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Marks around the drawing instructions of a page: which structure element a
 * text, a line or a picture belongs to. The instructions themselves are copied
 * byte for byte, so the page looks the same.
 *
 * @module services/documents/accessibility/engine/markContent
 */
import { instructionsOf } from '../../../translation/engine/pdfContent.js';
import { joinBytes } from './pdfObjects.js';

const PATH_POINTS = { m: 1, l: 1, c: 3, v: 3, y: 3, re: 5 };
const PAINTING = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'S', 's']);
const SHOWING = new Set(['Tj', 'TJ', "'", '"']);

const decoder = new TextDecoder('latin1');
const latin = (bytes, { start, end }) => decoder.decode(bytes.subarray(start, end));

const showsText = ({ name, operands }) =>
  SHOWING.has(name) && operands.some(({ type, isEmpty }) => type === 'string' && !isEmpty);

/** How the codes of spaces begin: a space itself, `20`, `0020` or `0003`. */
const BLANK_START = new Set([...' \t\n\v\f\r\u00a0)20'].map(char => char.charCodeAt(0)));

/** Whether a text instruction draws nothing but spaces, as far as the bytes tell. */
const isBlank = (bytes, { operands }) =>
  operands.every(
    operand =>
      operand.type !== 'string' ||
      operand.isEmpty ||
      (BLANK_START.has(bytes[operand.start + 1]) &&
        /^(\(\s*\)|<(20|\s)+>|<(0020|0003|\s)+>)$/.test(latin(bytes, operand)))
  );

/**
 * What a content stream draws, one entry for each object pdfium sees, with its
 * local key (`4`, `p1`, `i0`, `s0`, `2/`) and its place in the bytes.
 *
 * @param {Uint8Array} bytes
 * @param {(name: string) => 'form'|'picture'|'nothing'|null} kindOf - What a named drawing is.
 *   `nothing`: it is not in the file. Null: it does not say.
 * @returns {{ atoms: Object[], marks: Object[], textEdges: Object[], operators: Object[] }}
 */
export function readDrawing(bytes, kindOf) {
  const atoms = [];
  const marks = [];
  const textEdges = [];
  const counts = { texts: 0, paths: 0, pictures: 0, shadings: 0, forms: 0 };
  let path = null;
  let depthOfText = 0;
  let font = null;
  const saved = [];
  for (const instruction of instructionsOf(bytes)) {
    const { name, start, end, operands } = instruction;
    if (PATH_POINTS[name]) {
      path ??= { start, points: 0 };
      path.points += PATH_POINTS[name];
      continue;
    }
    if (PAINTING.has(name) || name === 'n') {
      if (name !== 'n') {
        const isDrawn = path?.points > 1;
        // Without a path, or with one point, nothing is drawn, but it is still an instruction that
        // paints. What starts or ends inside a path must not cut the mark around it.
        const isWhole =
          path && ![marks, textEdges, atoms].some(list => list.at(-1)?.end > path.start);
        atoms.push({
          key: isDrawn ? `p${counts.paths}` : null,
          kind: 'path',
          start: isWhole ? path.start : start,
          end
        });
        if (isDrawn) counts.paths += 1;
      }
      path = null;
      continue;
    }
    if (name === 'Tf') font = operands.at(-2)?.name ?? null;
    else if (name === 'q') saved.push(font);
    else if (name === 'Q') font = saved.length ? saved.pop() : font;
    else if (name === 'BT' || name === 'ET') {
      depthOfText = name === 'BT' ? 1 : 0;
      textEdges.push({ start, end });
    } else if (showsText(instruction)) {
      atoms.push({
        key: String(counts.texts),
        kind: 'text',
        start,
        end,
        isBlank: isBlank(bytes, instruction),
        font,
        strings: operands.filter(({ type, isEmpty }) => type === 'string' && !isEmpty),
        isInText: depthOfText > 0
      });
      counts.texts += 1;
    } else if (SHOWING.has(name)) {
      // It draws nothing, but a checker wants a mark around it all the same.
      atoms.push({ key: null, kind: 'empty', start, end, isBlank: true });
    } else if (name === 'Do') {
      const drawing = operands.at(-1)?.name || '';
      const kind = kindOf(drawing);
      if (kind === 'form') {
        atoms.push({ key: `${counts.forms}/`, kind: 'form', drawing, start, end });
        counts.forms += 1;
      } else if (kind === 'picture') {
        atoms.push({ key: `i${counts.pictures}`, kind: 'picture', start, end });
        counts.pictures += 1;
      } else if (kind === 'nothing') {
        atoms.push({ key: null, kind: 'empty', start, end, isBlank: true });
      }
    } else if (name === 'BI' || name === 'ID') {
      // An inline picture: `BI` alone or with its dictionary, up to `EI`.
      if (name === 'BI') {
        atoms.push({ key: `i${counts.pictures}`, kind: 'picture', start, end });
        counts.pictures += 1;
      } else if (atoms.at(-1)?.kind === 'picture') {
        atoms.at(-1).end = end;
      }
    } else if (name === 'EI' && atoms.at(-1)?.kind === 'picture') {
      atoms.at(-1).end = end;
    } else if (name === 'sh') {
      atoms.push({ key: `s${counts.shadings}`, kind: 'shading', start, end });
      counts.shadings += 1;
    } else if (name === 'BDC' || name === 'BMC' || name === 'EMC') {
      marks.push({ name, start, end, operands });
    }
  }
  return { atoms, marks, textEdges, counts };
}

/** Whether a mark says what is inside: an element of the structure, or that it is not read out. */
const isClear = ({ operands }) =>
  operands[0]?.name === 'Artifact' || operands.some(({ name }) => name === 'MCID');

/**
 * What stands in finished instructions without a mark. It looks at the instructions alone, whatever
 * the writer thought of them.
 *
 * @param {Uint8Array} bytes
 * @param {(name: string) => boolean} hasOwnMarks - Whether a named drawing has marks inside.
 * @returns {Array<{ start: number, end: number, isText: boolean }>}
 */
export function withoutMark(bytes, hasOwnMarks) {
  const open = [];
  const found = [];
  let clear = 0;
  for (const instruction of instructionsOf(bytes)) {
    const { name, start, end, operands } = instruction;
    if (name === 'BDC' || name === 'BMC') {
      open.push(isClear(instruction));
      if (open.at(-1)) clear += 1;
    } else if (name === 'EMC') {
      if (open.pop()) clear -= 1;
    } else if (clear) continue;
    else if (SHOWING.has(name)) {
      found.push({ start, end, isText: showsText(instruction) && !isBlank(bytes, instruction) });
    } else if (PAINTING.has(name) || name === 'sh') found.push({ start, end, isText: false });
    else if (name === 'Do' && !hasOwnMarks(operands.at(-1)?.name || '')) {
      found.push({ start, end, isText: false });
    } else if (name === 'BI') found.push({ start, end, isText: false });
    else if ((name === 'ID' || name === 'EI') && found.length) found.at(-1).end = end;
  }
  return found;
}

/** The same instructions with a mark around each of these places. */
export function closeGaps(bytes, gaps, open) {
  const encoder = new TextEncoder();
  const parts = [];
  let copied = 0;
  for (const { start, end, isText } of gaps) {
    parts.push(bytes.subarray(copied, start), encoder.encode(` ${open(isText)} `));
    parts.push(bytes.subarray(start, end), encoder.encode(' EMC '));
    copied = end;
  }
  parts.push(bytes.subarray(copied));
  return joinBytes(parts);
}

/**
 * Which of the old marks stay: optional content (layers), and texts that stand
 * in for what is drawn. All others belong to the old structure.
 *
 * @returns {{ edits: Object[], kept: Object[], spans: Object[], unclosed: number }} `spans`: places
 *   with words of their own, `{ start, end, words }`.
 */
function oldMarks(bytes, marks, layerOf, wordsOf) {
  const edits = [];
  const kept = [];
  const spans = [];
  const open = [];
  for (const { name, start, end, operands } of marks) {
    if (name === 'EMC') {
      const mark = open.pop();
      if (mark?.isLayer) kept.push({ start, end });
      else edits.push({ start, end, text: '' });
      if (mark?.words) spans.push({ ...mark, end, last: start });
      continue;
    }
    const isLayer =
      operands[0]?.name === 'OC' && name === 'BDC' && Boolean(layerOf(operands.at(-1)?.name));
    if (isLayer) kept.push({ start, end });
    else edits.push({ start, end, text: '' });
    const words = !isLayer && name === 'BDC' ? wordsOf(bytes, operands) : '';
    open.push({ isLayer, words, start, first: end });
  }
  return { edits, kept, spans, unclosed: open.filter(({ isLayer }) => isLayer).length };
}

const utf16 = text =>
  `<FEFF${Array.from({ length: text.length }, (_, at) =>
    text.charCodeAt(at).toString(16).padStart(4, '0')
  ).join('')}>`;

/**
 * Words that stand in for some letters stay when all these letters go to the
 * same element. What they stand for is then marked as one piece.
 */
function piecesOf(atoms, spans, edges, ownerOf) {
  const steps = atoms.map(atom => {
    const owner = ownerOf(atom);
    return { start: atom.start, end: atom.end, owner, last: owner?.rank };
  });
  const edits = [];
  const outer = spans
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .filter((span, at, all) => !all.slice(0, at).some(other => other.end >= span.end));
  for (const { start, end, first, last, words } of outer) {
    const inside = steps.filter(step => step.start >= start && step.end <= end);
    const node = inside[0]?.owner?.node ?? null;
    const isWhole =
      inside.length > 0 &&
      inside.every(({ owner }) => owner && owner.node === node) &&
      !edges.some(edge => edge.start >= start && edge.end <= end);
    if (!isWhole) continue;
    steps.splice(steps.indexOf(inside[0]), inside.length, {
      start,
      end,
      owner: inside[0].owner,
      last: inside.at(-1).owner.rank
    });
    edits.push({ start: first, end: first, text: ` /Span <</ActualText ${utf16(words)}>> BDC ` });
    edits.push({ start: last, end: last, text: ' EMC ' });
  }
  return { steps, edits };
}

/**
 * The same drawing with marks.
 *
 * @param {Uint8Array} bytes
 * @param {Object} drawing - From `readDrawing`.
 * @param {(atom: Object) => { node: Object|null, rank: number }|null} ownerOf - The element an object
 *   belongs to; `null` for an object that gets no mark because its own content has them.
 * @param {Object} options
 * @param {(id: unknown) => string} options.open - The instruction that starts a mark of an owner.
 * @param {(name: string) => boolean} options.layerOf - Whether a property name is a layer.
 * @param {(bytes: Uint8Array, operands: Object[]) => string} [options.wordsOf] - The words an old
 *   mark has for what is drawn in it.
 * @param {Map<string, string>} [options.renamed] - New names for forms, by local key.
 * @returns {Uint8Array}
 */
export function writeMarks(
  bytes,
  drawing,
  ownerOf,
  { open, layerOf, wordsOf = () => '', renamed = new Map() }
) {
  const { edits, kept, spans, unclosed } = oldMarks(bytes, drawing.marks, layerOf, wordsOf);
  const edges = [...drawing.textEdges, ...kept].map(({ start, end }) => ({
    start,
    end,
    edge: true
  }));
  const pieces = piecesOf(drawing.atoms, spans, edges, ownerOf);
  const steps = [...pieces.steps, ...edges].sort((a, b) => a.start - b.start);
  const inserts = [];
  let run = null;
  const close = () => {
    if (run) {
      inserts.push({ at: run.start, order: 1, text: ` ${open(run.owner)} ` });
      inserts.push({ at: run.end, order: 0, text: ' EMC ' });
    }
    run = null;
  };
  for (const step of steps) {
    const { owner } = step;
    if (step.edge || owner === null) {
      close();
      continue;
    }
    const isNext =
      run?.owner.node === owner.node &&
      (!owner.node || owner.rank === run.last || owner.rank === run.last + 1);
    if (!isNext) {
      close();
      run = { owner, start: step.start };
    }
    run.end = step.end;
    run.last = step.last;
  }
  close();
  for (const { start, end, text } of edits) inserts.push({ at: start, until: end, order: 2, text });
  for (const { start, text } of pieces.edits) inserts.push({ at: start, order: 3, text });
  for (const atom of drawing.atoms) {
    const name = atom.kind === 'form' && renamed.get(atom.key);
    if (name) inserts.push({ at: atom.start, until: atom.end, order: 2, text: `/${name} Do` });
  }
  inserts.sort((a, b) => a.at - b.at || a.order - b.order);
  const encoder = new TextEncoder();
  const parts = [];
  let copied = 0;
  for (const { at, until = at, text } of inserts) {
    if (at > copied) parts.push(bytes.subarray(copied, at));
    if (text) parts.push(encoder.encode(text));
    else parts.push(encoder.encode(' '));
    copied = Math.max(copied, until);
  }
  parts.push(bytes.subarray(copied));
  if (unclosed) parts.push(encoder.encode(' EMC'.repeat(unclosed)));
  return joinBytes(parts);
}

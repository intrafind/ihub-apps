// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text files in the redaction app (#4436): read, split into lines for the
 * review, written back with the findings replaced, and checked afterwards.
 *
 * A text file is taken as UTF-8 only: other encodings would be decoded into
 * replacement characters and written back changed. A byte order mark is kept.
 * Offsets are UTF-16 code units of the decoded text (JavaScript string
 * indices), the same the pattern detectors and the entity model report.
 *
 * @module services/guardrails/redaction/textDocument
 */
import { BLACK_OUT_TEXT, labelPrefixOf } from '../../../../shared/redaction/kinds.js';
import { ServiceError } from '../../../utils/ServiceError.js';

const BOM = '\uFEFF';

/**
 * Decode an uploaded text file.
 *
 * @param {Buffer} bytes
 * @returns {{text: string, bom: boolean}}
 * @throws {ServiceError} `REDACTION_UNSUPPORTED_FILE` when the bytes are not UTF-8 text
 */
export function decodeText(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ServiceError('REDACTION_UNSUPPORTED_FILE', 'The file is not UTF-8 text');
  }
  // A NUL byte means a binary file renamed to .txt (or UTF-16): not text we can rewrite.
  if (text.includes('\u0000')) {
    throw new ServiceError('REDACTION_UNSUPPORTED_FILE', 'The file is not UTF-8 text');
  }
  const bom = text.startsWith(BOM);
  return { text: bom ? text.slice(1) : text, bom };
}

/**
 * Encode a text result, with the byte order mark the original had.
 *
 * @param {string} text
 * @param {boolean} bom
 * @returns {Buffer}
 */
export function encodeText(text, bom) {
  return Buffer.from(bom ? `${BOM}${text}` : text, 'utf8');
}

/**
 * The lines of a text: what the review shows, one unit each. `start` and
 * `end` are offsets in the whole text; the line break is not part of a line.
 *
 * @param {string} text
 * @returns {Array<{id: string, start: number, end: number}>}
 */
export function linesOf(text) {
  const lines = [];
  let start = 0;
  let number = 1;
  const pattern = /\r\n|\n|\r/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    lines.push({ id: `l${number}`, start, end: match.index });
    number += 1;
    start = match.index + match[0].length;
  }
  if (start < text.length || lines.length === 0) {
    lines.push({ id: `l${number}`, start, end: text.length });
  }
  return lines;
}

/**
 * The line a unit id names, or null.
 *
 * @param {Array<{id: string}>} lines
 * @param {string} unitId - `l<number>`
 */
export function lineById(lines, unitId) {
  const match = /^l([1-9][0-9]{0,8})$/.exec(String(unitId || ''));
  if (!match) return null;
  return lines[Number(match[1]) - 1] || null;
}

/**
 * Labels for the accepted findings: one per distinct value and kind, numbered
 * in order of first appearance (`[NAME_1]`, `[NAME_2]`, `[EMAIL_1]`).
 *
 * @param {Array<{kind: string, label?: string|null, text: string, start: number}>} findings
 * @returns {Map<string, string>} `<kind>\u0000<label>\u0000<value>` → label
 */
export function labelsOf(findings) {
  const labels = new Map();
  const counters = new Map();
  for (const finding of [...findings].sort((a, b) => a.start - b.start)) {
    const key = labelKey(finding);
    if (labels.has(key)) continue;
    const prefix = labelPrefixOf(finding.kind, finding.label);
    const next = (counters.get(prefix) || 0) + 1;
    counters.set(prefix, next);
    labels.set(key, `[${prefix}_${next}]`);
  }
  return labels;
}

/** The key `labelsOf` gives a finding's label under. */
export function labelKey(finding) {
  return `${finding.kind}\u0000${finding.label || ''}\u0000${finding.text}`;
}

/**
 * Accepted findings without overlaps: of two that overlap, the one that starts
 * first is widened to cover both, so no character of either stays visible.
 *
 * @param {Array<{start: number, end: number}>} findings
 * @returns {Array<Object>} New objects, in text order
 */
export function coverOf(findings) {
  const sorted = [...findings].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const finding of sorted) {
    const last = merged.at(-1);
    if (last && finding.start < last.end) {
      last.end = Math.max(last.end, finding.end);
      continue;
    }
    merged.push({ ...finding });
  }
  return merged;
}

/**
 * Write the redacted text.
 *
 * @param {string} text - The original
 * @param {Array<{kind: string, label?: string|null, text: string, start: number, end: number}>} accepted
 * @param {'blackOut'|'labels'} output
 * @returns {{text: string, mapping: Array<{label: string, kind: string, value: string}>}}
 */
export function applyToText(text, accepted, output) {
  const labels = output === 'labels' ? labelsOf(accepted) : null;
  const pieces = [];
  let at = 0;
  for (const finding of coverOf(accepted)) {
    pieces.push(text.slice(at, finding.start));
    pieces.push(labels ? labels.get(labelKey(finding)) : BLACK_OUT_TEXT);
    at = finding.end;
  }
  pieces.push(text.slice(at));
  const mapping = labels
    ? [...labels.entries()].map(([key, label]) => {
        const [kind, , value] = key.split('\u0000');
        return { label, kind, value };
      })
    : [];
  return { text: pieces.join(''), mapping };
}

/** What the check compares: case and spacing do not hide a value. */
function comparable(text) {
  return text.normalize('NFKC').toLocaleLowerCase('und').replace(/\s+/gu, ' ');
}

/**
 * Check a result before anyone can download it: each redacted value may
 * appear in the result only where the original kept it (an occurrence the
 * person unticked, or one no engine found), never more often.
 *
 * @param {string} original
 * @param {string} result
 * @param {Array<{text: string, start: number, end: number}>} accepted
 * @param {string[]} [inserted] - What the result put in place of values (the labels); not
 *   searched, so a value that happens to be part of a label is not counted there
 * @returns {{ok: boolean, leaked: number}} `leaked`: how many values appear too often (never which)
 */
export function verifyText(original, result, accepted, inserted = []) {
  // The original with every accepted finding cut out: where a value may still appear.
  const kept = [];
  let at = 0;
  for (const finding of coverOf(accepted)) {
    kept.push(original.slice(at, finding.start));
    at = finding.end;
  }
  kept.push(original.slice(at));
  const keptText = comparable(kept.join('\u0000'));
  let stripped = result;
  for (const label of [...new Set(inserted)].sort((a, b) => b.length - a.length)) {
    if (label) stripped = stripped.split(label).join('\u0000');
  }
  const resultText = comparable(stripped);
  const values = [
    ...new Set(accepted.map(finding => comparable(finding.text || '').trim()).filter(Boolean))
  ];
  // One pass over each text for all values at once, so a long file with
  // thousands of values stays quick.
  const inResult = countAll(resultText, values);
  const inKept = countAll(keptText, values);
  let leaked = 0;
  values.forEach((value, index) => {
    if (inResult[index] > inKept[index]) leaked += 1;
  });
  return { ok: leaked === 0, leaked };
}

/**
 * How often each value appears in a text, overlapping places included: an
 * Aho-Corasick automaton, one pass over the text whatever the number of values.
 *
 * @param {string} text
 * @param {string[]} values - Not empty, distinct
 * @returns {number[]} Count per value, in the order of `values`
 */
export function countAll(text, values) {
  const next = [new Map()];
  const fail = [0];
  const ends = [[]];
  values.forEach((value, index) => {
    let node = 0;
    for (const char of value) {
      let child = next[node].get(char);
      if (child === undefined) {
        child = next.length;
        next.push(new Map());
        fail.push(0);
        ends.push([]);
        next[node].set(char, child);
      }
      node = child;
    }
    ends[node].push(index);
  });
  // Breadth first: each node's fall-back is set before its children's.
  const order = [];
  const queue = [...next[0].values()];
  for (let head = 0; head < queue.length; head += 1) {
    const node = queue[head];
    order.push(node);
    for (const [char, child] of next[node]) {
      let back = fail[node];
      while (back && !next[back].has(char)) back = fail[back];
      const target = next[back].get(char);
      fail[child] = target !== undefined && target !== child ? target : 0;
      queue.push(child);
    }
  }
  const hits = new Array(next.length).fill(0);
  let node = 0;
  for (const char of text) {
    while (node && !next[node].has(char)) node = fail[node];
    node = next[node].get(char) ?? 0;
    hits[node] += 1;
  }
  // A hit on a node is a hit on every value its fall-backs end with.
  for (let i = order.length - 1; i >= 0; i -= 1) hits[fail[order[i]]] += hits[order[i]];
  const counts = new Array(values.length).fill(0);
  for (let n = 1; n < next.length; n += 1) for (const index of ends[n]) counts[index] = hits[n];
  return counts;
}

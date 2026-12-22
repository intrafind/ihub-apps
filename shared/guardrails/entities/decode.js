// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * From a token classifier's labels to passages of the text (#4433 slice 3).
 *
 * A word gets the label of its first token (the "first" strategy of the
 * common NER pipelines), so a name split into word pieces is never half found.
 * Words of the same entity type join into one passage while the labels say
 * the entity goes on (`I-`, or a label without a `B-`/`I-` prefix). The
 * model's own types become iHub kinds through the model's settings (`entities.kinds`);
 * a type with no kind there is dropped. Pure, shared with the browser model
 * (#4437).
 *
 * @module shared/guardrails/entities/decode
 */

/**
 * Split a label into its position and entity type.
 *
 * @param {string} label - `O`, `B-PER`, `I-PER`, `S-PER`, `E-PER`, `L-PER`, `U-PER` or `PER`
 * @returns {{position: 'B'|'I'|null, type: string|null}}
 */
export function parseLabel(label) {
  if (!label || label === 'O') return { position: null, type: null };
  const match = /^([BIESLU])[-_](.+)$/u.exec(label);
  if (!match) return { position: 'I', type: label };
  const position = match[1] === 'B' || match[1] === 'S' || match[1] === 'U' ? 'B' : 'I';
  return { position, type: match[2] };
}

/**
 * Softmax of one row of logits: the best label's index and its probability.
 *
 * @param {ArrayLike<number>} logits
 * @param {number} offset - Where this token's row starts
 * @param {number} count - Number of labels
 * @returns {{index: number, score: number}}
 */
export function bestLabel(logits, offset, count) {
  let best = 0;
  let max = -Infinity;
  for (let k = 0; k < count; k++) {
    const value = Number(logits[offset + k]);
    if (value > max) {
      max = value;
      best = k;
    }
  }
  let sum = 0;
  for (let k = 0; k < count; k++) sum += Math.exp(Number(logits[offset + k]) - max);
  return { index: best, score: 1 / sum };
}

/**
 * Join labelled tokens into passages.
 *
 * @param {Array<{start: number, end: number, label: string, score: number, continuation: boolean}>} tokens
 *   In text order; `continuation` when the token goes on the word of the one before
 * @param {Record<string, string>} kindOf - Model type → iHub kind; types not listed are dropped
 * @param {Object} [options]
 * @param {number} [options.minScore=0] - Passages whose mean score is lower are dropped
 * @param {string} [options.text] - The text, so only a space joins two passages of one kind
 * @returns {Array<{start: number, end: number, kind: string, score: number}>}
 */
export function decodeEntities(tokens, kindOf, { minScore = 0, text } = {}) {
  // Words: the first token decides, the rest only widen the range.
  const words = [];
  for (const token of tokens) {
    if (token.start === token.end) continue;
    const last = words[words.length - 1];
    if (token.continuation && last && token.start <= last.end) {
      last.end = Math.max(last.end, token.end);
      continue;
    }
    words.push({ start: token.start, end: token.end, label: token.label, score: token.score });
  }
  const spans = [];
  let open = null;
  const close = () => {
    if (!open) return;
    const score = open.scoreSum / open.words;
    if (score >= minScore) {
      spans.push({ start: open.start, end: open.end, kind: open.kind, score: round(score) });
    }
    open = null;
  };
  for (const word of words) {
    const { position, type } = parseLabel(word.label);
    const kind = type && Object.hasOwn(kindOf, type) ? kindOf[type] : undefined;
    if (!kind) {
      close();
      continue;
    }
    if (open && open.type === type && position === 'I') {
      open.end = word.end;
      open.scoreSum += word.score;
      open.words += 1;
      continue;
    }
    close();
    open = { start: word.start, end: word.end, type, kind, scoreSum: word.score, words: 1 };
  }
  close();
  return joinSameKind(spans, text);
}

/**
 * Two passages of one kind that touch, or have one space between them, are
 * one passage. Without the text, one character of any kind counts as a space.
 * "Anna/Ben" stays two names.
 *
 * @param {Array<{start: number, end: number, kind: string, score: number}>} spans - In text order
 * @param {string} [text]
 * @returns {Array<{start: number, end: number, kind: string, score: number}>}
 */
export function joinSameKind(spans, text) {
  const joined = [];
  const adjacent = (last, span) => {
    const gap = span.start - last.end;
    if (gap <= 0) return true;
    if (gap > 1) return false;
    return typeof text !== 'string' || /\s/.test(text[last.end]);
  };
  for (const span of spans) {
    const last = joined[joined.length - 1];
    if (last && last.kind === span.kind && adjacent(last, span)) {
      last.score = round((last.score + span.score) / 2);
      last.end = Math.max(last.end, span.end);
      continue;
    }
    joined.push({ ...span });
  }
  return joined;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

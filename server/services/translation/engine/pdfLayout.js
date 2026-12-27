// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Setting a translated paragraph where the original one stood.
 *
 * A PDF does not make room: what stands below stays there. A longer text first
 * takes the free room beside and below it, and then gets smaller.
 *
 * @module services/translation/engine/pdfLayout
 */
import { familyFor, ownFontFor, shape, widthOf } from './pdfFonts.js';

/** How much smaller a text may get, step by step. */
const STEPS = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7];
/** From here on a person should know that it got smaller. */
export const NOTICEABLE = 0.9;
const LEADING = 1.2;
const TIGHTEST_LEADING = 1.08;
/** Scripts whose letters change with their neighbours or run to the left; not built. */
const NOT_SET =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Thai}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Khmer}\p{Script=Lao}]/u;

export function styleOf({ text, isRaised, size, line }) {
  const { isBold } = text;
  const { name, isItalic } = text.font;
  return {
    family: familyFor(text.font),
    own: ownFontFor({ name, isBold, isItalic }),
    isBold,
    isItalic,
    color: text.color,
    alpha: text.alpha,
    rise: isRaised ? isRaised * 0.33 : 0,
    line,
    size
  };
}

/** Condensed and wide fonts: how much narrower the original is than the font that stands in. */
export function stretchOf(paragraph) {
  let original = 0;
  let own = 0;
  for (const { letters } of paragraph.lines) {
    for (const letter of letters) {
      const width = widthOf(letter.char, styleOf(letter)) * letter.size;
      const step = letter.u1 - letter.u0;
      if (!width || step <= 0) continue;
      own += width;
      original += step;
    }
  }
  if (!own) return 1;
  const stretch = original / own;
  return Math.abs(stretch - 1) < 0.04 ? 1 : Math.min(1.1, Math.max(0.78, stretch));
}

/** Words of a text with looks; a word can change its look in the middle. */
function wordsOf(pieces, mainSize) {
  const words = [];
  let isMissing = false;
  let isOpen = false;
  for (const { text, letter } of pieces) {
    const style = styleOf(letter);
    // A size of its own, as a raised sign has; everything else goes with the paragraph.
    const ratio = letter.isRaised || letter.isOdd ? letter.size / mainSize : 1;
    for (const part of text.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        isOpen = false;
        continue;
      }
      const shaped = shape(part, style);
      isMissing ||= Boolean(shaped.isMissing) || NOT_SET.test(part);
      const parts = shaped.map(({ key, text: own, width }) => ({
        key,
        text: own,
        width: width * ratio,
        ratio,
        style
      }));
      if (isOpen) words[words.length - 1].parts.push(...parts);
      else words.push({ parts });
      isOpen = true;
    }
  }
  for (const word of words) word.width = word.parts.reduce((sum, { width }) => sum + width, 0);
  return { words, isMissing };
}

/** Fill lines, each as wide as `widthOfLine` says. */
function fill(words, widthOfLine, space) {
  const lines = [];
  let line = null;
  for (const word of words) {
    const room = widthOfLine(Math.max(0, lines.length - 1));
    if (line && line.width + space + word.width <= room + 1e-6) {
      line.words.push(word);
      line.width += space + word.width;
    } else {
      line = { words: [word], width: word.width };
      lines.push(line);
    }
  }
  return lines;
}

/**
 * @param {Object} paragraph - From `paragraphsOf`.
 * @param {Array<{ text: string, letter: Object }>} pieces - The translation.
 * @param {{ left: number, right: number, bottom: number }} room - How far it may go; `bottom` is for
 *   the base line of the last line.
 * @returns {{ lines: Object[], size: number, scale: number, stretch: number, isTooLong: boolean,
 *   percent: number } | null} Null when no font has its characters.
 */
export function layOut(paragraph, pieces, room) {
  const { lines: before, size, align } = paragraph;
  const { words, isMissing } = wordsOf(pieces, size);
  if (isMissing || !words.length) return null;
  const stretch = stretchOf(paragraph);
  const space = widthOf(' ', styleOf(pieces[0].letter));
  // Only text that starts at the left has a first line that is set in or out.
  const hasIndent = before.length > 1 && align !== 'center' && align !== 'right';
  const u0 = Math.min(...before.slice(hasIndent ? 1 : 0).map(line => line.u0));
  const u1 = Math.max(...before.map(line => line.u1));
  const indent = hasIndent ? before[0].u0 - u0 : 0;
  const top = before[0].v;
  const last = before[before.length - 1].v;
  const center = (before[0].u0 + before[0].u1) / 2;
  const widest =
    align === 'center'
      ? 2 * Math.min(center - room.left, room.right - center)
      : align === 'right'
        ? u1 - room.left
        : room.right - u0;
  // A single line would have gone on to the edge.
  const usual = before.length > 1 ? Math.max(u1 - u0, 1) : widest;
  const leading = paragraph.leading || size * LEADING;
  const deepest = Math.min(last, room.bottom);

  // Text that flows around a picture: every line keeps the place of the one before.
  const isAround =
    align !== 'center' &&
    align !== 'right' &&
    before.slice(1).some(line => line.u0 - u0 > 1.5 * size);
  const slotOf = index => {
    const { u0: from } = before[Math.min(index, before.length - 1)];
    return { from, width: u1 - from };
  };
  const slotFor = width => index => {
    if (isAround) return slotOf(index);
    const inset = index === 0 ? indent : 0;
    return { from: u0 + inset, width: width - inset };
  };

  let best = null;
  for (const scale of STEPS) {
    for (const width of [usual, Math.max(usual, widest)]) {
      const unit = size * scale * stretch;
      const lines = fill(words, index => slotFor(width)(index).width / unit, space);
      const longest = Math.max(...words.map(word => word.width)) * unit;
      const needed = lines.length - 1;
      const step = Math.max(
        Math.min(leading * scale, needed ? (top - deepest) / needed : Infinity),
        size * scale * TIGHTEST_LEADING
      );
      const isTooLong =
        top - needed * step < deepest - 0.15 * size ||
        longest >
          (isAround ? Math.min(...before.map((_, index) => slotOf(index).width)) : width) * 1.01;
      best = { lines, width, unit, scale, step, isTooLong };
      best.percent = Math.round(
        (((needed + 1) * step) / Math.max(size, top - deepest + size)) * 100
      );
      if (!isTooLong) break;
    }
    if (!best.isTooLong) break;
  }

  const { lines, width, unit, scale, step } = best;
  const placed = lines.map((line, index) => {
    const slot = slotFor(width)(index);
    const free = slot.width - line.width * unit;
    const isLast = index === lines.length - 1;
    const isSpread = align === 'justify' && !isLast && line.words.length > 1;
    // Never pull a line apart that has only a few words.
    const extra = isSpread && free < width * 0.25 ? free / (line.words.length - 1) : 0;
    let u = slot.from;
    if (align === 'center') u = center - (line.width * unit) / 2;
    if (align === 'right') u = u1 - line.width * unit;
    const parts = [];
    line.words.forEach((word, at) => {
      word.parts.forEach((part, inWord) => {
        const isEnd = inWord === word.parts.length - 1 && at < line.words.length - 1;
        // The space belongs to the text, for search and copying.
        parts.push({ ...part, text: isEnd ? `${part.text} ` : part.text, u });
        u += part.width * unit;
      });
      u += space * unit + extra;
    });
    return { parts, v: top - index * step, u1: u - space * unit - extra };
  });
  return { ...best, lines: placed, size: size * scale, stretch };
}

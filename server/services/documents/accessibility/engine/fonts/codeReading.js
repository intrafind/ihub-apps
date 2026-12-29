// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds out what the codes of a font mean when the file does not say it.
 *
 * Programs do not number letters at random. A code is mostly a letter of a
 * usual encoding, and the number of a glyph is mostly its place in a usual
 * order: glyph 3 is the space and glyph 36 is `A` in many TrueType fonts. Which
 * of these ways is the right one shows in the outlines: under a wrong one
 * nearly no glyph looks like its letter, under the right one most do. Without
 * this proof nothing is said.
 *
 * With it, a glyph that could be two letters by its outline, such as `I` and
 * `l`, is the letter of its code. An outline that clearly shows another letter
 * counts more than the code.
 *
 * @module services/documents/accessibility/engine/fonts/codeReading
 */
import { CFF_STRINGS, MAC_GLYPH_ORDER } from './fontData.js';
import { ENCODINGS, textOfName } from './glyphNames.js';
import { boxedShape } from './likeness.js';

/** A glyph looks like a letter when no other letter fits better by more than this. */
const NEAR = 0.05;
/** Letters of another design are mostly not further behind the best one than this. */
const CLOSE = 0.3;
/** How well an outline has to fit when only the outline says it. */
const GOOD = 0.6;
const AHEAD = 0.15;
/** An outline that fits another letter better by this much is not the letter of its code. */
const FAR = 0.7;
/** The same for an outline of the same design, where much less says it. */
const CLEAR_LEAD = 0.15;
/** What a way needs to be the right one: glyphs that look like their letter, and their share. */
const FEWEST = 4;
const SHARE = 0.6;
/** One nobody knows from other fonts has to show more. */
const FEWEST_ODD = 8;
const SHARE_ODD = 0.7;
/** From here on nobody has to look at the text. */
const FEWEST_SURE = 8;
const SHARE_SURE = 0.7;
/** The way must say something about this part of the glyphs. */
const COVERED = 0.5;

const LAST_ASCII = 126;
/**
 * The numbers a glyph has: its place in the font, and the one in a name such as `g36` or `cid00036`.
 *
 * @param {number} glyph
 * @param {string} [glyphName]
 * @returns {number[]} Always as many, with -1 for one that is not there.
 */
export function numbersOf(glyph, glyphName = '') {
  const [, digits] = /^[A-Za-z]{1,5}[._]?(\d{1,5})$/.exec(glyphName) ?? [];
  return [glyph, digits ? Number(digits) : -1];
}

const lettersOf = names => names.map(each => textOfName(each));
const inOrder = (names, number) => {
  const text = textOfName(names[number]);
  // `fi` and `fl` stand in another place in too many fonts, and look alike.
  return text?.length === 1 ? [{ text, isUsual: text.codePointAt(0) <= LAST_ASCII }] : [];
};

/** The ways from a code to a letter in the three encodings readers try. */
let encodings = null;
const usualEncodings = () => {
  encodings ??= ['WinAnsiEncoding', 'MacRomanEncoding', 'StandardEncoding'].map(each =>
    lettersOf(ENCODINGS[each])
  );
  return encodings;
};

/** The ways from the number of a glyph to a letter. */
const ORDERS = [
  number => inOrder(MAC_GLYPH_ORDER, number),
  // Fonts from Adobe begin with the space, and have two quotation marks in another form.
  number => [
    ...inOrder(CFF_STRINGS, number),
    ...(number > 0 && number <= LAST_ASCII - 31
      ? [{ text: String.fromCodePoint(number + 31), isUsual: true }]
      : [])
  ],
  number =>
    number > 32 && (number <= LAST_ASCII || (number > 160 && number < 256))
      ? [{ text: String.fromCodePoint(number), isUsual: number <= LAST_ASCII }]
      : []
];

const shifted = shift => number => {
  const code = number + shift;
  return code > 32 && code <= LAST_ASCII
    ? [{ text: String.fromCodePoint(code), isUsual: true }]
    : [];
};

export class CodeReading {
  /**
   * @param {Object} work
   * @param {Object} work.program - The font, with `contoursOf`.
   * @param {Array<{ code: number, glyph: number, width: number, numbers: number[] }>} work.shown -
   *   What the file shows. `numbers` are the ones that may stand in a usual order of glyphs.
   * @param {boolean} work.isEncoded - Whether the codes may be letters of a usual encoding.
   * @param {import('./twinShapes.js').Twin|null} work.twin - The same design.
   * @param {() => import('./twinShapes.js').Twin|null} [work.findTwin] - Looks for the design when the
   *   name does not tell it. Takes long, so it is asked last.
   * @param {import('./likeness.js').Judge[]} work.judges - Other designs, the nearest one first.
   */
  constructor({ program, shown, isEncoded, twin, findTwin, judges }) {
    Object.assign(this, { program, isEncoded, twin, findTwin, judges });
    this.shown = new Map(shown.map(each => [each.code, each]));
    this.way = undefined;
    this.used = 0;
  }

  /** @returns {string|null} */
  textOf(code) {
    if (!this.way) {
      this.way = this.#findWay();
      if (!this.way.textOf) this.twin ??= this.findTwin?.() ?? null;
    }
    const own = this.shown.get(code);
    if (!own) return null;
    const seen = this.#seenIn(own);
    const said = this.way.textOf?.(own) ?? null;
    if (!said) return seen;
    if (seen === said) return said;
    if (seen) {
      const lead = this.twin.leadOf(this.program, own.glyph, seen, said);
      if (lead > CLEAR_LEAD) return seen;
    }
    this.used += 1;
    return said;
  }

  /** The letter an outline shows, by a font of the same design. */
  #seenIn({ glyph, width }) {
    if (!this.twin) return null;
    const { twin, program } = this;
    const covered = twin.textOf(program, glyph, width);
    if (covered) return covered;
    // Outlines of another version of the design stand a little aside. Letters of the same width
    // are then few enough to tell them apart by their shape alone.
    const shape = twin.judge && boxedShape(program, glyph);
    if (!shape) return null;
    const [best, next] = twin.judge.ranking(shape).filter(({ text }) => twin.isAsWide(text, width));
    const isRight = best && best.score >= GOOD && best.score - (next?.score ?? 0) >= AHEAD;
    return isRight ? best.text : null;
  }

  /** Whether some text rests on codes that only few outlines speak for. */
  get isUnsure() {
    return Boolean(this.used && !this.way.isSure);
  }

  #findWay() {
    const none = {};
    const glyphs = [];
    for (const each of this.shown.values()) {
      const shape = boxedShape(this.program, each.glyph);
      if (shape) glyphs.push({ ...each, shape });
    }
    if (glyphs.length < FEWEST) return none;
    for (const judge of this.judges) {
      const way = this.#bestWay(
        judge,
        glyphs.map(each => ({ ...each, ranking: judge.ranking(each.shape) }))
      );
      if (way) return way;
    }
    return none;
  }

  #bestWay(judge, glyphs) {
    const known = new Map(glyphs.map(each => [each.code, each]));
    /** How far a letter is behind the best one. Null when nothing is known about it. */
    const gapOf = (each, text) => {
      const score = judge.scoreOf(each.shape, text);
      return score === null ? null : Math.max(0, each.ranking[0].score - score);
    };
    /** Whether the outline is this letter and no other one. */
    const isAlone = ({ ranking }, gap) =>
      gap === 0 && ranking[0].score > GOOD && ranking[0].score - (ranking[1]?.score ?? 0) > NEAR;
    const choose = (each, letters) => {
      let best = null;
      for (const { text, isUsual } of letters) {
        const gap = gapOf(each, text);
        // Behind the usual letters fonts differ, so there each glyph has to speak for itself.
        if (!isUsual && !isAlone(each, gap)) continue;
        if (!best || (gap !== null && best.gap !== null && gap < best.gap - NEAR)) {
          best = { text, gap };
        }
      }
      return best;
    };
    const measure = (lettersOfGlyph, isOdd = false) => {
      let [asked, hits] = [0, 0];
      for (const each of glyphs) {
        const letters = lettersOfGlyph(each);
        if (!letters.length) continue;
        const gap = choose(each, letters)?.gap ?? null;
        if (gap === null && letters.every(({ text }) => gapOf(each, text) === null)) continue;
        asked += 1;
        if (gap !== null && gap <= NEAR) hits += 1;
      }
      const isRight =
        asked >= glyphs.length * COVERED &&
        hits >= (isOdd ? FEWEST_ODD : FEWEST) &&
        hits >= asked * (isOdd ? SHARE_ODD : SHARE);
      return isRight ? { lettersOfGlyph, hits, asked } : null;
    };

    const ways = [];
    if (this.isEncoded) ways.push(measure(this.#byEncoding(glyphs, gapOf)));
    const places = Math.max(...glyphs.map(({ numbers }) => numbers.length));
    for (let place = 0; place < places; place += 1) {
      for (const order of ORDERS) ways.push(measure(({ numbers }) => order(numbers[place] ?? -1)));
    }
    let found = ways.filter(Boolean).sort((a, b) => b.hits - a.hits)[0];
    if (!found) {
      const odd = [];
      for (let place = 0; place < places; place += 1) {
        const shifts = new Map();
        for (const { numbers, ranking } of glyphs) {
          const shift = ranking[0].text.codePointAt(0) - (numbers[place] ?? NaN);
          if (!Number.isNaN(shift)) shifts.set(shift, (shifts.get(shift) ?? 0) + 1);
        }
        const [most] = [...shifts].sort(([, a], [, b]) => b - a);
        if (!most) continue;
        const move = shifted(most[0]);
        odd.push(measure(({ numbers }) => move(numbers[place] ?? -1), true));
      }
      [found] = odd.filter(Boolean).sort((a, b) => b.hits - a.hits);
    }
    if (!found) return null;
    return {
      isSure: found.hits >= FEWEST_SURE && found.hits >= found.asked * SHARE_SURE,
      textOf: ({ code }) => {
        const each = known.get(code);
        const chosen = each && choose(each, found.lettersOfGlyph(each));
        return chosen && !(chosen.gap > FAR) ? chosen.text : null;
      }
    };
  }

  /**
   * The encodings agree about the usual letters. For the others, the one counts that more outlines
   * of the font speak for. Where none does, each glyph has to speak for itself.
   */
  #byEncoding(glyphs, gapOf) {
    const tables = usualEncodings();
    const votes = tables.map(() => 0);
    const others = glyphs.filter(({ code }) => code > LAST_ASCII);
    for (const each of others) {
      const gaps = tables.map(table => {
        const text = table[each.code];
        return (text && gapOf(each, text)) ?? Infinity;
      });
      const best = Math.min(...gaps);
      // An umlaut looks like another umlaut, but not at all like the sign of the other encoding.
      if (best > CLOSE) continue;
      gaps.forEach((gap, index) => {
        votes[index] += gap === best ? 1 : gap > best + CLOSE ? -1 : 0;
      });
    }
    const best = Math.max(...votes);
    const winners = tables.filter((_, index) => votes[index] === best);
    return each => {
      const texts = new Set(tables.map(table => table[each.code]).filter(Boolean));
      if (each.code <= LAST_ASCII) return [...texts].map(text => ({ text, isUsual: true }));
      const said = new Set(winners.map(table => table[each.code]));
      const [text] = said;
      const isUsual = best > 0 && said.size === 1 && Boolean(text) && gapOf(each, text) <= CLOSE;
      return [...new Set([text, ...texts])]
        .filter(Boolean)
        .map(letter => ({ text: letter, isUsual: isUsual && letter === text }));
    };
  }
}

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
 * Some files say what their codes mean and are wrong. The same proof shows it,
 * and has to be much stronger then: most outlines are clearly other letters.
 *
 * @module services/documents/accessibility/engine/fonts/codeReading
 */
import { CFF_STRINGS, MAC_GLYPH_ORDER } from './fontData.js';
import { ENCODINGS, textOfName } from './glyphNames.js';
import { boxedShape } from './likeness.js';
import { readsBadly, readsWell } from './wordTest.js';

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
/** With this many the way holds beyond doubt, and is trusted for the rarer letters too. */
const FEWEST_PROVEN = 20;
const SHARE_PROVEN = 0.9;
/** Display fonts look like no other font. Less has to agree where the result is made of words. */
const FEWEST_WITH_WORDS = 6;
const SHARE_WITH_WORDS = 0.35;
/** Pairs of letters that prove words when outlines only hint at them, and when nobody has to look. */
const PAIRS_WITH_WORDS = 15;
const PAIRS_SURE = 60;
/** Shifts that are worth a look at the words. */
const TRIED_SHIFTS = 3;
/** A claim is false when so few outlines agree, and so many are clearly other letters. */
const FEWEST_CLAIMED = 6;
const AGREE_FALSE = 0.35;
const OTHER_FALSE = 0.35;
/** Here a person has to look. In true fonts, no more than a seventh is clearly another letter. */
const AGREE_DOUBTFUL = 0.5;
const OTHER_DOUBTFUL = 0.25;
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

/** Letters every font has, and whose outlines tell something. */
const WELL_KNOWN = /^[A-Za-z0-9ÄÖÜäöüß]$/;
const inOtherCase = text => {
  const other = text === text.toLowerCase() ? text.toUpperCase() : text.toLowerCase();
  return other.length === 1 ? other : text;
};
/** Capitals, small letters and digits. Some programs number each of them on its own. */
const KINDS = [/^\p{Lu}$/u, /^\p{Ll}$/u, /^\d$/];
const kindOf = text => KINDS.findIndex(kind => kind.test(text));
const withoutAccent = text => text.normalize('NFD')[0];
const LATIN = Array.from({ length: 0x180 - 0xc0 }, (_, index) =>
  String.fromCodePoint(0xc0 + index)
);
const LIGATURES = ['ff', 'fi', 'fl', 'ffi', 'ffl'];

const lettersOf = names => names.map(each => textOfName(each));
const inOrder = (names, number) => {
  const text = textOfName(names[number]);
  return text ? [{ text, isUsual: text.length === 1 && text.codePointAt(0) <= LAST_ASCII }] : [];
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
   * @param {number[][]} [work.runs] - Codes in the order they are shown.
   * @param {boolean} [work.isSilent] - Whether the file says nothing about its codes. Otherwise the
   *   outlines only test what it says.
   */
  constructor({ program, shown, isEncoded, twin, findTwin, judges, runs = [], isSilent = true }) {
    Object.assign(this, { program, isEncoded, twin, findTwin, judges, runs, isSilent });
    this.shown = new Map(shown.map(each => [each.code, each]));
    this.way = undefined;
    this.known = new Map();
    this.used = 0;
  }

  /** @returns {string|null} */
  textOf(code) {
    return this.isSilent ? this.#read(code) : null;
  }

  /** The word tests ask for the same codes again and again. */
  #read(code) {
    if (!this.known.has(code)) this.known.set(code, this.#findText(code));
    return this.known.get(code);
  }

  #findText(code) {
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

  /** What the file shows, in the words of `textOf`. */
  #inWords(textOf) {
    const texts = new Map([...this.shown.keys()].map(code => [code, textOf(code)]));
    return this.runs.map(run => run.map(code => texts.get(code) ?? ' ').join('')).join(' ');
  }

  /** The outlines, each with the letters it looks like in one free font. */
  #glyphsBy(judge) {
    this.outlines ??= [...this.shown.values()].flatMap(each => {
      const shape = boxedShape(this.program, each.glyph);
      return shape ? [{ ...each, shape }] : [];
    });
    this.ranked ??= new Map();
    if (!this.ranked.has(judge)) {
      this.ranked.set(
        judge,
        this.outlines.map(each => ({ ...each, ranking: judge.ranking(each.shape) }))
      );
    }
    return this.ranked.get(judge);
  }

  /**
   * How many of the well known letters look like what somebody says they are, and how many are
   * clearly another letter. Capitals in the place of small letters are a matter of the design.
   */
  #agreement(textOf) {
    let found = { asked: 0, agree: 0, other: 0 };
    for (const judge of this.judges) {
      const own = { asked: 0, agree: 0, other: 0 };
      for (const { code, shape, ranking } of this.#glyphsBy(judge)) {
        const text = textOf(code);
        if (!text || !WELL_KNOWN.test(text)) continue;
        const score = Math.max(
          judge.scoreOf(shape, text) ?? -Infinity,
          judge.scoreOf(shape, inOtherCase(text)) ?? -Infinity
        );
        const gap = ranking[0].score - score;
        own.asked += 1;
        if (gap <= NEAR) own.agree += 1;
        else if (gap > CLOSE) own.other += 1;
      }
      if (own.agree >= found.agree) found = own;
      if (own.agree >= own.asked * SHARE) break;
    }
    return found;
  }

  /**
   * Tests what the file says against the outlines.
   *
   * @param {(code: number) => string|null|undefined} textOf
   * @returns {'false'|'doubtful'|null} Null when nothing speaks against it.
   */
  verdictOn(textOf) {
    if (this.shown.size < FEWEST_CLAIMED) return null;
    const { asked, agree, other } = this.#agreement(textOf);
    if (asked < FEWEST_CLAIMED || agree >= asked * AGREE_DOUBTFUL) return null;
    if (other < asked * OTHER_DOUBTFUL || readsWell(this.#inWords(textOf))) return null;
    const isFalse = agree <= asked * AGREE_FALSE && other >= asked * OTHER_FALSE;
    return isFalse ? 'false' : 'doubtful';
  }

  /**
   * What the codes mean when the file is wrong about them.
   *
   * @param {(code: number) => string|null|undefined} claimed
   * @returns {((code: number) => string|null)|null} Null when the outlines do not say it for sure.
   */
  readAgainst(claimed) {
    this.isEncoded = true;
    for (const each of [...this.shown.values(), ...this.outlines]) {
      // A wrong list of names is often the right one, moved by some places.
      const text = claimed(each.code);
      each.numbers = [...each.numbers, text?.length === 1 ? text.codePointAt(0) : -1];
    }
    this.ranked.clear();
    const read = code => this.#read(code);
    const { asked, agree } = this.#agreement(read);
    const isRight = asked >= FEWEST_SURE && agree >= asked * SHARE_SURE;
    if (!isRight || this.isUnsure || readsBadly(this.#inWords(read))) return null;
    return read;
  }

  #findWay() {
    const none = {};
    for (const judge of this.judges) {
      const glyphs = this.#glyphsBy(judge);
      if (glyphs.length < FEWEST) return none;
      const way = this.#bestWay(judge, glyphs);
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
    const isClear = ({ ranking }) =>
      ranking[0].score >= GOOD && ranking[0].score - (ranking[1]?.score ?? 0) >= AHEAD;
    /**
     * Whether a rarer letter may be believed because the way is proven. The outline has to fit nearly
     * as well as any other, and better than the letters that differ only in the accent.
     */
    const isCarried = (each, text, gap) => {
      if (gap === null || gap > NEAR) return false;
      const base = withoutAccent(text);
      const relatives =
        text.length > 1
          ? LIGATURES
          : base === text
            ? []
            : LATIN.filter(letter => withoutAccent(letter) === base);
      return relatives.every(letter => letter === text || (gapOf(each, letter) ?? 1) > gap);
    };
    const choose = (each, letters, isProven = false) => {
      let best = null;
      for (const { text, isUsual } of letters) {
        const gap = gapOf(each, text);
        // Behind the usual letters fonts differ, so there each glyph has to speak for itself.
        const isBelieved =
          isUsual ||
          (text.length === 1 && isAlone(each, gap)) ||
          (isProven && isCarried(each, text, gap));
        if (!isBelieved) continue;
        if (!best || (gap !== null && best.gap !== null && gap < best.gap - NEAR)) {
          best = { text, gap };
        }
      }
      return best;
    };
    const wayOf = (lettersOfGlyph, { hits, asked, proof }, isTrusted = () => true) => {
      const isProven = proof.hits >= FEWEST_PROVEN && proof.hits >= proof.asked * SHARE_PROVEN;
      return {
        hits,
        asked,
        textOf: ({ code }) => {
          const each = known.get(code);
          const chosen = each && choose(each, lettersOfGlyph(each), isProven);
          if (!chosen || chosen.gap > FAR) return null;
          return chosen.gap <= NEAR || isTrusted(each, chosen) ? chosen.text : null;
        }
      };
    };
    const inWords = way => this.#inWords(code => way.textOf({ code }));
    const measure = (lettersOfGlyph, isOdd = false) => {
      let [asked, hits] = [0, 0];
      const kinds = KINDS.map(() => ({ asked: 0, hits: 0 }));
      // A rarer letter that is not believed yet says nothing against the way.
      const proof = { asked: 0, hits: 0 };
      for (const each of glyphs) {
        const letters = lettersOfGlyph(each);
        if (!letters.length) continue;
        const { text: chosen, gap = null } = choose(each, letters) ?? {};
        if (gap === null && letters.every(({ text }) => gapOf(each, text) === null)) continue;
        const isHit = gap !== null && gap <= NEAR;
        asked += 1;
        hits += isHit ? 1 : 0;
        const groups = [
          kinds[kindOf(chosen ?? '')],
          letters.some(({ isUsual }) => isUsual) && proof
        ];
        for (const group of groups.filter(Boolean)) {
          group.asked += 1;
          group.hits += isHit ? 1 : 0;
        }
      }
      if (asked < glyphs.length * COVERED) return null;
      const tested = { hits, asked, proof };
      const way = wayOf(lettersOfGlyph, tested);
      // The small letters may prove a shift that is a wrong one for the capitals. And where one letter
      // is left out, the ones behind it move by one.
      const isTrusted = (each, { text, gap }) => {
        const kind = kinds[kindOf(text)];
        const isProved = Boolean(kind) && kind.hits >= kind.asked * SHARE_WITH_WORDS;
        return isProved && !(gap > CLOSE && isClear(each));
      };
      const careful = wayOf(lettersOfGlyph, tested, isTrusted);
      const isRight =
        hits >= (isOdd ? FEWEST_ODD : FEWEST) && hits >= asked * (isOdd ? SHARE_ODD : SHARE);
      if (isRight) return isOdd ? careful : way;
      const isLikely = hits >= FEWEST_WITH_WORDS && hits >= asked * SHARE_WITH_WORDS;
      if (!isLikely || !readsWell(inWords(careful), PAIRS_WITH_WORDS)) return null;
      return { ...careful, needsWords: true };
    };
    const best = ways =>
      ways
        .filter(Boolean)
        .sort((a, b) => Boolean(a.needsWords) - Boolean(b.needsWords) || b.hits - a.hits)[0];

    const ways = [];
    if (this.isEncoded) ways.push(measure(this.#byEncoding(glyphs, gapOf)));
    const places = Math.max(...glyphs.map(({ numbers }) => numbers.length));
    for (let place = 0; place < places; place += 1) {
      for (const order of ORDERS) ways.push(measure(({ numbers }) => order(numbers[place] ?? -1)));
    }
    let found = best(ways);
    if (!found) {
      const odd = [];
      for (let place = 0; place < places; place += 1) {
        const shifts = new Map();
        for (const { numbers, ranking } of glyphs) {
          const shift = ranking[0].text.codePointAt(0) - (numbers[place] ?? NaN);
          if (!Number.isNaN(shift)) shifts.set(shift, (shifts.get(shift) ?? 0) + 1);
        }
        const often = [...shifts].sort(([, a], [, b]) => b - a).slice(0, TRIED_SHIFTS);
        for (const [shift] of often) {
          const move = shifted(shift);
          odd.push(measure(({ numbers }) => move(numbers[place] ?? -1), true));
        }
      }
      found = best(odd);
    }
    if (!found) return null;
    const isSure = found.hits >= FEWEST_SURE && found.hits >= found.asked * SHARE_SURE;
    return { ...found, isSure: isSure || readsWell(inWords(found), PAIRS_SURE) };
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

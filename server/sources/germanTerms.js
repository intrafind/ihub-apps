// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * German word forms and compounds for a keyword search, without a dictionary.
 *
 * Three pieces, none with a dependency, so the module runs in a browser too:
 *
 * - {@link stemGerman} maps the forms of a word to one key: umlauts and ß are
 *   folded and the plural and case endings removed ("Häuser", "Haeuser",
 *   "Hauses" → "haus").
 * - {@link GermanVocabulary} holds the words of the indexed texts and expands a
 *   query word to the ones that are the same word in another form, or a compound
 *   with it. A compound is only split where every part is a word of those same
 *   texts, so the texts are their own dictionary.
 * - {@link languageMark} tells German from English text by its function
 *   words, so English texts can be left alone.
 *
 * The rules and word lists are written for this module; they are not taken from
 * a dictionary or from another stemmer.
 *
 * @module sources/germanTerms
 */

const words = text => text.split(/\s+/).filter(Boolean);

/** Function words that exist in only one of the two languages. */
const GERMAN_MARKERS = new Set(
  words(`der die das den dem des und ist ein eine einen einem einer eines nicht mit von für auf im
    zu zum zur sich auch wird werden wurde wurden sind oder als wie bei nach aus dass sie wir ich er
    es kann können hat haben wenn wann wer wo wo welche welcher welches welchen welchem warum
    wieviel wieso vom beim durch über unter noch nur aber mein meine unser unsere gibt`)
);
const ENGLISH_MARKERS = new Set(
  words(`the and is are of to for with that this it from or be by you your can does do how what
    which when where who why we our not have has if on at as an would should could my i there
    their they these those into about`)
);

/**
 * Forms whose ending is part of the word: cut, they would share a key with another
 * word (Reise and Reis, Messer and Messe). Only for the form as written here; the same
 * letters from an umlaut or ß (Räte, Maße, Fälle) follow the rules.
 */
const WHOLE_FORMS = new Map(
  words(`reise:reise reisen:reise reisens:reise eisen:eisen rate:rate raten:rate note:note noten:note
    messer:messer messern:messer messers:messer wetter:wetter wetters:wetter leiter:leiter
    leitern:leiter leiters:leiter kuchen:kuchen kuchens:kuchen falle:falle masse:masse
    massen:masse kohle:kohle kohlen:kohle marke:marke marken:marke ware:ware waren:ware
    buche:buche buchen:buche`).map(pair => pair.split(':'))
);
/** Forms the endings below do not reach. */
const IRREGULAR_FORMS = new Map(
  words(`datum:dat datums:dat amter:amt amtern:amt rader:rad radern:rad bader:bad badern:bad
    taler:tal talern:tal busse:bus bussen:bus busses:bus`).map(pair => pair.split(':'))
);
/** Stems that are another word with an umlaut (zahlen – zählen); they keep the difference. */
const UMLAUT_PAIRS = new Set(words('zahl zahlung ford forderung druck schon bar blut hohl lost'));
const UMLAUT_MARK = '¨';

/** Not a compound's first part, although a word: unter|nehmen, nach|frage, wieder|holen. */
const PARTICLES = new Set(
  words(`unter uber nach durch gegen hinter wider wieder nieder zwischen zusammen auseinander
    entgegen wied wiede nied niede voran voraus vorbei zuruck herauf heraus herein herunter hinauf hinaus hinein hinunter
    einander empor entlang uberein umher dies dieser diese jene eine einer eines einen einem kein
    keine nicht sein seine ihre alle aller sehr mehr wenn dann denn doch noch auch oder aber sich
    wird sind sowie sodass dass`)
);
/** A word ending is no part of a compound, although texts may hold it as a word: "Haft". */
const ENDING_RE =
  /^(?:(?:ig|bar|sam|r)?keit(?:en)?|bar(?:e[mnrs]?)?|heit(?:en)?|schaft(?:en|s)?|haft(?:e[mnrs]?)?|[bcdfghjklmnpqrstvwxz]{0,3}(?:ung(?:en|s)?|i?sche?[mnrs]?|lich(?:e[mnrs]?)?|ation(?:en)?|ition(?:en)?)|log(?:e|en|ie|ien|isch\w*)|chen|lein|ling|ende?n?|erin|innen|i?eren|ierte?n?|ige[mnrs]?|erge)$/;
/** Words the pattern above would refuse. */
const NO_ENDINGS = new Set(words('sprung sprungs schwung dung jung jungen'));
/** Words that hide a linking s: Bundes|amt, not Bunde|samt. */
const NO_PARTS = new Set(words('samt samter samts sende'));
/** Parts of three letters are only these: "Rat" in Stadtrat, never a chance "ung" or "ion". */
const SHORT_PARTS = new Set(
  words('amt tag weg zug hof rat rad bau gas see uhr ort bad tal tur ost sud kfz lkw pkw ohr')
);
/** Adjectives in -tisch (dramatisch), which are no tables. */
const ADJECTIVE_TISCH_RE = /(?:[aeiouydkp]|[aiuy]s|an)tisch(?:e[mnrs]?)?$/;
/** Not compounds, although their letters read as one. */
const NO_COMPOUNDS = new Set(words('mitsamt allesamt verlangsamt verlangsamte verlangsamten'));
/** What stands before a word without making a compound of it: Ver|sicherung, Un|ordnung. */
const PREFIX_RE =
  /^(?:(?:ab|an|auf|aus|be|bei|da|dar|ein|emp|ent|er|fort|ge|her|hin|in|los|mit|miss|um|un|ur|ver|vor|weg|zer|zu)+)$/;
const VOWEL_RE = /[aeiouy]/;
const LETTERS_RE = /^\p{L}+$/u;

const MIN_PART = 4;
/** A shorter word is no compound (two short parts: "Bauamt"). */
const MIN_COMPOUND = 6;
/** Longer "words" are data (hashes, encoded text), not German. */
const MAX_WORD = 60;
/** From this length on, a word is found at the end of a compound with an unknown first part. */
const MIN_OPEN_HEAD = 6;
const MIN_OPEN_STEM = 5;
/** Before "Rat" stands a longer word: Stadt|rat, not mode|rat, lite|rat, quad|rat. */
const MIN_BEFORE_RAT = 5;

/**
 * Lower case, without umlauts and ß, also where they are written ae, oe, ue
 * ("Straße" → "strasse", "Haeuser" → "hauser"; "Steuer" and "neue" stay).
 * @param {string} word
 * @returns {string}
 */
export function foldGerman(word) {
  let folded = word.toLowerCase();
  // Most words have none of it: test once instead of running four replacements.
  if (/[äöüß\u0308]/.test(folded)) {
    folded = folded
      .replaceAll('\u0308', '')
      .replaceAll('ä', 'a')
      .replaceAll('ö', 'o')
      .replaceAll('ü', 'u')
      .replaceAll('ß', 'ss');
  }
  return folded.replace(/(^|[^aeiouyq])([aou])e/g, '$1$2');
}

/** Remove the plural and case endings of a folded word. */
function stripEndings(folded) {
  let stem = folded;
  if (stem.length >= 9 && stem.endsWith('innen')) stem = stem.slice(0, -5);
  else if (stem.length >= 8 && stem.endsWith('erin')) stem = stem.slice(0, -2);

  if (stem.length >= 5 && stem.endsWith('es')) return finishStem(stem.slice(0, -2));
  if (/(?:[bdfghklmnt]|er|...[ao])s$/.test(stem) && stem.length >= 4) stem = stem.slice(0, -1);

  const { length } = stem;
  if (length >= 7 && stem.endsWith('ern')) stem = stem.slice(0, -3);
  else if (/e[lr]n$/.test(stem)) stem = stem.slice(0, -1);
  else if (length >= 5 && stem.endsWith('en')) stem = stem.slice(0, -2);
  else if (length >= 6 && stem.endsWith('er')) stem = stem.slice(0, -2);
  else if (length >= 6 && stem.endsWith('em') && !/(?:st|bl|tr|od)em$/.test(stem)) {
    stem = stem.slice(0, -2);
  } else if (length >= 4 && stem.endsWith('e')) stem = stem.slice(0, -1);
  else if (length >= 4 && stem.endsWith('een')) stem = stem.slice(0, -1);
  else if (length >= 6 && stem.endsWith('um')) stem = stem.slice(0, -2);
  else if (length >= 5 && /(?:[^i]a|o)$/.test(stem)) stem = stem.slice(0, -1);
  return finishStem(stem);
}

function finishStem(stem) {
  if (stem.endsWith('niss')) return stem.slice(0, -1);
  if (stem.endsWith('ali')) return stem.slice(0, -1);
  return stem;
}

function stemFolded(folded) {
  return WHOLE_FORMS.get(folded) ?? IRREGULAR_FORMS.get(folded) ?? stripEndings(folded);
}

/**
 * The key all forms of a German word share. Not a word to show to anyone.
 * @param {string} word
 * @param {string} [folded] - {@link foldGerman} of the word, when the caller has it
 * @returns {string}
 */
export function stemGerman(word, folded = foldGerman(word)) {
  const changed = folded !== word.toLowerCase();
  if (!changed) return stemFolded(folded);
  const stem = IRREGULAR_FORMS.get(folded) ?? stripEndings(folded);
  return UMLAUT_PAIRS.has(stem) ? stem + UMLAUT_MARK : stem;
}

/**
 * Whether a word marks its text as German (1) or English (-1), or says nothing (0).
 * Add the marks of a text's words up: above zero it reads as German, below as English.
 * @param {string} lowerWord
 * @returns {-1|0|1}
 */
export function languageMark(lowerWord) {
  if (GERMAN_MARKERS.has(lowerWord)) return 1;
  return ENGLISH_MARKERS.has(lowerWord) ? -1 : 0;
}

/**
 * The German words of a set of texts, and what a query word finds among them.
 *
 * Every word is added once with the `term` the caller's index files it under;
 * the lookups answer with those terms. Nothing is kept per occurrence, so the
 * cost grows with the number of different words, not with the length of the text.
 */
export class GermanVocabulary {
  constructor() {
    /** Terms in the order added, and their folded words until {@link finish} joins them. */
    this.terms = [];
    this.folded = [];
    /** Position → the word as written, for the words that folding changed. */
    this.written = new Map();
    /** Stem → position in `terms`, or positions when several forms share it. */
    this.stems = new Map();
    /** All folded words, one per line: a compound is found by scanning one string. */
    this.text = null;
    this.lineStarts = null;
  }

  get size() {
    return this.terms.length;
  }

  /**
   * @param {string} word - In lower case. Hyphens are ignored ("Umsatz-Steuer" is "Umsatzsteuer")
   * @param {string} [term] - What the caller's index files the word under
   */
  add(word, term = word) {
    const plain = word.includes('-') ? word.replaceAll('-', '') : word;
    if (plain.length < 3 || plain.length > MAX_WORD || !LETTERS_RE.test(plain)) return;
    const folded = foldGerman(plain);
    const stem = stemGerman(plain, folded);
    const position = this.terms.length;
    this.folded ??= this.text.split('\n');
    this.terms.push(term);
    this.folded.push(folded);
    if (folded !== plain) this.written.set(position, plain);
    const known = this.stems.get(stem);
    if (known === undefined) this.stems.set(stem, position);
    else if (typeof known === 'number') this.stems.set(stem, [known, position]);
    else known.push(position);
  }

  /** Join the words for the compound scan. Done on the first lookup if not called. */
  finish() {
    if (this.folded === null) return this;
    this.lineStarts = new Uint32Array(this.folded.length);
    let start = 0;
    this.folded.forEach((word, i) => {
      this.lineStarts[i] = start;
      start += word.length + 1;
    });
    this.text = this.folded.join('\n');
    this.folded = null;
    return this;
  }

  /** Whether a piece of a compound is a word of the texts. */
  isPart(piece) {
    if (
      piece.length < MIN_PART ? !SHORT_PARTS.has(piece) : isEnding(piece) || NO_PARTS.has(piece)
    ) {
      return false;
    }
    const stem = stemFolded(piece);
    return this.stems.has(stem) || (UMLAUT_PAIRS.has(stem) && this.stems.has(stem + UMLAUT_MARK));
  }

  /**
   * The parts of a folded compound, as few as possible, or null when some piece is
   * not a word of the texts. A word that is itself in the texts is one part.
   * @returns {string[]|null}
   */
  cover(piece, { memo = new Map(), last = true, whole = false } = {}) {
    const key = `${last ? '' : '+'}${piece}`;
    if (!whole) {
      if (memo.has(key)) return memo.get(key);
      if (this.isPart(piece) && (last || !PARTICLES.has(piece))) {
        memo.set(key, [piece]);
        return [piece];
      }
    }
    let best = null;
    if (piece.length >= MIN_COMPOUND && !ADJECTIVE_TISCH_RE.test(piece)) {
      // Of two readings with as many parts, the one with the shorter first part: "Erd|geschichte",
      // not "Erdge|schichte".
      for (let i = 3; i <= piece.length - 3; i++) {
        const head = piece.slice(0, i);
        if (PARTICLES.has(head) || !this.isPart(head)) continue;
        const rest = this.cover(piece.slice(i), { memo, last });
        if (rest && (!best || rest.length + 1 < best.length)) best = [head, ...rest];
      }
    }
    if (!whole) memo.set(key, best);
    return best;
  }

  /**
   * Split a compound into the words of the texts it is made of.
   * @param {string} word
   * @returns {string[]} The parts, folded and with their linking letters
   *   ("Arbeitsvertrag" → `['arbeits', 'vertrag']`); empty for a word that is none
   */
  split(word) {
    const folded = foldGerman(word.replaceAll('-', ''));
    if (folded.length > MAX_WORD) return [];
    return this.cover(folded, { whole: true }) ?? [];
  }

  /** Terms of the words that are `word` in any form. */
  forms(word) {
    return this.termsOf(stemGerman(word.replaceAll('-', '')));
  }

  termsOf(stem) {
    const found = this.stems.get(stem);
    if (found === undefined) return [];
    const positions = typeof found === 'number' ? [found] : found;
    return [...new Set(positions.map(position => this.terms[position]))];
  }

  /**
   * Terms of the compounds that contain `word`.
   * @param {string} word
   * @returns {{heads: string[], modifiers: string[], open: string[]}} `heads`: the word is
   *   the last part, which says what the thing is ("Umsatzsteuer" for "Steuer");
   *   `modifiers`: an earlier part ("Steuerberater"); `open`: the last part, after a first
   *   part that is no word of the texts
   */
  compounds(word) {
    const heads = new Set();
    const modifiers = new Set();
    const open = new Set();
    const result = () => ({ heads: [...heads], modifiers: [...modifiers], open: [...open] });
    const plain = word.toLowerCase().replaceAll('-', '');
    const folded = foldGerman(plain);
    const key = stemGerman(plain, folded);
    const stem = key.endsWith(UMLAUT_MARK) ? key.slice(0, -1) : key;
    if (stem.length < 3 || !LETTERS_RE.test(plain) || PARTICLES.has(folded)) return result();
    if (isEnding(folded) || isEnding(stem)) return result();
    this.finish();

    const canBeOpen =
      folded.length >= MIN_OPEN_HEAD && (stem.length >= MIN_OPEN_STEM || folded.endsWith('er'));
    const memo = new Map();
    const { text, lineStarts } = this;
    let line = 0;
    for (let at = text.indexOf(stem); at !== -1; at = text.indexOf(stem, at + 1)) {
      line = lineAt(lineStarts, at, line);
      const start = lineStarts[line];
      const end = line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
      if (end - start < MIN_COMPOUND) continue;
      const entry = { folded: text.slice(start, end), written: this.written.get(line) };
      let role = this.roleIn(entry, at - start, key, memo);
      if (role === 'open' && !canBeOpen) role = null;
      if (role === 'head') heads.add(this.terms[line]);
      else if (role === 'modifier') modifiers.add(this.terms[line]);
      else if (role === 'open') open.add(this.terms[line]);
    }
    return result();
  }

  /**
   * What the word with the stem `key` is in `entry`, where its letters start at `from`.
   * @returns {'head'|'modifier'|'open'|null} null when the letters are there by chance
   */
  roleIn(entry, from, key, memo) {
    const { folded } = entry;
    if (ADJECTIVE_TISCH_RE.test(folded) || NO_COMPOUNDS.has(folded)) return null;
    if (key === 'rat' && from && from < MIN_BEFORE_RAT) return null;
    const isHead = stemOfPiece(entry, from, folded.length) === key;
    if (isHead && !from) return null;
    // The word itself plus at most an ending or linking letters.
    let isPart = isHead && isLongEnough(folded.slice(from));
    const shortest = from + key.length - (key.endsWith(UMLAUT_MARK) ? 1 : 0);
    for (let end = shortest; !isPart && end <= folded.length - 3 && end <= shortest + 4; end++) {
      isPart =
        isLongEnough(folded.slice(from, end)) &&
        stemOfPiece(entry, from, end) === key &&
        this.cover(folded.slice(end), { memo }) !== null;
    }
    if (!isPart) return null;
    if (!from) return 'modifier';
    const before = folded.slice(0, from);
    const parts = this.cover(before, { memo, last: false });
    if (parts) {
      if (!isHead) return 'modifier';
      return this.hidesHead(entry, from, parts.length, key, memo) ? null : 'head';
    }
    const isOpen =
      isHead &&
      before.length >= 3 &&
      VOWEL_RE.test(before) &&
      !PREFIX_RE.test(before) &&
      !PARTICLES.has(before) &&
      !this.hasLongerHead(folded, from) &&
      !this.cover(folded, { whole: true, memo });
    return isOpen ? 'open' : null;
  }

  /**
   * Whether `entry` is better read with a longer last word in which the letters mean
   * something else: Hof|porträt, not Hof|port|rat. "Better" is fewer parts before it, so
   * Landes|amt stays, next to Lande|samt.
   */
  hidesHead({ folded, written }, from, partCount, key, memo) {
    for (let i = from - 1; i >= 3; i--) {
      const longer = folded.slice(i);
      if (!this.isPart(longer)) continue;
      const parts = this.cover(folded.slice(0, i), { memo, last: false });
      if (!parts || parts.length >= partCount) continue;
      const entry = { folded: longer, written: written && cutWritten(written, i, folded.length) };
      if (this.roleIn(entry, from - i, key, memo) === null) return true;
    }
    return false;
  }

  /** Whether a word ends with a longer word that ends at the same place: Land|kreisen, not reisen. */
  hasLongerHead(folded, from) {
    for (let i = from - 1; i > 0; i--) if (this.isPart(folded.slice(i))) return true;
    return false;
  }
}

/** The stem of a piece of a word; as written where only the umlaut or ß tells words apart. */
function stemOfPiece({ folded, written }, from, end) {
  const piece = folded.slice(from, end);
  const stem = stemFolded(piece);
  if (!written || !(WHOLE_FORMS.has(piece) || UMLAUT_PAIRS.has(stem))) return stem;
  return stemGerman(cutWritten(written, from, end));
}

/** The letters of `written` that fold to the positions `from` to `end`. */
function cutWritten(written, from, end) {
  const start = writtenLength(written, from);
  return written.slice(start, writtenLength(written, end));
}

function writtenLength(written, foldedLength) {
  let length = 0;
  while (length < written.length && foldGerman(written.slice(0, length)).length < foldedLength) {
    length += 1;
  }
  return length;
}

function isEnding(piece) {
  return ENDING_RE.test(piece) && !NO_ENDINGS.has(piece);
}

function isLongEnough(piece) {
  return piece.length >= MIN_PART || SHORT_PARTS.has(piece);
}

/** The line that holds position `at`; positions are asked for in rising order. */
function lineAt(lineStarts, at, from) {
  let low = from;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (lineStarts[middle] <= at) low = middle;
    else high = middle - 1;
  }
  return low;
}

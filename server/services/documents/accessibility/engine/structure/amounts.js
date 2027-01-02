// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables told by their amounts alone: rows with several numbers below each other,
 * whose gaps come back from row to row. This finds the columns also where they
 * stand so close that a row looks like one line of text, or where a head reaches
 * over the gap between two of them.
 *
 * @module services/documents/accessibility/engine/structure/amounts
 */
import { around } from '../boxes.js';
import { DATE } from './layout.js';
import { headOf as namesOf } from './nodes.js';
import { TABLE_NAME, wrappedRows } from './textTable.js';
import { last, linesOf, median, leastOf, mostOf } from './glyphs.js';

/** Rows of amounts that make a table. */
const FEWEST = 3;
/** Lines above the first amounts that can still be its head. */
const HEAD_LINES = 26;

/** A number as in a table, also with a line that recognition has read as a sign; no `31.`, no `0441`. */
const AMOUNT = /^[|([{]?[-–—+±]?(?:\d[\d.,']*|[xX*])(?:%|€)?[)\]}|]{0,2}$/;
const NO_AMOUNT = /^\d{1,2}\.$|^0\d{2,}$|^\d{1,2}\.\d{1,2}\.(?:\d{2,4})?$/;
const isAmount = text => /^[-–—]$/.test(text) || (AMOUNT.test(text) && !NO_AMOUNT.test(text));

/** Letters without a gap, and `1 234 567`, as one. */
function wordsIn(glyphs) {
  const words = [];
  for (const glyph of glyphs) {
    const word = last(words);
    const gap = word ? glyph.u0 - word.u1 : 0;
    if (word && gap < 0.17 * Math.min(word.size, glyph.size)) {
      word.glyphs.push(glyph);
      word.u1 = Math.max(word.u1, glyph.u1);
      word.text += glyph.char;
    } else {
      const { u0, u1, char, size, base } = glyph;
      words.push({ u0, u1, size, base, text: char, glyphs: [glyph] });
    }
  }
  const joined = [];
  for (const [at, word] of words.entries()) {
    const before = last(joined);
    const isGroup =
      before &&
      /^\d{3}(?:,\d+)?$/.test(word.text) &&
      /^[-–+]?\d{1,3}(?: \d{3})*$/.test(before.text) &&
      word.u0 - before.u1 < 0.45 * word.size;
    const isUnit =
      before &&
      /^[€%]$/.test(word.text) &&
      isAmount(before.text.replaceAll(' ', '')) &&
      /\d$/.test(before.text) &&
      word.u0 - before.u1 < 0.45 * word.size;
    const isMinus =
      before &&
      /^[-–]$/.test(before.text) &&
      /^\d/.test(word.text) &&
      isAmount(word.text) &&
      word.u0 - before.u1 < 0.45 * word.size &&
      // `- 6 -` is the number of a page.
      !/^[-–]$/.test(words[at + 1]?.text);
    if (isGroup || isUnit || isMinus) {
      before.text += ` ${word.text}`;
      before.u1 = word.u1;
      before.glyphs = [...before.glyphs, ...word.glyphs];
    } else joined.push(word);
  }
  for (const word of joined) {
    word.isAmount = isAmount(word.text.replaceAll(' ', ''));
    word.hasDigit = word.isAmount && /\d/.test(word.text);
  }
  return joined;
}

/** `09.00 - 09.30` or `1. 6.1979` at the start of a line is one date, not two amounts. */
function joinDate(words) {
  for (let count = Math.min(5, words.length); count > 1; count -= 1) {
    const own = words.slice(0, count);
    const isClose = own.every(({ u0, size }, at) => !at || u0 - own[at - 1].u1 < 0.7 * size);
    if (!isClose || !/\d$|\p{L}\.?$/u.test(last(own).text)) continue;
    if (!DATE.test(own.map(({ text }) => text).join(' '))) continue;
    const date = {
      ...own[0],
      u1: last(own).u1,
      text: own.map(({ text }) => text).join(' '),
      glyphs: own.flatMap(({ glyphs }) => glyphs),
      isAmount: false,
      hasDigit: false
    };
    return [date, ...words.slice(count)];
  }
  return words;
}

/**
 * The words of a row. A long name can go on below the amount beside it, where a reader does not
 * see it: the letters of both are kept apart, and the name ends where the amount starts.
 */
function wordsOf({ glyphs, size }) {
  const isOver = (glyph, at) => at && glyph.u0 < glyphs[at - 1].u1 - 0.3 * size;
  if (glyphs.filter(isOver).length < 2) return wordsIn(glyphs);
  const strands = new Map();
  for (const glyph of glyphs) {
    const key = glyph.text?.key;
    if (!strands.has(key)) strands.set(key, []);
    strands.get(key).push(glyph);
  }
  const words = [...strands.values()].flatMap(wordsIn).sort((a, b) => a.u0 - b.u0);
  words.slice(1).forEach((word, at) => {
    const before = words[at];
    if (word.hasDigit && before.u1 > word.u0 && before.u0 < word.u0 - size)
      before.u1 = word.u0 - 0.5 * size;
  });
  return words;
}

/** What stands on one line of the page, from the top; a scan can be a little askew. */
function rowsOf(glyphs) {
  const rows = [];
  let open = [];
  // Nearly every glyph stands exactly where the one before it in its row does.
  const level = new Map();
  for (const glyph of [...glyphs].sort((a, b) => a.u0 - b.u0)) {
    let best = level.get(glyph.base);
    if (best?.base !== glyph.base) best = null;
    let nearest = Infinity;
    for (const row of best ? [] : open) {
      const away = Math.abs(row.base - glyph.base);
      if (away < 0.35 * Math.min(row.size, glyph.size) + 0.5 && away < nearest) {
        [best, nearest] = [row, away];
      }
    }
    if (best) {
      best.glyphs.push(glyph);
      best.base = glyph.base;
      best.size = glyph.size;
    } else {
      best = { base: glyph.base, size: glyph.size, glyphs: [glyph] };
      rows.push(best);
      open.push(best);
    }
    level.set(best.base, best);
  }
  open = [];
  for (const row of rows) {
    row.base = median(row.glyphs.map(({ base }) => base));
    row.size = median(row.glyphs.map(({ size }) => size));
    row.words = joinDate(wordsOf(row));
    row.amounts = row.words.filter(({ hasDigit }) => hasDigit).length;
  }
  return rows.sort((a, b) => b.base - a.base);
}

const SUM = /^(?:gesamt|insgesamt|summe|total)/i;

const isCaption = ({ words: [first, second] }) => TABLE_NAME.test(`${first.text} ${second?.text}`);

/** `1` to `5` or more, and nothing else: the numbers of the columns. */
function isCount({ words }) {
  return words.length > 4 && words.every(({ text }, at) => text === String(at + 1));
}

/** Years, or `1 2 3 4`, right below the names of the columns: no values, but their last line. */
function areNames(row, above) {
  const { words, base, size } = row;
  if (isCount(row)) return true;
  const numbers = words.filter(({ hasDigit }) => hasDigit).map(({ text }) => text);
  // `EU 2019`, `EU 2020`: each year is a part of a name.
  const isNamed = ({ text, u0 }, at) =>
    /^(?:19|20)\d\d$/.test(text) &&
    at > 0 &&
    /\p{L}/u.test(words[at - 1].text) &&
    u0 - words[at - 1].u1 < 0.45 * size;
  if (words.every((word, at) => !word.hasDigit || isNamed(word, at))) return true;
  if (!(above?.base - base < 1.6 * size)) return false;
  return (
    numbers.every(text => /^(?:19|20)\d\d$/.test(text)) ||
    (numbers.length > 2 &&
      numbers.length === words.length &&
      numbers.slice(1).every((text, at) => Number(text) === Number(numbers[at]) + 1))
  );
}

/** A name with one amount, below those of a column: the others have none in this row. */
function hasOneOf({ full }, { words, size }) {
  const amount = last(words);
  const isWord = ({ text }) => /\p{L}{2}/u.test(text);
  const isApart = ({ u0, hasDigit }, at) =>
    hasDigit && at > 0 && u0 - words[at - 1].u1 > 0.9 * size;
  const apart = words.filter(isApart);
  if (apart.length !== 1 || apart[0] !== amount || !words.some(isWord)) return false;
  return full.some(row =>
    row.words.some(({ hasDigit, u1 }) => hasDigit && Math.abs(u1 - amount.u1) < 0.3 * size)
  );
}

/** Rows with several amounts, one below the other; a few without can stand between them. */
function stretchesOf(rows) {
  const stretches = [];
  let own = null;
  const close = () => {
    if (own && own.full.length >= FEWEST) {
      stretches.push({ ...own, rows: own.rows.slice(0, own.rows.indexOf(own.last) + 1) });
    }
    own = null;
  };
  rows.forEach((row, at) => {
    if (own) {
      const before = last(own.rows);
      const isFar = before.base - row.base > 5 * row.size;
      if (isFar || isCaption(row) || own.rows.length - own.rows.indexOf(own.last) > 4) close();
    }
    if (own) {
      own.rows.push(row);
      if (hasOneOf(own, row)) own.last = row;
    }
    if (row.amounts > 1 && (own || !areNames(row, rows[at - 1]))) {
      own ??= { first: at, rows: [row], full: [] };
      own.full.push(row);
      own.last = row;
    }
  });
  close();
  return stretches;
}

/** The places between two columns: a gap in every row, or nearly every one of many. */
function placesOf(full) {
  const size = median(full.map(row => row.size));
  const allowed = Math.floor(0.08 * full.length);
  const ends = full.flatMap(({ words }) => words.slice(1).map(({ u0 }) => u0 - 0.05 * size));
  // Where a row has nothing but the gap between two words, the place is better beside it.
  const isTight = (word, before) => word.u0 - before.u1 < 0.45 * size;
  const found = [];
  for (const at of [...new Set(ends)].sort((a, b) => a - b)) {
    let [parted, amounts, crossing, tight] = [0, 0, 0, 0];
    let room = Infinity;
    let isName = true;
    for (const { words } of full) {
      const next = words.findIndex(({ u0 }) => u0 > at);
      const word = words[next];
      const before = words[next < 0 ? words.length - 1 : next - 1];
      if (before && before.u1 > at + 0.12 * size) crossing += 1;
      else if (word && before) {
        parted += 1;
        if (word.isAmount) amounts += 1;
        if (isTight(word, before)) tight += 1;
        room = Math.min(room, word.u0 - before.u1);
        // The number of a name, as in `A 12`, follows each time with the gap between two words.
        isName &&= /\p{L}/u.test(before.text) && word.u0 - before.u1 < 0.4 * size;
      }
    }
    // Between words a gap has to be wide, or it is one of a text.
    const isGap = amounts >= Math.max(FEWEST, 0.5 * parted) || room > 0.9 * size;
    if (parted >= FEWEST && isGap && !isName && crossing <= allowed)
      found.push({ at, parted, tight });
  }
  // Of places without a column of its own between them only the one that most rows share.
  const kept = [];
  for (const place of found) {
    const before = last(kept);
    const between =
      before &&
      full.filter(({ words }) =>
        words.some(({ u0, u1 }) => (u0 + u1) / 2 > before.at && (u0 + u1) / 2 < place.at)
      ).length;
    if (!before || between > Math.max(1, allowed)) kept.push(place);
    else if (place.parted - place.tight > before.parted - before.tight)
      kept[kept.length - 1] = place;
  }
  return kept.map(({ at }) => at);
}

/** The stretches of a page; those with the same columns, and only words between them, are one. */
function joinedStretches(rows) {
  const joined = [];
  for (const stretch of stretchesOf(rows)) {
    const next = { ...stretch, places: placesOf(stretch.full) };
    const before = last(joined);
    const between = before && rows.slice(before.first + before.rows.length, next.first);
    const places = before ? placesOf([...before.full, ...next.full]) : [];
    const isOne =
      between?.length < 13 &&
      places.length > 1 &&
      places.length === next.places.length &&
      places.length === before.places.length &&
      between.every(
        (row, no) =>
          !isCaption(row) &&
          phrasesOf(row, next.places).length === 1 &&
          (between[no - 1] ?? last(before.rows)).base - row.base < 3 * row.size
      );
    if (!isOne) {
      joined.push(next);
      continue;
    }
    before.rows = [...before.rows, ...between, ...next.rows];
    before.full = [...before.full, ...next.full];
    before.places = places;
  }
  return joined;
}

/** Names and numbers that only grow: the pages of a table of contents, also as `11 - 13`. */
function isContents(full, places) {
  const inColumn = at => word =>
    (word.u0 + word.u1) / 2 > (places[at - 1] ?? -Infinity) &&
    (word.u0 + word.u1) / 2 < (places[at] ?? Infinity);
  const words = full.flatMap(row => row.words);
  const lengths = [...places, 0].map((_, at) =>
    words
      .filter(inColumn(at))
      .reduce((sum, { text }) => sum + text.replace(/\P{L}/gu, '').length, 0)
  );
  const name = lengths.indexOf(mostOf(lengths));
  const numbers = lengths
    .slice(name + 1)
    .map((_, at) => full.flatMap(row => row.words.filter(inColumn(name + 1 + at)).slice(-1)));
  const columns = numbers.map(own =>
    own.filter(({ hasDigit }) => hasDigit).map(({ text }) => text)
  );
  const filled = columns.filter(own => own.length > 0);
  return (
    filled.length > 0 &&
    filled.every(
      own =>
        own.every(text => /^\d{1,3}$/.test(text)) &&
        own.slice(1).filter((text, at) => Number(text) < Number(own[at])).length <=
          0.05 * own.length
    ) &&
    filled.some(own => Number(last(own)) > Number(own[0]))
  );
}

/**
 * The places between the columns, moved before what starts further left in one row than in all
 * others: a longer sum, or `D 13-15` below `D 1`.
 */
function widened(places, { words, size }, rows) {
  const moved = [...places];
  words.forEach(({ u0, hasDigit }, no) => {
    const start = u0 - 0.05 * size;
    const isStart = !no ? hasDigit : u0 - words[no - 1].u1 > 0.9 * size;
    const at = isStart ? places.findIndex(place => start < place) : -1;
    if (at < 0 || !(start > (places[at - 1] ?? -Infinity))) return;
    // It goes on over the place, and does not end before it.
    let end = no;
    while (words[end + 1]?.u0 - words[end].u1 < 0.45 * size) end += 1;
    const isOver = words[end].u1 > places[at] + 0.1 * size;
    // Nothing goes on into the room from before it.
    const isFree = rows.every(row =>
      row.words.every((word, own) => {
        const before = row.words[own - 1];
        return (
          word.u1 <= start ||
          word.u0 >= places[at] ||
          (word.u0 >= start && !(before?.u1 <= start && word.u0 - before.u1 < 0.9 * size))
        );
      })
    );
    if (isOver && isFree) moved[at] = start;
  });
  return moved;
}

/**
 * Rows right below with an amount in one of the columns: sums. The place before a sum that is
 * longer than all amounts above it is moved.
 */
function sumsBelow(rows, stretch, places) {
  const more = [];
  const { rows: own, full } = stretch;
  let before = last(own);
  const start = stretch.first + own.length;
  const ends = full.flatMap(({ words }) =>
    words.filter(({ hasDigit }) => hasDigit).map(({ u1 }) => u1)
  );
  for (const row of rows.slice(start, start + 4)) {
    const moved = widened(places, row, own);
    const amounts = row.words.filter(({ hasDigit }) => hasDigit);
    // The sum of all can stand apart from the last row.
    const isSum = SUM.test(row.words[0].text) && amounts.length > 1;
    const isFit =
      before.base - row.base < (isSum ? 6 : 2.4) * row.size &&
      amounts.length > 0 &&
      row.words.length < 9 &&
      amounts.every(({ u1 }) => ends.some(end => Math.abs(end - u1) < 0.5 * row.size)) &&
      !row.words.some(({ u0, u1 }) => moved.some(at => u0 < at && u1 > at + 0.1 * row.size));
    if (!isFit) break;
    places.splice(0, places.length, ...moved);
    more.push(row);
    before = row;
  }
  return more;
}

/** Years with more names below them, each year over several columns: they are names, no amounts. */
function dropYears(stretch, places) {
  const { rows, full } = stretch;
  const [top, next] = full;
  const years = top.words.filter(({ hasDigit }) => hasDigit);
  const isOfYears = years.every(({ text }) => /^(?:19|20)\d\d$/.test(text));
  const from = rows.indexOf(next);
  const between = rows.slice(rows.indexOf(top) + 1, from);
  const isNamed = between.some(({ words }) => words.length > 1);
  if (full.length < 4 || !isOfYears || !isNamed || 2 * years.length > places.length) return;
  stretch.first += from;
  stretch.rows = rows.slice(from);
  stretch.full = full.slice(1);
}

/** Whether a text of many letters goes on a little over the end of its column. */
const isLongName = ({ u0, u1 }, at, size) =>
  u1 > at - 0.1 * size && u1 < at + 1.5 * size && u0 < at - 6 * size;

/**
 * Words without a wide gap between them. In the rows below the head (`isBody`) also those with a
 * narrow one between a long name and its amount.
 */
function phrasesOf({ words }, places, isBody = false) {
  const phrases = [];
  for (const word of words) {
    const phrase = last(phrases);
    const gap = phrase ? word.u0 - phrase.u1 : 0;
    const isCut = phrase && places.some(at => phrase.u1 <= at + 0.1 * word.size && word.u0 > at);
    // A long name in a row nearly touches the amount beside it.
    const isBeside =
      isBody &&
      phrase &&
      word.hasDigit &&
      !phrase.isAmount &&
      places.some(at => word.u0 >= at - 0.1 * word.size && isLongName(phrase, at, word.size));
    const isNext =
      phrase &&
      !isBeside &&
      gap < (isCut ? 0.42 : 1.1) * word.size &&
      !(isCut && (word.isAmount || phrase.isAmount));
    if (isNext) {
      phrase.words.push(word);
      phrase.u1 = Math.max(phrase.u1, word.u1);
      phrase.isAmount = false;
    } else phrases.push({ words: [word], u0: word.u0, u1: word.u1, isAmount: word.isAmount });
  }
  return phrases;
}

/** The first and the last column a phrase stands in. */
function columnsUnder({ u0, u1 }, places, size) {
  const room = 0.25 * size;
  const first = places.filter(at => at <= u0 + room).length;
  const final = places.filter(at => at < u1 - room).length;
  return [first, Math.max(first, final)];
}

/** Whether a line has nothing but words that stand right above or below those of a row. */
function goesOn(line, row, places) {
  const [own, ...more] = phrasesOf(line, places);
  return (
    !more.length &&
    !own.isAmount &&
    phrasesOf(row, places).some(
      // Behind its number or sign, too.
      phrase =>
        !phrase.isAmount &&
        phrase.words.slice(0, 2).some(({ u0 }) => Math.abs(u0 - own.u0) < 0.3 * line.size)
    )
  );
}

/** The last lines of a text in the last row, when texts of the rows above go on like that, too. */
function restOfLast(rows, stretch, places) {
  const { rows: own, full } = stretch;
  const more = [];
  const isRest = (line, before) =>
    before.base - line.base < 1.45 * line.size &&
    Math.abs(line.size - before.size) < 0.05 * line.size &&
    goesOn(line, before, places);
  // The values of the last row stand in the middle of its name: as far below the first line of it.
  const [above, values] = own.slice(-2);
  const next = rows[stretch.first + own.length];
  const isHalf = (upper, lower) => upper.base - lower.base < 0.75 * lower.size;
  const isMiddle =
    next &&
    own.length > 2 &&
    !full.includes(above) &&
    isHalf(above, values) &&
    isHalf(values, next) &&
    goesOn(next, above, places);
  if (isMiddle) return [next];
  const wrapped = own.filter((row, at) => at && !full.includes(row) && isRest(row, own[at - 1]));
  if (wrapped.length < 2) return more;
  const steps = own.slice(1).map((row, at) => own[at].base - row.base);
  const tight = leastOf(steps.filter(step => step > 0.8 * own[0].size));
  let before = last(own);
  for (const row of rows.slice(stretch.first + own.length).slice(0, 6)) {
    if (!isRest(row, before) || before.base - row.base > 1.12 * tight) break;
    more.push(row);
    before = row;
  }
  return more;
}

/** The rows above the first amounts that name the columns, from the top. */
function headOf(rows, stretch, places, left, furthest = 2.6) {
  const [first] = stretch.rows;
  const head = [];
  let before = first;
  for (let at = stretch.first - 1; at >= 0 && head.length < HEAD_LINES; at -= 1) {
    const row = rows[at];
    const reach = isCount(row) ? 5 : before === first ? furthest : 2.6;
    if (row.base - before.base > reach * Math.max(row.size, before.size)) break;
    const phrases = phrasesOf(row, places);
    const isText = row.words.every(
      ({ u0 }, no) => !no || u0 - row.words[no - 1].u1 < 0.6 * row.size
    );
    // Beside the lines of a higher name the only one of its line is a name as well.
    const isBeside = rows.some(
      other =>
        other !== row &&
        Math.abs(other.base - row.base) < 0.9 * row.size &&
        other.words[0].u0 > last(row.words).u1 + row.size
    );
    const isTitle =
      !isBeside &&
      (phrases.length === 1 || (isText && row.words.length > 3)) &&
      phrases[0].u0 < left + 2 * row.size &&
      columnsUnder({ u0: phrases[0].u0, u1: last(phrases).u1 }, places, row.size)[1] > 0;
    const isOutside = phrases.some(({ u0 }) => u0 < left - 3 * row.size);
    if (isTitle || isOutside) break;
    head.unshift(row);
    before = row;
  }
  // The values stand beside the middle of a name of several lines: as many above as below them.
  const isLike = (above, below) => {
    if (!above || !below || isCaption(above)) return false;
    const [step, next] = [above.base - first.base, first.base - below.base];
    return (
      step < 3.6 * first.size &&
      Math.abs(step - next) < 0.35 * first.size &&
      [above, below].every(row => phrasesOf(row, places).length === 1) &&
      Math.abs(above.words[0].u0 - below.words[0].u0) < 0.5 * first.size
    );
  };
  for (let at = 1; head.length && isLike(last(head), rows[stretch.first + at]); at += 1)
    stretch.rows.unshift(head.pop());
  // Or they stand beside its last line: it is as close to them as the names of columns are not.
  const isStart = () => {
    const [higher, line] = head.slice(-2);
    const [next] = stretch.rows;
    const step = line.base - next.base;
    return (
      higher.base - line.base > 1.3 * step && step < 1.5 * line.size && goesOn(line, next, places)
    );
  };
  while (head.length > 1 && isStart()) stretch.rows.unshift(head.pop());
  // The name of the first rows stands apart from the names of the columns.
  const isFirstOnly = row => phrasesOf(row, places).every(({ u1 }) => u1 < places[0]);
  const isApart = () => head.at(-2).base - last(head).base > 1.7 * last(head).size;
  while (head.length > 1 && isFirstOnly(last(head)) && isApart()) stretch.rows.unshift(head.pop());
  // What stands over the first column alone is no head of the others.
  while (head.length && isFirstOnly(head[0])) head.shift();
  return head;
}

/** Cells of the lines of a table below its head, a row for each. */
function cellsIn(lines, places, start) {
  const cells = [];
  // A number among the words of a name is no value.
  const hasValues = row => {
    const phrases = row.amounts ? phrasesOf(row, places, true) : [];
    return phrases.length > 1 || phrases.some(phrase => phrase.isAmount && phrase.u0 > places[0]);
  };
  const rows = wrappedRows(lines, hasValues);
  rows.forEach((row, at) => {
    const open = Array.from({ length: places.length + 1 }, () => null);
    const phrases = row.flatMap(line =>
      phrasesOf(line, places, true).map(phrase => ({ phrase, size: line.size }))
    );
    for (const { phrase, size } of phrases) {
      const [from, over] = columnsUnder(phrase, places, size);
      const isName =
        over === from + 1 && !phrase.isAmount && isLongName(phrase, places[from], size);
      const to = isName ? from : over;
      let cell = open.slice(from, to + 1).find(Boolean);
      if (!cell) {
        cell = { row: start + at, column: from, rowSpan: 1, colSpan: to - from + 1, glyphs: [] };
        cells.push(cell);
        for (let column = from; column <= to; column += 1) open[column] = cell;
      }
      for (const { glyphs } of phrase.words) for (const glyph of glyphs) cell.glyphs.push(glyph);
    }
    open.forEach((cell, column) => {
      if (!cell) cells.push({ row: start + at, column, rowSpan: 1, colSpan: 1, glyphs: [] });
    });
  });
  return { cells, rows: start + rows.length };
}

/**
 * Names in the middle over groups of columns, also where they are shorter than what they stand over:
 * `Children` over `boys`, `girls`, `all`. It needs a line below that names every column.
 *
 * @param {Object[][]} levels - `{ phrase, from, to }` for each line of the head, from the top;
 *   `from` and `to` are put right.
 * @param {Object[]} rows - These lines, with `base` and `size`.
 * @param {number} count - Of the columns behind the first one.
 */
function spreadGroups(levels, rows, count) {
  const middle = ({ u0, u1 }) => (u0 + u1) / 2;
  const others = own => own.filter(({ to }) => to > 0);
  const lowest = levels.findLastIndex(own => {
    const names = others(own);
    return (
      names.length === count && names.every(({ from, to }, at) => from === to && to === at + 1)
    );
  });
  if (lowest < 1 || count < 3) return;
  const below = others(levels[lowest]).map(({ phrase }) => phrase);
  // Names of one and of two lines side by side stand half a line apart.
  const isUneven = at =>
    rows.some(
      ({ base }, other) => other !== at && Math.abs(base - rows[at].base) < 0.9 * rows[at].size
    );
  for (const [at, own] of levels.slice(0, lowest).entries()) {
    if (isUneven(at)) continue;
    const names = others(own);
    if (!names.length || names.length >= count || names.some(({ from }) => !from)) continue;
    const nearest = below.map(column => {
      const gaps = names.map(({ phrase }) =>
        Math.max(phrase.u0 - middle(column), middle(column) - phrase.u1, 0)
      );
      return gaps.indexOf(leastOf(gaps));
    });
    const isOrdered = nearest.every((name, at) => !at || name >= nearest[at - 1]);
    const groupOf = (phrase, from, to, room) => {
      const columns = below.slice(from, to + 1);
      const range = { u0: columns[0].u0, u1: last(columns).u1 };
      const { size } = phrase.words[0];
      const away = Math.abs(middle(phrase) - middle(range));
      // Over one of them just as well: the first line of its name.
      const isOverOne = columns.some(
        column =>
          columns.length > 1 &&
          Math.abs(middle(column) - middle(phrase)) < 0.5 * size &&
          phrase.u1 - phrase.u0 < 1.5 * (column.u1 - column.u0)
      );
      const isCentred = away < room * (size + 0.08 * (range.u1 - range.u0));
      return isCentred && !isOverOne ? { from: from + 1, to: to + 1 } : null;
    };
    let groups = names.map(({ phrase }, no) =>
      nearest.includes(no) ? groupOf(phrase, nearest.indexOf(no), nearest.lastIndexOf(no), 1) : null
    );
    // A short name in the middle of many columns is not the nearest one to the first of them.
    if (!isOrdered || !groups.every(Boolean)) groups = partedGroups(names, count, groupOf);
    if (groups) names.forEach((name, no) => Object.assign(name, groups[no]));
  }
}

/** All columns parted among names that each stand right in the middle of theirs, or null. */
function partedGroups(names, count, groupOf) {
  const partFrom = (no, from) => {
    if (no === names.length) return from === count ? [] : null;
    for (let to = from + 1; to < count; to += 1) {
      const own = groupOf(names[no].phrase, from, to, 0.4);
      const others = own && partFrom(no + 1, to + 1);
      if (others) return [own, ...others];
    }
    return null;
  };
  return names.length > 1 && names.length < 9 ? partFrom(0, 0) : null;
}

/**
 * A line right below a name says which columns it stands over: from where it starts to where it
 * ends. The name has to be alone above it.
 */
function spreadToLines(names, at, { rows, levels, places, rules }) {
  const { base, size } = rows[at];
  const left = leastOf(rows.map(({ words }) => words[0].u0));
  const lineOver = ({ u0, u1 }, high, low) =>
    rules.find(
      ({ at: height, from, to }) =>
        height < high && height > low && from < u0 + 0.2 * size && to > u1 - 0.2 * size
    );
  /** The last line of a name that starts above it. */
  const goesOnFrom = ({ u0, u1 }) =>
    levels.slice(0, at).some((own, no) => {
      const higher = rows[no].base;
      return (
        higher - base < 1.5 * size &&
        own.some(({ phrase }) => {
          const isSame =
            Math.abs(phrase.u0 + phrase.u1 - u0 - u1) < 2 * size ||
            Math.abs(phrase.u0 - u0) < 0.5 * size;
          return isSame && !lineOver({ u0, u1 }, higher, base);
        })
      );
    });
  const nearest = edge => {
    const away = places.map(place => Math.abs(place - edge));
    return away.indexOf(leastOf(away));
  };
  const between = (high, low) =>
    levels.flatMap((own, no) =>
      rows[no].base < high && rows[no].base > low ? own.map(({ phrase }) => phrase) : []
    );
  /** Alone in its line, in the middle of all columns but the first, with a line above it. */
  const isOfAll = phrase => {
    const others = levels.flat().filter(({ from }) => from > 0);
    const above = levels
      .slice(0, at)
      .flat()
      .filter(({ from }) => from > 0);
    if (names.length > 1 || above.length < places.length || !names[0].from) return false;
    const [from, to] = [
      leastOf(others.map(own => own.phrase.u0)),
      mostOf(others.map(own => own.phrase.u1))
    ];
    const isCentred = Math.abs(phrase.u0 + phrase.u1 - from - to) < 2 * size;
    return isCentred && lineOver(phrase, base + 1.7 * size, base) !== undefined;
  };
  // From the first column on it is a line above or below the whole head.
  const isWhole = line => line.from < (places[0] + left) / 2;
  for (const name of names) {
    const { phrase } = name;
    if (goesOnFrom(phrase)) continue;
    if (isOfAll(phrase)) {
      Object.assign(name, { from: 1, to: places.length, isLined: true });
      continue;
    }
    const below = lineOver(phrase, base, base - 1.1 * size);
    // `in EUR` between the line below the names it belongs to and the one below the head.
    const line = below && !isWhole(below) ? below : lineOver(phrase, base + 1.7 * size, base);
    const low = line === below ? base - 1.1 * size : (below?.at ?? base - 2.2 * size);
    const beside = between(line === below ? base + 1.1 * size : line?.at, low);
    const isAlone =
      line &&
      !isWhole(line) &&
      beside.every(other => other === phrase || other.u0 > line.to || other.u1 < line.from);
    if (!isAlone) continue;
    const from = nearest(line.from) + 1;
    const isToEnd = line.to > last(places) + 2 * size;
    const to = isToEnd ? places.length : nearest(line.to);
    if (to <= from || from > name.from || to < name.to) continue;
    Object.assign(name, { from, to, isLined: true });
  }
}

/** Names of columns: the lines of each as one, and those of several columns over their parts. */
function namesIn(rows, places, rules = []) {
  const names = [];
  const middle = ({ u0, u1 }) => (u0 + u1) / 2;
  const isOver = (a, b) => a.from <= b.to && b.from <= a.to;
  const levels = rows.map(row =>
    phrasesOf(row, places).map(phrase => {
      const [from, to] = columnsUnder(phrase, places, row.size);
      return { phrase, from, to };
    })
  );
  spreadGroups(levels, rows, places.length);
  for (const [at, own] of levels.entries()) spreadToLines(own, at, { rows, levels, places, rules });
  for (const [at, own] of levels.entries()) {
    const { base, size } = rows[at];
    for (const next of own) {
      const { phrase, from, to } = next;
      // The lowest names above it.
      const above = names.filter(
        name =>
          isOver(name, next) && !names.some(other => other.over.has(name) && isOver(other, next))
      );
      const [name] = above;
      const isParted =
        name &&
        rules.some(
          ({ at: height, from: a, to: b }) =>
            height < name.base && height > base + 0.5 * size && a < name.u0 && b > name.u1
        );
      const isOne =
        !name?.isLined &&
        !isParted &&
        above.length === 1 &&
        own.filter(other => isOver(name, other)).length === 1;
      const isSame = isOne && name.from === from && name.to === to;
      const isLevel =
        isOne &&
        (Math.abs(middle(name) - middle(phrase)) < size ||
          Math.abs(name.u0 - phrase.u0) < 0.5 * size);
      const reach = from === to && isSame ? 2.6 : 1.6;
      if (isOne && (isSame || isLevel) && name.base - base < reach * size) {
        name.from = Math.min(name.from, from);
        name.to = Math.max(name.to, to);
        Object.assign(name, { base, u0: phrase.u0, u1: phrase.u1 });
        name.words = [...name.words, ...phrase.words];
        continue;
      }
      const over = new Set(above);
      for (const other of above) for (const each of other.over) over.add(each);
      const level = mostOf([0, ...[...over].map(other => other.level + 1)]);
      names.push({
        from,
        to,
        over,
        level,
        base,
        isLined: next.isLined,
        u0: phrase.u0,
        u1: phrase.u1,
        words: phrase.words
      });
    }
  }
  const count = mostOf([0, ...names.map(({ level }) => level + 1)]);
  const taken = new Set();
  const cells = names.map(name => {
    const below = names.filter(other => other.level > name.level && isOver(other, name));
    const end = leastOf([count, ...below.map(({ level }) => level)]);
    return {
      row: name.level,
      column: name.from,
      rowSpan: end - name.level,
      colSpan: name.to - name.from + 1,
      glyphs: name.words.flatMap(({ glyphs }) => glyphs)
    };
  });
  for (const { row, column, rowSpan, colSpan } of cells) {
    for (let at = 0; at < rowSpan * colSpan; at += 1)
      taken.add(`${row + Math.floor(at / colSpan)}/${column + (at % colSpan)}`);
  }
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column <= places.length; column += 1) {
      if (!taken.has(`${row}/${column}`))
        cells.push({ row, column, rowSpan: 1, colSpan: 1, glyphs: [] });
    }
  }
  return { cells, rows: count };
}

/** All of a cell as one line, for as long as nobody has to read it. */
const roughLines = ({ glyphs }) =>
  glyphs.length
    ? [
        {
          drawn: glyphs,
          u0: leastOf(glyphs.map(({ u0 }) => u0)),
          u1: mostOf(glyphs.map(({ u1 }) => u1))
        }
      ]
    : [];

/**
 * Tables of a page, or a part of it, that its amounts tell of.
 *
 * @param {Object[]} glyphs
 * @param {Object[]} rules - The level lines of the page.
 * @returns {Object[]} `{ atom, glyphs, amounts }`: the table, what is in it, and the letters of each
 *   amount by the row it stands in.
 */
function amountTablesOf(glyphs, rules) {
  const drawn = glyphs.filter(({ isSpace, turn, form }) => !isSpace && !turn && !form);
  const digits = drawn.filter(({ char }) => char >= '0' && char <= '9').length;
  if (digits < 2 * FEWEST) return [];
  const rows = rowsOf(drawn);
  return joinedStretches(rows).flatMap(({ places, ...stretch }) => {
    if (!places.length || isContents(stretch.full, places)) return [];
    dropYears(stretch, places);
    for (const row of stretch.rows)
      places.splice(0, places.length, ...widened(places, row, stretch.rows));
    for (const row of sumsBelow(rows, stretch, places)) stretch.rows.push(row);
    for (const row of restOfLast(rows, stretch, places)) stretch.rows.push(row);
    const left = leastOf(stretch.full.map(({ words }) => words[0].u0));
    const values = cellsIn(stretch.full, places, 0).cells;
    for (const cell of values) cell.lines = roughLines(cell);
    const above = rows.slice(Math.max(0, stretch.first - HEAD_LINES), stretch.first);
    // Names reach further into a gap than the numbers below them.
    const gaps =
      placesIn({ cells: values, columns: places.length + 1 }, above.slice(-HEAD_LINES)) || places;
    const head = headOf(rows, stretch, gaps, left);
    const top = namesIn(head, gaps, rules);
    const body = cellsIn(stretch.rows, places, top.rows);
    const cells = [...top.cells, ...body.cells];
    for (const cell of cells) cell.lines = roughLines(cell);
    const own = cells.flatMap(cell => cell.glyphs);
    // A number in the name of a row is no amount.
    const isNamed = ([{ text }]) => /\p{L}/u.test(text);
    const between = stretch.rows.filter(row => !stretch.full.includes(row));
    const box = around(
      own.map(({ u0, u1, base, size }) => [u0, base - 0.2 * size, u1, base + 0.75 * size])
    );
    return [
      {
        glyphs: own,
        amounts: stretch.full.map(({ words }) =>
          words
            .filter(({ hasDigit, u1 }) => hasDigit && !(isNamed(words) && u1 < places[0]))
            .map(word => word.glyphs)
        ),
        // Nothing between its rows but a name for some of them.
        isWhole:
          top.rows > 0 &&
          between.every(row => phrasesOf(row, places).length === 1 || hasOneOf(stretch, row)),
        // The first word of a row and its first amount.
        names: stretch.full.flatMap(({ words }) =>
          /\p{L}{2}/u.test(words[0].text) && words[0].u1 < places[0]
            ? [[words[0].glyphs, words.find(({ hasDigit }) => hasDigit).glyphs]]
            : []
        ),
        atom: {
          kind: 'table',
          box,
          cells,
          rows: body.rows,
          columns: places.length + 1,
          headRows: top.rows,
          isDrawn: false,
          order: leastOf(own.map(({ order }) => order))
        }
      }
    ];
  });
}

/** Where each glyph stands: the table, the row, and how many glyphs its cell has. */
function standingIn(tables) {
  const places = new Map();
  for (const table of tables) {
    for (const cell of table.cells) {
      const drawn = linesIn(cell).flatMap(line => line.drawn);
      const place = { table, row: cell.row, count: drawn.length };
      for (const glyph of drawn) places.set(glyph, place);
    }
  }
  return places;
}

/** Whether several tables have some of the amounts, one below the other: not two side by side. */
function isInParts(places, amounts) {
  const parts = [...new Set(amounts.flat().flatMap(([glyph]) => places.get(glyph)?.table || []))];
  const isBeside = ({ box: a }, { box: b }) => a && b && (a[2] < b[0] || a[0] > b[2]);
  return parts.length > 1 && !parts.some(part => parts.some(other => isBeside(part, other)));
}

/** How many names of rows stand in a row of a table with their amount. */
const namedIn = (places, names) =>
  names.filter(([[name], [amount]]) => {
    const [a, b] = [places.get(name), places.get(amount)];
    return a && b && a.table === b.table && a.row === b.row;
  }).length;

/**
 * How many of the amounts stand alone in a cell, in one row of a table with those beside them.
 *
 * @param {Map<Object, Object>} places - From `standingIn`.
 * @param {Object[][][]} amounts - From `amountTablesOf`.
 */
const placedIn = (places, amounts) =>
  amounts.reduce((sum, row) => {
    const alone = row.flatMap(glyphs => {
      const place = places.get(glyphs[0]);
      return place && place.count <= glyphs.length + 1 ? [place] : [];
    });
    const same = alone.map(
      one => alone.filter(other => other.table === one.table && other.row === one.row).length
    );
    return sum + mostOf([0, ...same]);
  }, 0);

/**
 * The tables of `amountTablesOf` that say more than those the page has been read with: amounts
 * stand in cells of their own that were put together, or in no table at all.
 *
 * @param {Object[]} glyphs
 * @param {Object[]} blocks - What was read, with the tables among it.
 * @param {Object[]} rules - The level lines of the page.
 */
export function betterTables(glyphs, blocks, rules) {
  const read = standingIn(blocks.filter(({ kind }) => kind === 'table'));
  const better = amountTablesOf(glyphs, rules).filter(({ atom, amounts, names, isWhole }) => {
    const all = amounts.reduce((sum, row) => sum + row.length, 0);
    const made = standingIn([atom]);
    const own = placedIn(made, amounts);
    if (own < 0.85 * all || own < 8) return false;
    const isNameless = names.length > 3 && namedIn(read, names) < 0.4 * namedIn(made, names);
    // One table that was read as several.
    const isSplit = isWhole && own > placedIn(read, amounts) && isInParts(read, amounts);
    return isNameless || isSplit || placedIn(read, amounts) < 0.8 * own;
  });
  for (const { atom } of better)
    for (const cell of atom.cells) cell.lines = cell.lines.length ? linesOf(cell.glyphs).lines : [];
  return better;
}

const linesIn = cell => cell.lines || (cell.blocks || []).flatMap(({ lines: own = [] }) => own);

/** Where the columns of a table part, as close to the middle as the words above it allow. */
function placesIn(table, rows) {
  const places = [];
  const ranges = [];
  const rangeOf = column => {
    const lines = table.cells
      .filter(cell => cell.column === column && cell.colSpan === 1)
      .flatMap(linesIn);
    return lines.length
      ? [leastOf(lines.map(({ u0 }) => u0)), mostOf(lines.map(({ u1 }) => u1))]
      : null;
  };
  for (let column = 1; column < table.columns; column += 1) {
    const [before, own] = [rangeOf(column - 1), rangeOf(column)];
    if (!before || !own || before[1] >= own[0]) return null;
    const middle = (before[1] + own[0]) / 2;
    const words = rows.flatMap(row => row.words);
    const crossing = at => words.filter(({ u0, u1 }) => u0 < at && u1 > at).length;
    const ends = words.flatMap(({ u0, u1 }) => [u0 - 0.5, u1 + 0.5]);
    const free = [middle, ...ends.filter(at => at > before[1] && at < own[0])];
    places.push(
      free.reduce((best, at) => {
        const less =
          crossing(at) - crossing(best) || Math.abs(at - middle) - Math.abs(best - middle);
        return less < 0 ? at : best;
      })
    );
    if (!ranges.length) ranges.push(before);
    ranges.push(own);
  }
  // A line with a name for each column tells best where one ends.
  const middle = ([u0, u1]) => (u0 + u1) / 2;
  for (const { base, size } of rows) {
    const level = rows.filter(row => Math.abs(row.base - base) < 0.9 * size);
    const words = level.flatMap(row => row.words).sort((a, b) => a.u0 - b.u0);
    const gaps = [];
    let end = words[0].u1;
    for (const { u0, u1 } of words) {
      if (u0 - end > 0.6 * size) gaps.push((u0 + end) / 2);
      end = Math.max(end, u1);
    }
    const isFit =
      gaps.length === places.length &&
      gaps.every((gap, at) => gap > middle(ranges[at]) && gap < middle(ranges[at + 1]));
    if (isFit) return gaps;
  }
  return places;
}

/**
 * Tables whose first row has values, with the names of the columns that stand right above them
 * as text.
 *
 * @param {Object[]} glyphs - What stands outside of the tables.
 * @param {Object[]} blocks - What was read, with the tables among it.
 * @param {Object[]} rules - The level lines of the page.
 * @returns {Object[]} `{ table, atom, glyphs }`: the table that was read, the one with its head,
 *   and what is in it.
 */
export function withHeads(glyphs, blocks, rules) {
  const tables = blocks.flatMap(whole => {
    // What stands above the frame of a drawn table does not belong to it.
    if (whole.kind !== 'table' || whole.isDrawn || whole.columns < 3 || whole.rows < 3) return [];
    if (!namesOf(whole).rows) return [{ whole, table: whole, more: [] }];
    // The last line of one name alone: the others stand above it.
    const first = whole.cells.filter(cell => cell.row === 0 && linesIn(cell).length);
    const isEnd =
      whole.rows > 3 &&
      first.length === 1 &&
      first[0].column > 0 &&
      linesIn(first[0]).length === 1 &&
      !linesIn(first[0]).some(({ text }) => isAmount(text));
    if (!isEnd) return [];
    const cells = whole.cells
      .filter(({ row }) => row > 0)
      .map(cell => ({ ...cell, row: cell.row - 1 }));
    const table = { ...whole, cells, rows: whole.rows - 1 };
    return [{ whole, table, more: linesIn(first[0]).flatMap(line => line.drawn) }];
  });
  if (!tables.length) return [];
  const outside = glyphs.filter(({ isSpace, turn, form }) => !isSpace && !turn && !form);
  return tables.flatMap(({ whole, table, more }) => {
    const drawn = [...outside, ...more];
    const lines = table.cells.flatMap(linesIn);
    if (!lines.length) return [];
    const [left, right] = [leastOf(lines.map(({ u0 }) => u0)), mostOf(lines.map(({ u1 }) => u1))];
    const top = mostOf(lines.map(({ base }) => base));
    const { size } = lines[0];
    // Only what stands over the table: there can be a text beside it.
    const above = drawn.filter(({ base }) => base > top && base < top + 15 * size);
    const near = rowsOf(above)
      .filter(({ base }) => base > top + 0.5 * size && base < top + 14 * size)
      .map(row => {
        const words = row.words.filter(({ u0, u1 }) => u1 > left - size && u0 < right + 3 * size);
        return { ...row, words };
      })
      .filter(({ words }) => words.length);
    const places = near.length ? placesIn(table, near.slice(-HEAD_LINES)) : null;
    if (!places) return [];
    const stretch = { first: near.length, rows: [{ base: top, size, words: [] }] };
    const head = headOf(near, stretch, places, left, 4);
    if (!head.length) return [];
    const phrases = head.flatMap(row => phrasesOf(row, places).map(own => ({ ...own, row })));
    // Rows with values above the first row: a part of the table is missing, not its head.
    const isValue = ({ words, isAmount: isOne }) =>
      isOne &&
      /\d/.test(words[0].text) &&
      !/^\d\)$/.test(words[0].text) &&
      !DATE.test(words[0].text);
    const isValueRow = row => phrases.filter(own => own.row === row && isValue(own)).length > 1;
    if (head.some(isValueRow)) return [];
    const named = new Set();
    for (const phrase of phrases) {
      const [from, to] = columnsUnder(phrase, places, size);
      for (let column = from; column <= to; column += 1) if (column) named.add(column);
    }
    const isName = ({ words }) => words.reduce((sum, { text }) => sum + text.length, 0) < 60;
    if (named.size < 0.7 * places.length || !phrases.every(isName)) return [];
    if (phrases.some(({ row }) => row.size > 1.35 * size)) return [];
    const names = namesIn(head, places, rules);
    // With the name of the first rows, where it stands below the head.
    const first = cellsIn(stretch.rows.slice(0, -1), places, names.rows);
    const added = [...names.cells, ...first.cells];
    for (const cell of added) {
      cell.lines = linesOf(cell.glyphs).lines;
      cell.blocks = cell.lines.length ? [{ kind: 'text', lines: cell.lines, mark: null }] : [];
    }
    const taken = added.flatMap(cell => cell.glyphs);
    const box = around([
      table.box,
      ...taken.map(({ u0, u1, base }) => [u0, base - 0.2 * size, u1, base + 0.75 * size])
    ]);
    const atom = {
      ...table,
      box,
      cells: [...added, ...table.cells.map(cell => ({ ...cell, row: cell.row + first.rows }))],
      rows: table.rows + first.rows,
      headRows: names.rows,
      order: Math.min(table.order ?? Infinity, leastOf(taken.map(({ order }) => order)))
    };
    if (more.some(glyph => !taken.includes(glyph))) return [];
    return [{ table: whole, atom, glyphs: [...taken, ...lines.flatMap(line => line.glyphs)] }];
  });
}

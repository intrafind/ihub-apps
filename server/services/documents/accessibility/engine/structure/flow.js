// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What belongs together beyond one page or one paragraph: a text that goes on
 * in the next column, a table that goes on on the next page, lists, tables of
 * contents, footnotes and captions.
 *
 * @module services/documents/accessibility/engine/structure/flow
 */
import { isBold, last, sharesColor, addTo, leastOf, mostOf } from './glyphs.js';
import { textOf } from './headings.js';
import { partsOf } from './tableNames.js';

const ENDED = /[.!?:;…]["“”»)\]]*\d{0,3}$/;
const CAPTION =
  /^(abb(ildung|\.)?|tab(elle|\.)?|bild|grafik|foto|fotos|karte|schaubild|übersicht|figure|fig\.|table|chart|©|quelle)\s*[\d:©.]/i;
const CONTENTS =
  /^(inhalt|inhaltsverzeichnis|inhaltsübersicht|contents|table of contents|table des matières|sommaire|indice|índice|spis treści|içindekiler|abbildungsverzeichnis|tabellenverzeichnis|verzeichnis .{3,40})$/i;
const WITH_LEADERS =
  /^(.*?[\p{L}\p{N}).:“"?!%]) ?[.·…_\s]{3,}\s?(\d{1,4}|[ivxl]{1,6}|[A-Z]?-?\d{1,3})$/u;
const WITH_NUMBER = /^(.*\p{L}.*?)\s(\d{1,4}|[ivxl]{1,6})$/u;

/** The page and the leaders of an entry of a table of contents. */
export function entryOf(line, isLoose) {
  if (WITH_LEADERS.test(line.text) && /[.·…_\s]{3,}/.test(line.text)) {
    const dots = line.drawn.filter(({ char }) => /[.·…_]/.test(char)).length;
    if (dots >= 3) return { page: WITH_LEADERS.exec(line.text)[2] };
  }
  if (!isLoose) return null;
  const found = WITH_NUMBER.exec(line.text);
  if (!found) return null;
  // The number stands apart from the words.
  const count = found[2].length;
  const { drawn, size } = line;
  const gap = drawn[drawn.length - count].u0 - (drawn[drawn.length - count - 1]?.u1 ?? 0);
  return gap > 0.9 * size || line.isRow ? { page: found[2] } : null;
}

/** Marks runs of entries of a table of contents: `block.isEntry`. */
export function markContents(blocks) {
  let start = 0;
  const isEntry = (block, isLoose) =>
    block.kind === 'text' && Boolean(entryOf(last(block.lines), isLoose));
  while (start < blocks.length) {
    const isTitle = block =>
      block?.kind === 'text' && CONTENTS.test(textOf(block.lines).replace(/:$/, ''));
    // The first entry can have its page below its first line.
    const isLate =
      isTitle(blocks[start - 1]) &&
      blocks[start].kind === 'text' &&
      !isEntry(blocks[start], true) &&
      blocks[start + 1]?.kind === 'text' &&
      isEntry(blocks[start + 1], true) &&
      isBelow(last(blocks[start].lines), blocks[start + 1].lines[0]);
    // `Page` can stand over the numbers.
    const isColumnName = block =>
      block?.kind === 'text' && /^\p{Lu}\p{Ll}{2,7}\.?$/u.test(textOf(block.lines));
    const isTitled =
      isTitle(blocks[start - 1]) || (isColumnName(blocks[start - 1]) && isTitle(blocks[start - 2]));
    if (!isLate && !isEntry(blocks[start], true)) {
      start += 1;
      continue;
    }
    let end = start;
    let entries = 0;
    let firm = 0;
    let misses = 0;
    let previous = 0;
    let falls = 0;
    for (let at = start; at < blocks.length; at += 1) {
      const block = blocks[at];
      if (block.kind !== 'text') break;
      if (isEntry(block, true)) {
        const { page } = entryOf(last(block.lines), true);
        const value = parseInt(page, 10);
        if (Number.isFinite(value)) {
          if (value < previous) falls += 1;
          previous = value;
        }
        entries += 1;
        if (isEntry(block, false)) firm += 1;
        misses = 0;
        end = at + 1;
      } else {
        misses += 1;
        // A part of the table of contents can have a title without a page.
        if (misses > 1 || textOf(block.lines).length > 120) break;
      }
    }
    const isToc =
      entries >= 3 &&
      falls <= 0.1 * entries &&
      (firm >= 0.5 * entries ||
        isTitled ||
        blocks.slice(start, end).filter(hasLink).length > 0.5 * entries);
    if (isToc) {
      end -= joinEntries(blocks, start, end, isEntry);
      for (let at = start; at < end; at += 1) blocks[at].isEntry = true;
    }
    start = Math.max(end, start + 1);
  }
}

/** Whether a line follows as close as in one text, and does not start far to the right. */
const isBelow = (line, next) => {
  const step = line.base - next.base;
  return step > 0.8 * line.size && step < 1.4 * line.size && next.u0 < line.u1;
};

/** Whether a line starts below the text that comes after the number of an entry. */
const isHanging = ({ drawn, size }, { u0 }) =>
  drawn.some(
    (glyph, at) =>
      at > 0 && Math.abs(glyph.u0 - u0) < 0.3 * size && glyph.u0 - drawn[at - 1].u1 > 0.5 * size
  );

/**
 * Joins the first line of a long entry with the one below it, which has the page of both.
 *
 * @returns {number} How many blocks have gone.
 */
function joinEntries(blocks, start, end, isEntry) {
  const NUMBERED = /^(?:\d+(?:\.\d+)*\.?|[A-Z]\.|[IVX]+\.)\s/;
  const own = blocks.slice(start, end);
  const isNumbered =
    own.filter(({ lines }) => NUMBERED.test(lines[0].text)).length > 0.5 * own.length;
  const lines = own.flatMap(block => block.lines);
  const left = leastOf(lines.map(({ u0 }) => u0));
  const right = mostOf(lines.map(({ u1 }) => u1));
  let gone = 0;
  for (let at = end - 2; at >= start; at -= 1) {
    const [block, next] = [blocks[at], blocks[at + 1]];
    if (isEntry(block, true) || !isEntry(next, true) || block.page !== next.page) continue;
    const [line, below] = [last(block.lines), next.lines[0]];
    const isWrapped =
      line.u1 - left > 0.65 * (right - left) ||
      isHanging(line, below) ||
      /^\p{Ll}/u.test(below.text) ||
      (isNumbered && NUMBERED.test(block.lines[0].text) && !NUMBERED.test(below.text));
    if (!isBelow(line, below) || !isWrapped || isBold(line) !== isBold(below)) continue;
    below.drawn[0].isWord = true;
    blocks.splice(at, 2, { ...block, lines: [...block.lines, ...next.lines] });
    gone += 1;
  }
  return gone;
}

const hasLink = ({ lines }) => lines.some(({ drawn }) => drawn.some(({ link }) => link));

/** The sign of a footnote at the start of a text. */
export function noteMark({ lines: [line] }) {
  const { drawn } = line;
  let end = 0;
  while (end < drawn.length && end < 5 && drawn[end].isRaised > 0) end += 1;
  const sign = drawn
    .slice(0, end)
    .map(({ char }) => char)
    .join('');
  if (end && end < drawn.length && /^(\d{1,3}|\*{1,3}|[a-z†‡])\)?$/.test(sign))
    return { count: end, sign };
  return null;
}

/** Marks footnotes: small texts with a sign at the end of their page. */
export function markNotes(blocks, bodySize) {
  const byPage = new Map();
  for (const block of blocks) {
    if (!byPage.has(block.page)) byPage.set(block.page, []);
    byPage.get(block.page).push(block);
  }
  for (const own of byPage.values()) {
    let isOpen = true;
    for (let at = own.length - 1; at >= 0; at -= 1) {
      const block = own[at];
      if (block.kind !== 'text') continue;
      if (block.lines[0].size > 0.94 * bodySize) {
        // Text beside or after the notes in another column.
        if (isOpen && own.slice(at + 1).some(({ isNote }) => isNote)) isOpen = false;
        if (!isOpen) break;
        continue;
      }
      const sign = noteMark(block);
      const plain = /^(\d{1,3})\s+\S/.exec(block.lines[0].text);
      if (sign) {
        block.isNote = true;
        block.noteMark = sign.count;
      } else if (plain && own.some(other => other.isNote || other === own[at + 1])) {
        const next = own[at + 1];
        const follows =
          next?.isNote && parseInt(textOf(next.lines), 10) === parseInt(plain[1], 10) + 1;
        if (follows) {
          block.isNote = true;
          block.noteMark = plain[1].length;
        }
      }
    }
  }
}

/** `Fig. 3` and its title, set apart in one line, are one text. */
export function joinLabels(blocks) {
  return blocks.filter((block, at) => {
    const label = blocks[at - 1];
    const isLabel =
      block.kind === 'text' &&
      label?.kind === 'text' &&
      label.page === block.page &&
      label.lines.length === 1 &&
      /^(?:Abb(?:ildung)?|Tab(?:elle)?|Fig(?:ure)?|Table|Karte)\.?\s?\d+(?:[.-]\d+)*[.:]?$/.test(
        textOf(label.lines).trim()
      ) &&
      Math.abs(label.lines[0].base - block.lines[0].base) < 0.2 * label.lines[0].size &&
      block.lines[0].u0 > label.lines[0].u1 &&
      block.lines[0].u0 - label.lines[0].u1 < 8 * label.lines[0].size;
    if (!isLabel) return true;
    addTo(label.lines, block.lines);
    return false;
  });
}

/** Marks captions beside figures and tables. */
export function markCaptions(blocks) {
  blocks.forEach((block, at) => {
    if (block.kind !== 'figure' && block.kind !== 'table') return;
    // The name of a table stands above it, that of a figure below; the other one can be of the next.
    const [above, below] = [blocks[at - 1], blocks[at + 1]];
    const isTable = block.kind === 'table';
    const isOfNext = blocks[at + 2]?.kind === 'table' && blocks[at + 2].page === block.page;
    for (const other of isTable ? [above, ...(isOfNext ? [] : [below])] : [below, above]) {
      if (other?.kind !== 'text' || other.isCaption || other.level || other.lines.length > 5)
        continue;
      const text = textOf(other.lines);
      if (!CAPTION.test(text) || text.length > 400) continue;
      if (other.page !== block.page) continue;
      other.isCaption = true;
      other.captionOf = block;
      break;
    }
  });
}

/** Whether a text ends at the edge of its column without an end. */
function isOpenEnd(block) {
  const line = last(block.lines);
  const text = line.text.trim();
  if (/\p{L}-$/u.test(text)) return true;
  if (ENDED.test(text)) return false;
  const { u1 } = block.column || line;
  return line.u1 > u1 - 4 * line.size;
}

/** Words and signs no title ends with: it goes on in the next line. */
const GOES_ON =
  /(?:\s[-–—]|[,&/]|\s(?:und|oder|der|die|das|des|dem|den|von|vom|für|zur|zum|im|in|mit|bei|beim|auf|am|an|über|unser|unsere|and|or|of|for|the|to|with|our))$/iu;

/**
 * Headings that go on in the line below: `The new office` and `in the old town`, or `Read and` and
 * `Write`. Lines of one look so far apart were taken for two, or the second one for a text.
 */
export function joinHeadings(blocks) {
  const result = [];
  for (const block of blocks) {
    const before = last(result);
    if (before?.level && isGoingOn(before, block)) addTo(before.lines, block.lines);
    else result.push(block);
  }
  return result;
}

function isGoingOn(before, block) {
  if (!isFlow(before) || !isFlow(block) || block.isCaption || block.mark) return false;
  const line = last(before.lines);
  const [next] = block.lines;
  const step = line.base - next.base;
  const isOneLook =
    Math.abs(line.size - next.size) < 0.02 * line.size &&
    ((before.lines.every(isBold) && block.lines.every(isBold)) ||
      (before.level === block.level && !before.lines.some(isBold) && !block.lines.some(isBold))) &&
    sharesColor(line, next);
  const middle = ({ u0, u1 }) => (u0 + u1) / 2;
  const isBelow =
    line.page === next.page &&
    step > 0.8 * line.size &&
    step < 1.9 * line.size &&
    (Math.abs(line.u0 - next.u0) < 2 || Math.abs(middle(line) - middle(next)) < line.size);
  if (!isOneLook || !isBelow || line.isRow || next.isRow) return false;
  // A whole sentence in the look of a heading is a text.
  const isSentence = /\p{L}\.$/u.test(last(block.lines).text.trim());
  if (before.lines.length > 3 || block.lines.length > 3 || isSentence) return false;
  if (ENDED.test(line.text.trim())) return false;
  // `– May 2030 –`: dashes around it, and not behind it.
  if (/^[-–—]\s.*\s[-–—]$/.test(line.text.trim())) return false;
  return /^\p{Ll}{2}/u.test(next.text) || GOES_ON.test(line.text.trim());
}

/** Texts that go on in the next column or on the next page become one. */
export function joinBroken(blocks) {
  const result = [];
  for (const block of blocks) {
    const before = findOpen(result, block);
    if (before) {
      addTo(before.lines, block.lines);
      before.column = block.column;
      before.isJoined = true;
    } else result.push(block);
  }
  return result;
}

const isFlow = block =>
  block.kind === 'text' && !block.isNote && !block.isAskew && !block.isTurned && !block.isEntry;

function findOpen(result, block) {
  if (
    !result.length ||
    !isFlow(block) ||
    (block.mark && block.mark.kind !== 'form') ||
    block.level ||
    block.isCaption
  )
    return null;
  let at = result.length - 1;
  // Notes at the end of a page and figures at its top stand between.
  let steps = 0;
  while (at >= 0 && steps < 12 && (!isFlow(result[at]) || result[at].isCaption)) {
    if (result[at].kind === 'table' && result[at].isDrawn === false) return null;
    at -= 1;
    steps += 1;
  }
  const before = result[at];
  if (!before || !isFlow(before) || before.level) return null;
  const line = last(before.lines);
  const [next] = block.lines;
  if (Math.abs(line.size / next.size - 1) > 0.06 || isBold(line) !== isBold(next)) return null;
  const isElsewhere = next.page !== line.page || next.base > line.base;
  const isBelow =
    !isElsewhere && line.base - next.base < 2 * line.size && /^\p{Ll}/u.test(next.text);
  if (next.page - line.page > 1 || !(isElsewhere || isBelow)) return null;
  if (next.isRow || line.isRow) return null;
  if (!isOpenEnd(before)) return null;
  const isSmall = /^[\p{Ll}(,;–]/u.test(next.text);
  if (/\p{L}-$/u.test(line.text)) return /^\p{L}/u.test(next.text) ? before : null;
  if (isSmall) return before;
  const isLong = before.lines.length >= 2 && line.text.length > 30 && block.lines.length >= 2;
  return isLong && /^[\p{Lu}\d„"“»]/u.test(next.text) ? before : null;
}

const cellText = cell =>
  cell.blocks.flatMap(block => (block.lines ? [textOf(block.lines)] : [])).join(' ');
const rowTexts = (table, row) =>
  table.cells
    .filter(cell => cell.row === row)
    .sort((a, b) => a.column - b.column)
    .map(cellText);

/** A name without the mark of its note: `People 1)`. */
const plainOf = text =>
  text
    .replace(/\s*(?:\(?\d{1,2}\)|[¹²³*]+)$/u, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** Whether two names say the same: one can be broken in another way, or have the mark of a note. */
function isSameName(name, other) {
  const [own, known] = [plainOf(name), plainOf(other)];
  return own === known || own.replace(/\d$/, '') === known || known.replace(/\d$/, '') === own;
}

/** Whether a row of names comes back. What is left out then has to be said in the other row. */
function isSameRow(row, other) {
  if (!row.some(Boolean) || row.length !== other.length) return false;
  if (row.join('|') === other.join('|')) return true;
  const names = row.filter(text => /\p{L}{2}/u.test(text)).length;
  const same = row.filter((text, at) => text === other[at]).length;
  if (names <= 3 || names < 0.4 * row.length || same < 0.8 * row.length) return false;
  return row.every((text, at) => !plainOf(text) || isSameName(text, other[at]));
}

/** Where the texts of each column start and end. */
function rangesOf({ cells, columns }, shift = 0) {
  const ranges = Array.from({ length: columns }, () => null);
  for (const { column, colSpan, blocks } of cells) {
    if (colSpan > 1) continue;
    for (const { turn, u0, u1 } of blocks.flatMap(({ lines = [] }) => lines)) {
      if (turn) continue;
      const own = ranges[column];
      ranges[column] = own
        ? [Math.min(own[0], u0 + shift), Math.max(own[1], u1 + shift)]
        : [u0 + shift, u1 + shift];
    }
  }
  return ranges;
}

/**
 * Under which columns of a table those of its next part stand. A part can lack columns nobody has
 * values in.
 *
 * @returns {number[]|null} Null when two of them stand under one, or one under none.
 */
function columnsUnder(before, block, shift) {
  const [above, below] = [rangesOf(before), rangesOf(block, shift)];
  const places = [];
  for (const [at, own] of below.entries()) {
    if (!own) {
      if (above.length > below.length) return null;
      places.push(above.length === below.length ? at : (last(places) ?? 0));
      continue;
    }
    const shared = above.map(range =>
      range ? Math.min(range[1], own[1]) - Math.max(range[0], own[0]) : -Infinity
    );
    const most = mostOf(shared);
    const place = shared.indexOf(most);
    // The number and the name of a row can stand in one column above.
    const isName = place === 0 && !last(places);
    if (most <= 0 || (places.length && place <= last(places) && !isName)) return null;
    places.push(place);
  }
  return places;
}

const MOST_BETWEEN = 3;

/** Lines between two parts of a table, as close as its rows: each is a row that was not found. */
function rowsBetween(before, block, between) {
  if (!between.every(({ kind, level, lines }) => kind === 'text' && !level && lines)) return null;
  const linesIn = ({ cells }) =>
    cells.flatMap(({ blocks }) => blocks.flatMap(own => own.lines || []));
  const [above, below] = [linesIn(before), linesIn(block)].map(lines =>
    lines.filter(({ turn, page }) => !turn && (page ?? block.page) === block.page)
  );
  if (!above.length || !below.length) return null;
  const lines = between.flatMap(own => own.lines).sort((a, b) => b.base - a.base);
  const steps = [
    leastOf(above.map(({ base }) => base)),
    ...lines.map(({ base }) => base),
    mostOf(below.map(({ base }) => base))
  ];
  const ranges = rangesOf(before);
  const [left, right] = [leastOf(above.map(({ u0 }) => u0)), mostOf(above.map(({ u1 }) => u1))];
  // The name of a group stands further apart; the same columns go on after it.
  const room = (before.columns === block.columns && before.headRows ? 3.2 : 2) * lines[0].size;
  const isClose = steps.slice(1).every((base, at) => steps[at] - base < room);
  const isWithin = lines.every(
    ({ turn, u0, u1, size }) => !turn && u0 > left - size && u1 < right + size
  );
  if (!isClose || !isWithin) return null;
  const rows = [];
  for (const line of lines) {
    const isLevel = last(rows) && Math.abs(last(rows).base - line.base) < 0.4 * line.size;
    if (isLevel) last(rows).lines.push(line);
    else rows.push({ base: line.base, lines: [line] });
  }
  return rows.map(row => {
    const parts = row.lines.flatMap(partsOf).sort((a, b) => a.u0 - b.u0);
    const columns = parts.map(({ u0, u1 }) => {
      const shared = ranges.map(range =>
        range ? Math.min(range[1], u1) - Math.max(range[0], u0) : -Infinity
      );
      return shared.indexOf(mostOf(shared));
    });
    return parts.map((line, at) => ({
      line: Object.assign(line, { page: block.page }),
      column: parts.length > 1 ? columns[at] : null
    }));
  });
}

/**
 * Whether a table without names of columns goes on with the one before: right below it, or at the
 * top of the next page. There a name of the table or a note can stand between them.
 */
function nextPart(before, block, between, headRowsOf) {
  const end = before.endPage ?? before.page;
  const [a, b] = [before.lastBox || before.box, block.box];
  if (!a || !b || headRowsOf(block)) return null;
  const isSamePage = block.page === end;
  const gap = a[1] - b[3];
  if (!headRowsOf(before)) {
    // Nothing names the columns: only what stands right below in the same ones goes on.
    if (!isSamePage || gap > 30 || Math.min(before.columns, block.columns) < 3) return null;
    if (!columnsUnder(before, block, 0)) return null;
  }
  if (isSamePage) {
    const shared = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
    if (shared < 0.7 * (a[2] - a[0]) || gap < -8) return null;
    if (between.length) {
      const places = columnsUnder(before, block, 0);
      const rows = places && rowsBetween(before, block, between);
      return rows ? { places, rows } : null;
    }
    if (gap > 45) return null;
  } else {
    const isSmall = ({ kind, level, lines }) => kind === 'text' && !level && lines.length < 3;
    if (block.page !== end + 1 || between.length > MOST_BETWEEN || !between.every(isSmall))
      return null;
    // The names of the columns can be longer than the values below them.
    const wider = Math.abs(a[2] - a[0] - (b[2] - b[0]));
    if (wider > 0.12 * (a[2] - a[0]) || Math.abs(a[0] - b[0]) > 40) return null;
    const places = columnsUnder(before, block, a[0] - b[0]);
    return places || wider < 14 ? { places } : null;
  }
  return { places: columnsUnder(before, block, 0) };
}

/**
 * A table that goes on on the next page is one table; its repeated head is read once.
 *
 * @param {Object[]} blocks
 * @param {(cell: Object) => void} onRepeated - Told of each cell that is not read again.
 * @param {(table: Object) => number} headRowsOf
 */
export function joinTables(blocks, onRepeated, headRowsOf) {
  const result = [];
  for (const block of blocks) {
    let at = result.length - 1;
    while (at >= 0 && result[at].isNote) at -= 1;
    let before = result[at];
    let places = null;
    const isInNextColumn =
      block.kind === 'table' &&
      before?.kind === 'table' &&
      headRowsOf(before) > 0 &&
      !headRowsOf(block) &&
      continuesBeside(before, block);
    const isNextPart = isInNextColumn || (before?.kind === 'table' && continues(before, block));
    if (block.kind === 'table' && !isNextPart) {
      while (at >= 0 && result.length - at <= MOST_BETWEEN && result[at].kind !== 'table') at -= 1;
      const host = result[at];
      const part =
        host?.kind === 'table' && nextPart(host, block, result.slice(at + 1), headRowsOf);
      if (part) {
        places = part.places;
        before = host;
        if (part.rows) {
          result.splice(result.indexOf(host) + 1);
          for (const row of part.rows) {
            for (const { line, column } of row) {
              const blocks = [{ kind: 'text', lines: [line], mark: null, page: block.page }];
              const wide = { column: 0, colSpan: before.columns };
              before.cells.push({
                row: before.rows,
                rowSpan: 1,
                ...(column === null ? wide : { column, colSpan: 1 }),
                blocks
              });
            }
            before.rows += 1;
          }
        }
        // It belongs to that table, but nobody knows which value to which name.
        if (!places) block.isLoosePart = true;
      }
    }
    const isPart = isNextPart || Boolean(places);
    if (block.kind !== 'table' || !isPart) {
      result.push(block);
      continue;
    }
    let head = 0;
    // Two rows with the same values on one page are two rows; only a head comes back.
    const isNameless = block.page === (before.endPage ?? before.page) && !headRowsOf(before);
    while (
      !isNameless &&
      head < Math.min(block.rows - 1, 4) &&
      head < before.rows &&
      isSameRow(rowTexts(block, head), rowTexts(before, head))
    ) {
      head += 1;
    }
    // Some of its names were left out as the head of the page, others stand in rows of their own.
    if (!head && isHeadAgain(before, block, headRowsOf)) head = block.headRows;
    for (const cell of block.cells) {
      if (cell.row < head) {
        onRepeated(cell);
        continue;
      }
      const own = { ...cell, row: cell.row - head + before.rows };
      if (places) {
        own.column = places[cell.column];
        own.colSpan = places[cell.column + cell.colSpan - 1] - own.column + 1;
        const same = before.cells.find(
          ({ row, column }) => row === own.row && column === own.column
        );
        if (same) {
          addTo(same.blocks, own.blocks);
          continue;
        }
      }
      before.cells.push(own);
    }
    before.rows += block.rows - head;
    before.endPage = block.page;
    before.lastBox = block.box;
  }
  return result;
}

/** Whether the head of a part of a table has no name that the head of the table does not have. */
function isHeadAgain(before, block, headRowsOf) {
  const { headRows } = block;
  const own = headRows ? headRowsOf(before) : 0;
  if (!own || headRows >= block.rows) return false;
  const wordsIn = (table, end) =>
    table.cells
      .filter(({ row }) => row < end)
      .map(cell => cellText(cell).replace(/[\s-]+/g, ''))
      .join(' ');
  const names = wordsIn(before, own);
  const again = wordsIn(block, headRows).split(' ').filter(Boolean);
  const isKnown = name =>
    names.includes(name) ||
    // A name that is broken in another way, but not one of another year.
    (names.includes(name.slice(0, 6)) &&
      (name.match(/\d{4}/g) || []).every(year => names.includes(year)));
  return again.length > 0 && again.every(isKnown);
}

/** Whether a table has a title of its own over the names of the columns that come back. */
function isTitledAnew(before, block) {
  const [title, ...more] = block.cells.filter(({ row }) => row === 0);
  if (!title || more.length || title.colSpan < block.columns || !cellText(title)) return false;
  const names = rowTexts(block, 1);
  const own = [0, 1].find(row => isSameRow(names, rowTexts(before, row)));
  return own !== undefined && (own === 0 || !isSameRow(rowTexts(block, 0), rowTexts(before, 0)));
}

function continues(before, block) {
  if (before.columns !== block.columns || before.isDrawn !== block.isDrawn) return false;
  if (block.page !== (before.endPage ?? before.page) + 1) return false;
  if (isTitledAnew(before, block)) return false;
  const a = before.lastBox || before.box;
  const b = block.box;
  if (Math.abs(a[0] - b[0]) > 12 || Math.abs(a[2] - b[2]) > 12) return false;
  const placesOf = ({ cells }) =>
    Array.from({ length: before.columns }, (_, column) =>
      leastOf(cells.filter(cell => cell.column === column && cell.box).map(({ box }) => box[0]))
    );
  if (!block.isDrawn) return true;
  const [x, y] = [placesOf(before), placesOf(block)];
  return x.every(
    (value, at) => !Number.isFinite(value) || !Number.isFinite(y[at]) || Math.abs(value - y[at]) < 8
  );
}

/** Whether a table without a head stands at the top of the next column, with the columns of the last one. */
function continuesBeside(before, block) {
  if (before.columns !== block.columns || !before.isDrawn || !block.isDrawn) return false;
  if (block.page !== (before.endPage ?? before.page)) return false;
  const a = before.lastBox || before.box;
  const b = block.box;
  const away = b[0] - a[0];
  if (b[0] < a[2] - 2 || b[3] < a[3] || Math.abs(b[2] - a[2] - away) > 4) return false;
  const placesOf = ({ cells }) =>
    Array.from({ length: before.columns }, (_, column) =>
      leastOf(cells.filter(cell => cell.column === column && cell.box).map(({ box }) => box[0]))
    );
  const [x, y] = [placesOf(before), placesOf(block)];
  return x.every((value, at) => Math.abs(y[at] - value - away) < 4);
}

/** Whether the mark of an entry can follow another one. */
function follows(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.value === undefined || b.value === undefined) return true;
  return b.value === a.value + 1 || b.value === a.value;
}

/** `i.` above `ii.` is the number one and not a letter, as `v.` is below `iv.`. */
function readRomans(blocks) {
  const marked = blocks.filter(({ kind, mark }) => kind === 'text' && mark);
  const bare = ({ mark }) => mark.mark.replace(/\W/g, '').toLowerCase();
  const isRoman = (block, number) => block?.mark.kind === 'roman' && bare(block) === number;
  marked.forEach((block, at) => {
    if (block.mark.kind !== 'letter' && block.mark.kind !== 'capital') return;
    const [before, after] = [marked[at - 1], marked[at + 1]];
    const isOne =
      (bare(block) === 'i' && isRoman(after, 'ii')) ||
      (bare(block) === 'v' && isRoman(before, 'iv')) ||
      (bare(block) === 'x' && isRoman(before, 'ix'));
    if (isOne) block.mark = { ...block.mark, kind: 'roman', value: undefined };
  });
}

/**
 * Runs of marked texts as lists.
 *
 * @returns {Object[]} The blocks, with `{ kind: 'list', items: [{ block, more: [] }] }` in place of the entries.
 */
export function gatherLists(blocks) {
  readRomans(blocks);
  const result = [];
  let open = [];
  const close = () => {
    open = [];
  };
  blocks.forEach((block, index) => {
    const isEntry =
      block.kind === 'text' &&
      block.mark &&
      block.mark.kind !== 'form' &&
      !block.level &&
      !block.isNote &&
      !block.isEntry &&
      !block.isCaption &&
      isListed(blocks, index, open);
    if (isEntry) {
      const place = block.mark.u0 - (block.column?.u0 ?? 0);
      const item = { block, more: [] };
      // Below the entry before it; in the next column or on the next page only the indent counts.
      const samePage =
        open.length && last(open).page === block.page && block.lines[0].base < last(open).base;
      // The next number of an outer list goes on there, wherever the inner one stands.
      const next = open.findLastIndex(
        ({ mark, u0, page }) =>
          isNext(mark, block.mark) &&
          (page !== block.page || Math.abs(u0 - block.mark.u0) < 3 * block.lines[0].size)
      );
      const isOuter = next >= 0 && next < open.length - 1;
      if (isOuter) open.length = next + 1;
      while (open.length && !isOuter) {
        const list = last(open);
        const isSame = follows(list.mark, block.mark);
        const shift = samePage ? block.mark.u0 - list.u0 : place - list.place;
        const { size } = block.lines[0];
        if (Math.abs(shift) < 0.7 * size && (isSame || list.mark.kind === block.mark.kind)) break;
        if (isSame && !samePage && Math.abs(shift) < 3 * size) break;
        if (shift > 0.5 * size) {
          // Deeper than the entry before it.
          const inner = {
            kind: 'list',
            items: [],
            page: block.page,
            mark: block.mark,
            u0: block.mark.u0,
            place
          };
          last(list.items).more.push(inner);
          open.push(inner);
          break;
        }
        if (open.length === 1 && Math.abs(shift) < 0.7 * size) {
          open.pop();
          break;
        }
        open.pop();
      }
      if (!open.length) {
        const list = {
          kind: 'list',
          items: [],
          page: block.page,
          mark: block.mark,
          u0: block.mark.u0,
          place
        };
        result.push(list);
        open.push(list);
      }
      const list = last(open);
      list.items.push(item);
      list.mark = block.mark;
      list.u0 = block.mark.u0;
      list.place = place;
      list.page = last(block.lines).page;
      list.base = last(block.lines).base;
      return;
    }
    if (open.length && belongs(block, open, blocks[index + 1])) {
      last(last(open).items).more.push(block);
      return;
    }
    if (block.isNote || (block.kind === 'figure' && block.isSmall)) {
      result.push(block);
      return;
    }
    const host = open.findLastIndex(list => isWithin(blocks, index, list));
    if (host >= 0) {
      open.length = host + 1;
      last(open[host].items).more.push(block);
      return;
    }
    close();
    result.push(block);
  });
  return result;
}

const isNext = (a, b) => a.kind === b.kind && a.value !== undefined && b.value === a.value + 1;

/** Whether something set in from the sign of an entry stands between it and the next entry. */
function isWithin(blocks, index, list) {
  const block = blocks[index];
  const isText = block.kind === 'text';
  if (!isText && !['figure', 'table'].includes(block.kind)) return false;
  if (block.level || block.isCaption || block.isAskew || block.isTurned || block.isEntry) {
    return false;
  }
  if (block.page !== list.page) return false;
  const size = isText ? block.lines[0].size : 10;
  const left = isText ? leastOf(block.lines.map(({ u0 }) => u0)) : block.box[0];
  if (left < list.u0 + 0.6 * size) return false;
  const top = isText ? block.lines[0].base : block.box[3];
  if (top > list.base + size) return false;
  for (const other of blocks.slice(index + 1, index + 12)) {
    if (other.level || other.page !== block.page) return false;
    if (other.kind !== 'text' || !other.mark || !isNext(list.mark, other.mark)) continue;
    return Math.abs(other.mark.u0 - list.u0) < 0.7 * size;
  }
  return false;
}

/** A text below an entry that starts where the text of the entry starts. */
function belongs(block, open, next) {
  if (block.kind !== 'text' || block.level || block.isNote || block.isCaption || block.isAskew)
    return false;
  const list = last(open);
  const { block: entry } = last(list.items);
  const line = last(entry.lines);
  const [first] = block.lines;
  if (first.page !== line.page || first.base > line.base) return false;
  const near = Math.abs(first.u0 - entry.mark.textAt) < 0.6 * first.size;
  const isIndented = entry.mark.textAt - entry.mark.u0 > 0.6 * first.size;
  const isClose = line.base - first.base < 3 * first.size || Boolean(next?.mark);
  return near && isIndented && isClose && Math.abs(first.size / line.size - 1) < 0.1;
}

function isListed(blocks, index, open) {
  const { mark } = blocks[index];
  if (['roman', 'letter', 'capital', 'number'].includes(mark.kind) || mark.isDash) {
    if (open.some(list => follows(list.mark, mark))) return true;
    for (let at = index + 1; at < Math.min(blocks.length, index + 12); at += 1) {
      const other = blocks[at];
      if (other.kind !== 'text' || other.level) {
        if (other.level) return false;
        continue;
      }
      if (other.mark && follows(mark, other.mark) && other.mark.value !== mark.value) return true;
      if (other.mark && mark.value === undefined && follows(mark, other.mark)) return true;
    }
    // A sign alone, with its text set apart, is still an entry.
    return (
      Boolean(mark.isDash) &&
      mark.kind !== 'o' &&
      mark.textAt - mark.u0 > 0.9 * blocks[index].lines[0].size
    );
  }
  return true;
}

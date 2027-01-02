// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The nodes of the plan: which part of the file each one draws.
 *
 * @module services/documents/accessibility/engine/structure/nodes
 */
import { around } from '../boxes.js';
import { isBold, last, median, mostOf } from './glyphs.js';
import { wordsOfMark } from './cellMarks.js';
import { wordsOfTick } from './tickBoxes.js';
import { entryOf } from './flow.js';
import { textOf } from './headings.js';
import { ownLanguage } from './language.js';
import { UNIT } from './tableNames.js';
import { isNumeric } from './textTable.js';

const isSameTarget = (a, b) =>
  Boolean(a.target || a.uri) && (a.target || a.uri) === (b.target || b.uri);
const DOTS = /[.·…_]/;
/** `2008 (%)`, `2015 in T€`: a year with its unit names a column and is no value. */
const YEAR_IN = /^(?:19|20)\d\d\s(?:\([^)\d]{1,12}\)|in\s\D{1,12})$/;
/** What has digits but is no value: a year, a day, a school year, a range, a paragraph of a law. */
const DATE = new RegExp(
  [
    '(?:\\d{1,2}\\.){0,2}\\s?(?:19|20)\\d\\d\\*?',
    '1[5-9]\\d\\d',
    '(?:19|20)\\d\\d\\s?[/–-]\\s?(?:20)?\\d\\d',
    '\\d\\d/\\d\\d',
    '\\d{1,3}\\s?[–-]\\s?<?\\s?\\d{1,3}',
    '§+\\s?\\d+\\s?[a-z]?'
  ]
    .map(form => `^(?:${form})$`)
    .join('|')
);
/** The sign of an entry, alone in its cell. */
const MARK = /^\(?(?:\d{1,3}|[a-z])[.)]$/i;

/** Makes nodes and remembers which characters they own. */
export function nodeMaker(states, language) {
  let id = 0;
  const owned = [];

  const node = (role, rest = {}) => {
    id += 1;
    return { id, role, ...rest };
  };

  /** A node with letters of its own. */
  const drawing = (role, parts, rest = {}) => {
    const own = node(role, rest);
    owned.push({ node: own, parts });
    return own;
  };

  /** Lines cut into plain text, links and form fields. */
  function piecesOf(lines, from = 0, isDropped = () => false, isOneLink = false) {
    const pieces = [];
    let count = 0;
    for (const line of lines) {
      const { page } = line;
      for (const glyph of line.glyphs) {
        if (!glyph.isSpace) count += 1;
        if (count <= from || isDropped(glyph)) continue;
        const { form, link } = glyph;
        const key = form || link || null;
        const before = last(pieces);
        if (glyph.isSpace && before) before.glyphs.push({ glyph, page });
        else if (before && before.key === key && !form) before.glyphs.push({ glyph, page });
        else if (before && link && before.link && (isOneLink || isSameTarget(before.link, link))) {
          before.links.add(link);
          before.glyphs.push({ glyph, page });
          before.key = key;
        } else {
          pieces.push({
            key,
            form,
            link,
            links: new Set(link ? [link] : []),
            glyphs: [{ glyph, page }]
          });
        }
      }
    }
    return pieces;
  }

  const textIn = glyphs =>
    glyphs
      .map(({ glyph }) => (glyph.isSpace ? '' : `${glyph.isWord ? ' ' : ''}${glyph.char}`))
      .join('')
      .trim();

  /** Letters set apart are heard one by one: their words are said instead. */
  const saidOf = (glyphs, text = textIn(glyphs)) =>
    glyphs.some(({ glyph }) => glyph.isTracked) ? { actualText: text } : {};

  function pieceNode(piece, role = 'Span') {
    const { form, links, glyphs } = piece;
    const [{ page }] = glyphs;
    if (form) {
      usedAnnotations.add(form);
      return formNode(form, page);
    }
    if (links.size) {
      const own = drawing('Link', glyphs, { text: textIn(glyphs), ...saidOf(glyphs) });
      own.content = [];
      for (const link of links) {
        if (usedAnnotations.has(link)) continue;
        usedAnnotations.add(link);
        own.content.push({
          page: glyphs.find(({ glyph }) => glyph.link === link)?.page ?? page,
          annotation: link.index
        });
      }
      return own;
    }
    return drawing(role, glyphs, { text: textIn(glyphs), ...saidOf(glyphs) });
  }
  const usedAnnotations = new Set();

  const formNode = (form, page) => {
    if (form.tick) {
      const words = wordsOfTick(form.tick, language);
      const keys = form.tick.shapes.map(({ key }) => key);
      return node('Span', {
        text: words,
        actualText: `${words} `,
        content: [{ page, keys }],
        isSign: true
      });
    }
    return node('Form', {
      ...(form.label ? { label: form.label } : {}),
      content: [{ page, annotation: form.index }]
    });
  };

  /** A node of some lines, with links and fields as children. */
  function textNode(role, lines, { from = 0, rest = {}, isDropped, isOneLink } = {}) {
    const pieces = piecesOf(lines, from, isDropped, isOneLink).filter(
      ({ glyphs, form }) => form || glyphs.some(({ glyph }) => !glyph.isSpace)
    );
    const text =
      from || isDropped ? pieces.map(({ glyphs }) => textIn(glyphs)).join(' ') : textOf(lines);
    const own = { text: text.replace(/\uFFFC/g, '').trim(), ...rest };
    const lang = role === 'Lbl' ? null : ownLanguage(own.text, language);
    if (lang) own.lang = lang;
    if (pieces.length === 1 && !pieces[0].form && !pieces[0].link) {
      return drawing(role, pieces[0].glyphs, { ...own, ...saidOf(pieces[0].glyphs, own.text) });
    }
    const result = node(role, own);
    result.children = pieces.map(piece => pieceNode(piece));
    return result;
  }

  const boxOf = lines => {
    const { page } = lines[0];
    return around(
      lines.filter(line => line.page === page).flatMap(({ drawn }) => drawn.map(({ box }) => box))
    ).map(value => Math.round(value * 100) / 100);
  };

  function textBlock(block, role = 'P') {
    const { lines } = block;
    const rest = { box: boxOf(lines) };
    if (block.level) return textNode(`H${block.level}`, lines, { rest });
    if (block.isCaption) return textNode('Caption', lines, { rest });
    if (block.isNote && block.noteMark) {
      const own = node('Note', { text: textOf(lines), ...rest });
      own.children = [
        markNode(lines, block.noteMark),
        textNode('P', lines, { from: block.noteMark })
      ];
      return own;
    }
    return textNode(role, lines, { rest });
  }

  /** The first letters of a text, the sign of an entry or a note. */
  function markNode(lines, count) {
    const [line] = lines;
    let seen = 0;
    const glyphs = [];
    for (const glyph of line.glyphs) {
      if (!glyph.isSpace) seen += 1;
      if (seen > count) break;
      glyphs.push({ glyph, page: line.page });
    }
    return drawing('Lbl', glyphs, { text: textIn(glyphs) });
  }

  function listNode({ items, mark }) {
    const list = node('L', { numbering: numberingOf(mark), children: [] });
    for (const { block, more } of items) {
      const entry = node('LI', {
        children: block.mark.count ? [markNode(block.lines, block.mark.count)] : []
      });
      const body = { from: block.mark.count };
      if (!more.length) entry.children.push(textNode('LBody', block.lines, body));
      else {
        entry.children.push(
          node('LBody', {
            children: [textNode('P', block.lines, body), ...more.map(inner => blockNode(inner))]
          })
        );
      }
      list.children.push(entry);
    }
    const boxed = items
      .map(({ block }) => block)
      .filter(({ page }) => page === items[0].block.page);
    list.box = around(boxed.map(({ lines }) => boxOf(lines)));
    return list;
  }

  function contentsNode(blocks) {
    const contents = node('TOC', { children: [] });
    for (const { lines } of blocks) {
      const dropped = new Set();
      for (const line of lines) {
        if (!entryOf(line, false)) continue;
        // The dots between title and page are for the eye.
        const { drawn } = line;
        let run = [];
        for (const glyph of [...drawn, { char: '' }]) {
          if (DOTS.test(glyph.char)) run.push(glyph);
          else {
            if (run.length >= 3) for (const dot of run) dropped.add(dot);
            run = [];
          }
        }
      }
      for (const [no, { drawn }] of lines.entries()) {
        drawn.forEach((glyph, at) => {
          if (dropped.has(glyph)) glyph.isExtra = true;
          else if (at > 0 && dropped.has(drawn[at - 1])) glyph.isWord = true;
          else if (at > 0 && glyph.u0 - drawn[at - 1].u1 > 0.5 * glyph.size) glyph.isWord = true;
          else if (at === 0 && no > 0 && !/-$/.test(lines[no - 1].text)) glyph.isWord = true;
        });
      }
      contents.children.push(
        textNode('TOCI', lines, {
          rest: { box: boxOf(lines) },
          isDropped: glyph => dropped.has(glyph),
          isOneLink: true
        })
      );
    }
    return contents;
  }

  function figureNode(block) {
    const { page, pageBox, shapes, glyphs = [], links = [], isPicture, outlined, mark } = block;
    // The labels of a drawing stand all over it: the next one begins with a word of its own.
    const isApart = ({ base, u0, u1, size }, before = { base, u0, u1 }) =>
      Math.abs(base - before.base) > 0.5 * size || Math.max(u0 - before.u1, before.u0 - u1) > size;
    const words = glyphs.map((glyph, at) => ({
      glyph: isApart(glyph, glyphs[at - 1]) ? { ...glyph, isWord: true } : glyph
    }));
    const text = textIn(words);
    const own = drawing(
      'Figure',
      glyphs.map(glyph => ({ glyph, page })),
      {
        alt: mark ? wordsOfMark(mark, language) : '',
        box: pageBox || around(shapes.map(shape => shape.pageBox)),
        isPicture,
        ...(outlined ? { isOutlined: true } : {}),
        ...(text ? { text } : {})
      }
    );
    own.content = [{ page, keys: [...new Set(shapes.map(({ key }) => key).filter(Boolean))] }];
    if (!links.length) return own;
    for (const link of links) usedAnnotations.add(link);
    return node('Link', {
      text,
      children: [own],
      content: links.map(link => ({ page, annotation: link.index }))
    });
  }

  function tableNode(table) {
    const { cells, rows, columns } = table;
    const head = headOf(table);
    const isGroup = groupLinesOf(table, head.rows);
    const isAgain = headsBelow(table, head.rows);
    // The name of the first group right below the names of the columns is no part of the head.
    if (
      head.rows > 1 &&
      [...isGroup].some(({ row, colSpan }) => row === head.rows - 1 && colSpan >= columns)
    ) {
      head.rows -= 1;
    }
    const table_ = node('Table', { box: table.pageBox, children: [] });
    const groups = [];
    const taken = new Set();
    const byRow = new Map();
    for (const cell of cells) {
      if (!byRow.has(cell.row)) byRow.set(cell.row, []);
      byRow.get(cell.row).push(cell);
    }
    for (let row = 0; row < rows; row += 1) {
      const line = node('TR', { children: [] });
      const own = byRow.get(row) || [];
      for (let column = 0; column < columns; column += 1) {
        if (taken.has(`${row}/${column}`)) continue;
        const cell = own.find(other => other.column === column) || {
          row,
          column,
          rowSpan: 1,
          colSpan: 1,
          blocks: []
        };
        // A cell reaches no further than the table and the next cell.
        const rowSpan = Math.min(cell.rowSpan, rows - row);
        const colSpan = Math.min(cell.colSpan, columns - column);
        for (let y = 0; y < rowSpan; y += 1) {
          for (let x = 0; x < colSpan; x += 1) taken.add(`${row + y}/${column + x}`);
        }
        const isName = isGroup.has(cell) || Boolean(cell.isName);
        const isHead = (row < head.rows && !isName) || (isAgain.has(row) && cell.blocks.length > 0);
        const isRowHead = isName || (!isHead && column < head.columns && cell.blocks.length > 0);
        line.children.push(
          cellNode(cell, {
            role: isHead || isRowHead ? 'TH' : 'TD',
            ...(isHead ? { scope: 'Column' } : isRowHead ? { scope: 'Row' } : {}),
            ...(rowSpan > 1 ? { rowSpan } : {}),
            ...(colSpan > 1 ? { colSpan } : {})
          })
        );
      }
      const isHead = row < head.rows;
      const isName = own.some(cell => isGroup.has(cell) || cell.isName);
      const before = groups.at(-1);
      // Names under each other, as of a group and its first part, begin one group.
      if (before?.isHead !== isHead || (isName && !before.isName))
        groups.push({ isHead, lines: [] });
      last(groups).lines.push(line);
      last(groups).isName = isName;
    }
    table_.children = groups.map(({ isHead, lines }) =>
      node(isHead ? 'THead' : 'TBody', { children: lines })
    );
    return table_;
  }

  function cellNode({ blocks }, { role, ...rest }) {
    if (!blocks.length) return node(role, rest);
    if (blocks.length === 1 && blocks[0].kind === 'text') {
      return textNode(role, blocks[0].lines, { rest });
    }
    return node(role, { ...rest, children: blocks.map(block => blockNode(block)) });
  }

  function blockNode(block) {
    switch (block.kind) {
      case 'list':
        return listNode(block);
      case 'table':
        return tableNode(block);
      case 'figure':
        return figureNode(block);
      case 'form':
        usedAnnotations.add(block.form);
        return formNode(block.form, block.page);
      case 'link':
        usedAnnotations.add(block.link);
        return node('Link', {
          text: '',
          content: [{ page: block.page, annotation: block.link.index }]
        });
      case 'contents':
        return contentsNode(block.blocks);
      default:
        return textBlock(block);
    }
  }

  return { blockNode, node, usedAnnotations, finish: () => addContent(owned, states) };
}

const numberingOf = ({ kind, mark }) => {
  if (kind === 'number') return 'Decimal';
  if (kind === 'letter') return 'LowerAlpha';
  if (kind === 'capital') return 'UpperAlpha';
  if (kind === 'roman') return mark === mark.toUpperCase() ? 'UpperRoman' : 'LowerRoman';
  if (/[○◦o]/.test(kind)) return 'Circle';
  if (/[■□▪▫◾◽\uF0A7]/.test(kind)) return 'Square';
  return 'Disc';
};

const WEEKDAY =
  /^(?:mo|di|mi|do|fr|sa|so|mon|tue|wed|thu|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\.?$/i;
const CARRIED = /^\(?(?:fortsetzung|continued|übertrag|summe|gesamt|insgesamt|total)\b/iu;

/**
 * The cells that name the rows below them, over the whole width: `Men` above the ages of men.
 *
 * They are `TH` with the scope `Row`, each at the start of a `TBody` of its own. PDF has no scope
 * for a group of rows, as HTML has. With `Column` or `Both` a screen reader says the name with
 * every later cell of the table, also in the next groups and on the next pages. With `Row` it is
 * read once, where it stands, and ends with its `TBody`. `Headers` at each cell would be exact,
 * but the name would be said again with every value. PDF/UA and veraPDF accept all of them.
 */
function groupLinesOf({ cells, rows, columns }, head) {
  const names = new Set();
  if (columns < 3) return names;
  const byRow = new Map();
  for (const cell of cells) {
    if (!cell.blocks.length) continue;
    if (!byRow.has(cell.row)) byRow.set(cell.row, []);
    byRow.get(cell.row).push(cell);
  }
  const isName = at => {
    const [cell, ...more] = byRow.get(at) || [];
    if (!cell || more.length || cell.rowSpan > 1) return false;
    // Beside a name that reaches down from the row above, the line is one column less wide.
    if (cell.colSpan < columns - (at < head ? 1 : 0)) return false;
    if (!cell.blocks.every(({ kind, lines }) => kind === 'text' && lines)) return false;
    const text = textOf(cell.blocks.flatMap(({ lines }) => lines));
    const isSentence = text.length > 60 && /[.!?;]$/.test(text);
    return (
      /\p{L}{2}|^(?:19|20)\d\d$/u.test(text) &&
      text.length < 160 &&
      !isSentence &&
      !CARRIED.test(text) &&
      !UNIT.test(text) &&
      !/^in (?:Mrd|Mio|Tsd|T€|TEUR|€|EUR|Euro|%|Prozent|1[. ]?000)/u.test(text) &&
      !/^(?:[*†]+|\d{1,2}|\p{L})\)/u.test(text)
    );
  };
  // A name needs rows below it.
  let hasRows = false;
  for (let at = rows - 1; at >= 0; at -= 1) {
    const own = byRow.get(at) || [];
    if (own.length > 1) hasRows = true;
    // In the head it is one of a group only when the next groups have such a line, too.
    else if (hasRows && isName(at) && (at >= head || names.size)) names.add(own[0]);
  }
  return names;
}

/**
 * Rows further down that name the columns anew for the rows below them: `Tyres | Price each` in
 * bold letters, or `Single tickets | 90 minutes | 120 minutes` a second time for another ticket.
 */
function headsBelow({ cells, rows, columns }, head) {
  const again = new Set();
  if (!head || columns < 2) return again;
  const byRow = Array.from({ length: rows }, () => []);
  for (const cell of cells) if (cell.blocks.length) byRow[cell.row].push(cell);
  const linesOf = cell => cell.blocks.flatMap(({ lines = [] }) => lines);
  const textIn = cell => textOf(linesOf(cell)).trim();
  const isStrong = own => own.every(cell => linesOf(cell).length && linesOf(cell).every(isBold));
  const body = byRow.slice(head).filter(({ length }) => length > 1);
  if (body.filter(isStrong).length > 0.34 * body.length) return again;
  const named = byRow.slice(0, head).flat();
  const isNamed = cell =>
    named.some(other => other.column === cell.column && textIn(other) === textIn(cell));
  for (let row = head + 1; row < rows - 1; row += 1) {
    const own = byRow[row];
    const values = own.filter(({ column }) => column > 0);
    // Every name but the first one is said in the head as well, and none is a value.
    if (
      own.length === columns &&
      own.every(({ rowSpan, colSpan }) => rowSpan === 1 && colSpan === 1) &&
      isStrong(own) &&
      values.every(cell => /\p{L}{3}/u.test(textIn(cell)) && isNamed(cell)) &&
      !isStrong(byRow[row + 1])
    )
      again.add(row);
  }
  return again;
}

/** How many rows and columns of a table name the others. */
export function headOf({
  cells,
  rows,
  columns,
  headRows = 0,
  headColumns = null,
  isHeadless = false
}) {
  const linesOf = cell => cell.blocks.flatMap(({ lines = [] }) => lines);
  const texts = new Map();
  // A field to fill in says nothing.
  const textIn = cell => {
    if (!texts.has(cell))
      texts.set(
        cell,
        textOf(linesOf(cell))
          .replace(/\uFFFC/g, '')
          .trim()
      );
    return texts.get(cell);
  };
  const isStrong = own => {
    const lines = own.flatMap(linesOf);
    return lines.length > 0 && lines.every(isBold);
  };
  const byRow = new Map();
  for (const cell of cells) {
    if (!byRow.has(cell.row)) byRow.set(cell.row, []);
    byRow.get(cell.row).push(cell);
  }
  const row = at => byRow.get(at) || [];
  const column = at => cells.filter(cell => cell.column === at && cell.colSpan === 1);
  const first = row(0);
  const filled = first.filter(cell => textIn(cell));
  const rest = cells.filter(cell => cell.row > 0);
  // An answer somebody has ticked is no name of a column.
  const isTicked = linesOf({ blocks: first.flatMap(({ blocks }) => blocks) }).some(
    ({ drawn = [] }) => drawn.some(({ form }) => form?.tick && !form.tick.isBlackened)
  );
  const numbers = first.filter(cell => isNumeric(textIn(cell)) && !DATE.test(textIn(cell))).length;
  // A calendar: the days of the week name its columns, and the first day of a week no row.
  const days = first.filter(cell => WEEKDAY.test(textIn(cell))).length;
  if (days > 4 && days >= filled.length - 1)
    return { rows: 1, columns: WEEKDAY.test(textIn(first[0])) ? 0 : 1 };
  const isBoldRest = isStrong(rest);
  let head = 0;
  const reach = mostOf([
    1,
    ...first.filter(({ colSpan }) => colSpan < columns).map(({ rowSpan }) => rowSpan)
  ]);
  // Every head starts in bold letters, with a hint in small ones below; no other row does.
  const startsStrong = own => {
    const starts = own.filter(cell => linesOf(cell).length);
    return starts.length > 1 && starts.every(cell => isBold(linesOf(cell)[0]));
  };
  const isHinted =
    startsStrong(first) &&
    filled.length >= Math.min(columns, 2) &&
    Array.from({ length: rows - 1 }, (_, at) => row(at + 1)).every(own => !startsStrong(own));
  if ((isStrong(first) || isHinted) && !isBoldRest && filled.length) {
    head = reach;
    while (
      head < Math.min(rows - 1, 4) &&
      isStrong(row(head)) &&
      row(head).filter(cell => textIn(cell)).length > 1
    ) {
      head += 1;
    }
  }
  // Rows above the first numbers, when nearly all rows below have some: heads in plain letters.
  const isData = cell =>
    isNumeric(textIn(cell)) && !DATE.test(textIn(cell)) && !YEAR_IN.test(textIn(cell));
  const hasData = at => {
    const filled = row(at).filter(cell => cell.column > 0 && textIn(cell));
    // `x` and `–` stand where a value cannot be. They say nothing about the row, unless it has
    // nothing else.
    const own = filled.filter(cell => !/^[xX.…–—-]$/.test(textIn(cell)));
    if (filled.length && !own.length) return true;
    return own.length > 0 && own.filter(isData).length >= 0.5 * own.length;
  };
  if (!head && rows > 4) {
    let start = 0;
    while (start < Math.min(4, rows) && !hasData(start)) start += 1;
    const below = Array.from({ length: rows - start }, (_, at) => start + at);
    const isRead = start > 0 && start < 4 && below.filter(hasData).length >= 0.8 * below.length;
    // One text over the whole width is a title, and it does not name a column.
    const filledIn = at => row(at).filter(cell => textIn(cell)).length;
    // A name can go on in the row below it, where others have ended: `Balance` over `of births`.
    const isRest = at => at > 0 && row(at).every(cell => cell.column > 0 || !textIn(cell));
    const names = isRest(start - 1)
      ? Math.max(filledIn(start - 1), filledIn(start - 2))
      : filledIn(start - 1);
    if (isRead && names >= 0.6 * columns) head = start;
  }
  // Bold sums, or a first row in bold letters, are values and no names of columns.
  const isValues = at => {
    const own = row(at).filter(cell => cell.column > 0 && textIn(cell));
    const data = own.filter(isData).map(textIn);
    const values = data.map(text => Number(text.replace(/\D/g, '')));
    // `0`, `1`, `2` or `0 - 5`, `6 - 10` name columns.
    const isScale =
      data.every(text => text.length < 4 || /\d\s?[-–]\s?\d/.test(text)) &&
      values.every((value, no) => !no || value > values[no - 1]);
    return data.length > 0 && data.length >= 0.5 * own.length && !(data.length > 1 && isScale);
  };
  for (let at = 0; at < head; at += 1) if (isValues(at)) head = at;
  head = Math.max(head, headRows);
  // A row with one text beside empty cells names the rows below it, not the columns.
  const isGroupRow = at => {
    const [own, ...more] = row(at).filter(cell => textIn(cell));
    return Boolean(own) && !more.length && own.column === 0 && columns > 2;
  };
  if (head === 1 && isGroupRow(0) && !first.some(({ colSpan }) => colSpan > 1)) head = 0;
  // One name over the whole width names all that follows, and no column.
  const isOverAll = own => {
    const [name, ...more] = own.filter(cell => textIn(cell));
    return Boolean(name) && !more.length && name.colSpan === columns && columns > 2;
  };
  if (head && Array.from({ length: head }, (_, at) => row(at)).every(isOverAll)) head = 0;
  // `Budget 2024` over the names of all columns: these names are the head.
  const isNamesOfAll = at => {
    const own = row(at).filter(cell => textIn(cell));
    return (
      own.length > 2 &&
      own.length >= 0.7 * columns &&
      own.every(cell => !isData(cell)) &&
      cells.some(cell => cell.row > at && cell.column > 0 && isData(cell)) &&
      !cells.some(cell => cell.row > at && own.some(name => textIn(name) === textIn(cell)))
    );
  };
  if (!head && rows > 3 && isOverAll(first) && isNamesOfAll(1)) head = 2;
  const isTitled = isOverAll(first) && !head;
  // Names below a name for several columns: `2024` over `men`, `women`.
  const isSecond = at =>
    row(at - 1).some(cell => cell.colSpan > 1 && cell.colSpan < columns && textIn(cell)) &&
    row(at).filter(cell => textIn(cell)).length > 1 &&
    row(at).every(cell => !isData(cell) && textIn(cell).length < 40) &&
    cells.some(cell => cell.row > at && cell.column > 0 && isData(cell));
  while (head && head < Math.min(rows - 1, 4) && isSecond(head)) head += 1;
  // `240`, `660` below a name for several columns, and in all rows below only room to write.
  const lastWritten = mostOf(
    cells.filter(cell => cell.column > 0 && textIn(cell)).map(cell => cell.row)
  );
  const isAboveRoom =
    lastWritten > 0 &&
    lastWritten < Math.min(rows - 1, 4) &&
    row(lastWritten - 1).some(cell => cell.colSpan > 1 && cell.colSpan < columns && textIn(cell)) &&
    row(lastWritten).every(cell => cell.colSpan === 1 && textIn(cell).length < 40) &&
    row(lastWritten).filter(cell => cell.column > 0 && textIn(cell)).length > 0.6 * (columns - 1);
  if (isAboveRoom) {
    head = Math.max(head, lastWritten + 1);
    const isEach = cells.every(cell => cell.row < head || cell.column > 0 || textIn(cell));
    if (isEach) return { rows: head, columns: 1 };
  }
  // Units and second names below a head: the first column is part of the head, and no values yet.
  const isCounted = at => {
    const numbers = row(at).flatMap(cell => (textIn(cell) ? [textIn(cell)] : []));
    const values = numbers.map(text => Number(/^\(?(\d{1,2})\)?$/.exec(text)?.[1]));
    return values.length > 2 && values.every((value, no) => !no || value === values[no - 1] + 1);
  };
  const isCovered = at =>
    !cells.some(cell => cell.column === 0 && cell.row === at && textIn(cell)) &&
    row(at)
      .filter(cell => textIn(cell))
      .reduce((sum, cell) => sum + (UNIT.test(textIn(cell)) ? cell.colSpan : 1), 0) >
      0.5 * (columns - 1) &&
    (isCounted(at) ||
      row(at).every(cell => !textIn(cell) || (!isData(cell) && textIn(cell).length < 40)));
  while (head && head < Math.min(rows - 1, 5) && isCovered(head)) head += 1;
  // Names and room to write: nothing here is the head of a column.
  const isToFill =
    first.some(cell => cell.column === 0 && textIn(cell)) &&
    cells.every(cell => cell.column === 0 || !textIn(cell));
  if (isToFill) return { rows: 0, columns: 1 };
  const names = column(0).filter(cell => textIn(cell) && cell.row >= head);
  const others = cells.filter(
    cell => cell.column > 0 && cell.row >= Math.max(1, head) && textIn(cell)
  );
  // A year names its row like a word does.
  const isNamed =
    names.length >= 2 &&
    (names.every(cell => DATE.test(textIn(cell))) ||
      names.filter(cell => isNumeric(textIn(cell))).length <= 0.2 * names.length);
  const isStrongColumn = isNamed && isStrong(names) && !isStrong(others);
  const isLabel = names.filter(cell => /:$/.test(textIn(cell))).length > 0.5 * names.length;
  // Entries `a)`, `b)` with a text and a price: the sign and the text name the row.
  const isMarked =
    columns > 2 &&
    isNamed &&
    [...first.filter(cell => cell.column === 0), ...names].every(cell => MARK.test(textIn(cell))) &&
    column(1).every(cell => /\p{L}{3}/u.test(textIn(cell))) &&
    cells.every(cell => cell.column < 2 || !textIn(cell) || isNumeric(textIn(cell)));
  if (isMarked) return { rows: 0, columns: 2 };
  if (isTicked && !headRows) head = 0;
  if (!head && (isHeadless || isTicked))
    return { rows: 0, columns: headColumns ?? (isNamed ? 1 : 0) };
  if (!head && !isTitled && !isGroupRow(0)) {
    const isOnlyNames = columns === 2 && (isStrongColumn || isLabel);
    // `Room 3` above `Room 7` is one more row, not the name of the column.
    const shapeOf = cell => textIn(cell).replace(/\d+/g, '#');
    // `School Street 6` above `Mill Lane 29` and `Market 11`: an address, as in the rows below.
    const isEntry = text => /\p{L}{3}.*\s\d{1,3}\s?[a-z]?\b/u.test(text) && text.length < 80;
    const isLikeMost = cell => {
      if (!cell.column || !isEntry(textIn(cell))) return false;
      const below = rest.filter(other => other.column === cell.column && textIn(other));
      return (
        below.length > 2 &&
        below.filter(other => isEntry(textIn(other))).length >= 0.75 * below.length
      );
    };
    const isOneMore = filled.some(
      cell =>
        /\p{L}{2}.*\d/u.test(textIn(cell)) &&
        !isData(cell) &&
        (rest.some(other => other.column === cell.column && shapeOf(other) === shapeOf(cell)) ||
          isLikeMost(cell))
    );
    const looksSo =
      filled.length >= 0.7 * first.filter(cell => cell.column > 0 || textIn(cell)).length &&
      numbers <= 0.2 * filled.length &&
      // The corner can hold the whole question that the table answers.
      filled.every(cell => cell.column === 0 || textIn(cell).length < 80);
    // `Goal` beside a sentence on it, as in the rows below: the first of the names, not a head.
    const isFirstName =
      columns === 2 &&
      isNamed &&
      rows > 3 &&
      names.every(cell => textIn(cell).length < 40) &&
      column(0).every(cell => cell.row > 0 || textIn(cell).length < 40) &&
      first.some(cell => cell.column === 1 && textIn(cell).length > 45) &&
      median(others.map(cell => textIn(cell).length)) > 25;
    if (isFirstName) return { rows: 0, columns: 1 };
    // `partly met` comes again below, or a sentence stands over more of them: the first of the rows.
    const isFirstRow =
      columns > 2 &&
      rows > 3 &&
      filled.some(cell => {
        const text = textIn(cell);
        if (!cell.column || cell.colSpan > 1 || !/\p{L}{3}/u.test(text)) return false;
        const below = rest.filter(other => other.column === cell.column && textIn(other));
        const again = below.filter(other => textIn(other) === text);
        const isHeadAgain = other =>
          filled.every(own =>
            row(other.row).some(twin => twin.column === own.column && textIn(twin) === textIn(own))
          );
        if (again.length > 1 && !again.some(isHeadAgain)) return true;
        return text.length > 45 && median(below.map(other => textIn(other).length)) > 35;
      });
    // `Name:`, `First name:` are to be filled in beside or below, each cell for itself.
    const isAsked = filled.every(cell => /:$/.test(textIn(cell)));
    if (looksSo && !isAsked && !isFirstRow && !isOnlyNames && !isOneMore && !isValues(0))
      head = Math.min(reach, rows - 1);
  }
  const numeric = others.filter(cell => isNumeric(textIn(cell))).length;
  const isShort = names.every(cell => textIn(cell).length < 120);
  // Below a head each row starts with something of its own: a size, a day, a name.
  const isOwn =
    head > 0 &&
    columns > 2 &&
    names.length > 2 &&
    names.length >= 0.9 * (rows - head) &&
    names.every(cell => textIn(cell).length < 160) &&
    names.filter(cell => textIn(cell).length < 60).length >= 0.65 * names.length &&
    new Set(names.map(textIn)).size === names.length;
  const hasNames =
    isStrongColumn ||
    isOwn ||
    (isNamed && isLabel) ||
    (isNamed && isShort && numeric >= 0.6 * others.length);
  // Columns below the same head, or below none, tell the rows apart as well: a number and a name.
  let named = headColumns ?? (hasNames ? 1 : 0);
  // `R 12` or `3` with a text and values: the code and the text name the row, also with a sum below.
  const inBody = cell => cell.row >= head && textIn(cell);
  const codes = column(0).filter(inBody);
  const values = cells.filter(cell => cell.column > 1 && inBody(cell));
  const isCoded =
    columns > 2 &&
    codes.length > (head ? 2 : 3) &&
    codes.filter(cell => textIn(cell).length < 12 && !/\p{L}{3}/u.test(textIn(cell))).length >
      0.8 * codes.length &&
    codes.every(cell => !DATE.test(textIn(cell))) &&
    column(1).filter(cell => inBody(cell) && /\p{L}{3}/u.test(textIn(cell))).length >
      0.8 * codes.length &&
    values.filter(isData).length > 0.6 * values.length;
  if (isCoded) return { rows: Math.min(head, rows), columns: 2 };
  if (named && head) {
    const headAt = at =>
      cells.find(
        cell =>
          cell.row < head && cell.column <= at && cell.column + cell.colSpan > at && textIn(cell)
      );
    const corner = headAt(0);
    while (named < Math.min(4, columns - 1)) {
      const own = headAt(named);
      const isOpen = !own || (own === corner && own.colSpan < 0.5 * columns);
      const below = column(named).filter(cell => cell.row >= head && textIn(cell));
      if (!isOpen || !below.length || below.filter(isData).length > 0.5 * below.length) break;
      named += 1;
    }
  }
  return { rows: Math.min(head, rows), columns: named };
}

/**
 * Gives every node the addresses of what it draws. A text object that belongs
 * to one node is named whole, otherwise by the range of its characters.
 */
function addContent(owned, states) {
  const stats = { objects: 0, split: 0, ranges: 0, lost: 0 };
  const owners = states.map(() => new Map());
  const cellsFor = (page, key) => {
    const own = owners[page];
    if (!own.has(key)) own.set(key, new Array(states[page].sizes.get(key) || 0).fill(undefined));
    return own.get(key);
  };
  for (const entry of owned) {
    for (const { glyph, page } of entry.parts) {
      if (glyph.text) cellsFor(page, glyph.text.key)[glyph.at] = entry;
    }
  }
  // Spaces go with the letters before them, and what is not read stays out.
  states.forEach((state, page) => {
    let before = null;
    for (const glyph of state.glyphs) {
      if (!glyph.text) continue;
      const list = cellsFor(page, glyph.text.key);
      if (list[glyph.at] !== undefined) {
        before = { glyph, entry: list[glyph.at] };
        continue;
      }
      if (!glyph.isSpace) {
        list[glyph.at] = null;
        if (!glyph.isRunning && !glyph.isExtra) stats.lost += 1;
        before = { glyph, entry: null };
        continue;
      }
      const isSame = before && before.glyph.text === glyph.text;
      const isNear =
        before &&
        Math.abs(before.glyph.base - glyph.base) < 0.6 * glyph.size &&
        Math.abs(glyph.u0 - before.glyph.u1) < 2 * glyph.size;
      if (before && (isSame || isNear)) {
        list[glyph.at] = before.entry;
        if (before.entry && !isSame) before.entry.parts.push({ glyph, page });
      }
    }
  });
  const runs = new Map();
  const runOf = (page, key, at) => {
    const id = `${page}|${key}`;
    if (!runs.has(id)) {
      const list = owners[page].get(key);
      // What nobody owns goes with what stands before it.
      for (let index = 1; index < list.length; index += 1) {
        if (list[index] === undefined) list[index] = list[index - 1];
      }
      for (let index = list.length - 2; index >= 0; index -= 1) {
        if (list[index] === undefined) list[index] = list[index + 1];
      }
      const found = [];
      list.forEach((entry, index) => {
        const run = last(found);
        if (run && run.entry === entry) run.to = index + 1;
        else found.push({ entry, from: index, to: index + 1 });
      });
      runs.set(id, found);
      if (found.length > 1) stats.split += 1;
    }
    return runs.get(id).find(({ from, to }) => at >= from && at < to);
  };
  for (const entry of owned) {
    const content = [];
    const seen = new Set();
    for (const { glyph, page } of entry.parts) {
      if (!glyph.text) continue;
      const { key } = glyph.text;
      const run = runOf(page, key, glyph.at);
      if (!run || run.entry !== entry || seen.has(run)) continue;
      seen.add(run);
      const isWhole = run.from === 0 && run.to === states[page].sizes.get(key);
      const item = last(content);
      if (!isWhole) {
        stats.ranges += 1;
        content.push({ page, keys: [key], from: run.from, to: run.to });
      } else if (item && item.page === page && item.from === undefined) item.keys.push(key);
      else content.push({ page, keys: [key] });
    }
    entry.node.content = [...content, ...(entry.node.content || [])];
  }
  for (const state of states) stats.objects += state.page.texts.length;
  return stats;
}

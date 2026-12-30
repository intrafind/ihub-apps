// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { entriesOf, fieldOf, textsAround } from './fields.js';

/**
 * A custom GPT written down in one Markdown file: a heading for each field of
 * the editor, often with a block to copy below it.
 *
 * @module shared/switchover/readers/customGpt/headings
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** `{level, title}` of a heading, `# Name` or a line that is only bold, or `null`. */
function headingOf(line) {
  const [, signs, title] = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/.exec(line) ?? [];
  if (signs) return { level: signs.length, title: title.replace(/(?<![ \t#])[ \t]*#*$/, '') };
  const [, bold] = /^ {0,3}\*\*([^*]+)\*\*:?[ \t]*$/.exec(line) ?? [];
  return bold ? { level: 7, title: bold } : null;
}

/**
 * A line that is a heading without a sign for it, such as `INSTRUCTIONS (copy this)`,
 * `=== NAME ===` or `Instructions:`. Without a sign it stands above every other heading.
 */
function plainHeadingOf(line) {
  if (line.length > 90) return null;
  const heading = headingOf(line);
  if (heading && fieldOf(heading.title)) return null;
  const text = (heading?.title ?? line).trim();
  const plain = withoutFrame(text);
  const [, words] =
    /^(?:\d{1,2}[.)][ \t]*)?([^:：()–—|-]{2,40})(?:$|[:：()–—|-])/u.exec(plain) ?? [];
  if (!words || !fieldOf(words)) return null;
  const rest = plain.slice(plain.indexOf(words) + words.length).trim();
  // Only behind the name in brackets or after a dash: `Description: a copy of …` is a text.
  const says = /^[*_]{0,2}[:：]?[ \t]?[([–—-]/.test(rest) && SAYS_COPY.test(rest);
  // `Name: Trips` is a field on one line, and no heading.
  if (!says && !/^[:：]?$/.test(rest)) return null;
  const isLoud = /\p{Lu}{4}/u.test(words) && !/\p{Ll}/u.test(words);
  if (!says && !isLoud && plain === text && rest === '') return null;
  return { level: heading?.level ?? 0, title: words.trim(), isLoud };
}

const FRAME = new Set('=~*#_[]<>-─━═ \t');
/** `=== NAME ===` without what stands around it. */
function withoutFrame(text) {
  let from = 0;
  let to = text.length;
  while (from < to && FRAME.has(text[from])) from += 1;
  while (to > from && FRAME.has(text[to - 1])) to -= 1;
  return text.slice(from, to);
}

/** What people write behind the name of a field that others should copy. */
export const SAYS_COPY =
  /(?<![\p{L}\d])(?:copy|paste|kopier\p{L}*|einfügen|copiar|copie[rz]?|colar|cole|pegar|copia|incolla)(?![\p{L}\d])/iu;

/** The lines of a text with the heading each one is, outside of blocks. */
function linesOf(text, readHeading = headingOf) {
  let fence = '';
  return text.split(/\r?\n/).map(line => {
    const mark = FENCE.exec(line)?.[1] ?? '';
    if (fence) {
      if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = '';
      return { line, heading: null };
    }
    if (mark) fence = mark;
    return { line, heading: mark ? null : readHeading(line) };
  });
}

/** `Name: Travel desk`, also in bold: a field on one line. */
function fieldLine(line) {
  const [, key, value] =
    /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?([\p{L} ]{2,30})(?:\*\*)?:(?:\*\*)?[ \t]*(\S.*)$/u.exec(line) ??
    [];
  const field = key && fieldOf(key);
  return field ? { field, value: value.trim() } : null;
}

/** The only block of a section and the text around it. Several blocks are the text itself. */
function blockOf(lines) {
  const blocks = [];
  let open = null;
  lines.forEach((line, at) => {
    const mark = FENCE.exec(line)?.[1];
    if (open) {
      const { fence } = open;
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) {
        blocks.push({ from: open.at, to: at });
        open = null;
      }
    } else if (mark) open = { fence: mark, at };
  });
  if (open || blocks.length === 0) return { blocks: [], around: '' };
  const isInside = at => blocks.some(({ from, to }) => at >= from && at <= to);
  return {
    blocks: blocks.map(({ from, to }) => lines.slice(from + 1, to).join('\n')),
    around: lines
      .filter((_line, at) => !isInside(at))
      .join('\n')
      .trim()
  };
}

/**
 * The entries of a list and the texts around them. Blocks to copy in front of
 * any list hold the entries, one each or all in one; a list below is about them.
 */
export function listOf(text, field) {
  const lines = text.split(/\r?\n/);
  const { blocks, around } = blockOf(lines);
  const [sign, fence] = [/^[ \t]*(?:[-*+•]|\d{1,3}[.)])[ \t]/, FENCE].map(pattern =>
    lines.findIndex(line => pattern.test(line))
  );
  if (blocks.length === 0 || (sign >= 0 && sign < fence)) {
    return { entries: entriesOf(text), around: textsAround(text) };
  }
  const inside = blocks.join('\n');
  const isEach =
    field === 'starters' &&
    blocks.length > 1 &&
    !/^[ \t]*(?:[-*+•]|\d{1,3}[.)])[ \t]/m.test(inside);
  return {
    entries: isEach
      ? blocks.flatMap(block => (block.trim().includes('\n') ? block.trim() : entriesOf(block)))
      : entriesOf(inside),
    around: [...textsAround(inside), ...around.split(/\r?\n/).filter(line => line.trim())]
  };
}

/** The fields of a GPT a text has a heading or a line of its own for. */
export function fieldsNamed(text) {
  const named = linesOf(text).map(({ line, heading }) =>
    heading ? fieldOf(heading.title) : fieldLine(line)?.field
  );
  return [...new Set(named.filter(Boolean))];
}

/**
 * A file of lines such as `Display name: Trips` as fields, or `null` when it
 * has not at least two of them, the wanted one among them.
 */
export function readFieldLines(text, wanted) {
  const root = {};
  const rest = [];
  for (const line of text.split(/\r?\n/)) {
    const stated = fieldLine(line);
    if (stated && !Object.hasOwn(root, stated.field)) root[stated.field] = stated.value;
    else if (line.trim()) rest.push(line);
  }
  if (!Object.hasOwn(root, wanted) || Object.keys(root).length < 2) return null;
  return rest.length > 0 ? { ...root, '(text)': rest.join('\n') } : root;
}

/**
 * The file as fields. Every text in it stands in one of them: what belongs to
 * no field keeps its heading as its name.
 *
 * @param {string} [wanted] - The field the text has to have.
 * @returns {{root: object, title: string}|null} `null` when the headings are not
 *   those of a GPT. `title` is the first heading when it is no field.
 */
export function readHeadings(text, wanted = 'instructions') {
  return (
    readForm(linesOf(text), wanted) ??
    // Only when the signs for headings say nothing: they can stand in the instructions.
    readForm(
      linesOf(text, line => plainHeadingOf(line) ?? headingOf(line)),
      wanted
    )
  );
}

/** Bold words or a plain line, not a heading with a sign for it. */
const isLabel = ({ level }) => level === 0 || level === 7;

/**
 * The headings without those that are part of the instructions. A field ends them
 * only once, in the form their own heading has. A label that is no field does not
 * end them, nor does a label that would cut most of the file off.
 */
function withoutContent(headings, main, lines) {
  /** The length of the text in front of each line. */
  const upTo = [0];
  for (const { line } of lines) upTo.push(upTo.at(-1) + line.trim().length);
  const taken = new Set();
  const isNew = one => one.field && !taken.has(one.field) && (!main.isLoud || one.isLoud);
  /** Where the next heading of a field stands, by the heading in front of it. */
  const nextField = [];
  for (let at = headings.length - 1, next = lines.length; at >= 0; at -= 1) {
    nextField[at] = next;
    if (headings[at].field) next = headings[at].at;
  }
  let isInside = false;
  return headings.filter((one, index) => {
    if (isInside) {
      if (one.field ? !isNew(one) : isLabel(one)) return false;
      const isMost = upTo[nextField[index]] - upTo[one.at] > upTo.at(-1) / 2;
      if (isLabel(one) && isMost) return false;
    }
    if (one.field) taken.add(one.field);
    isInside = one.field === 'instructions';
    return true;
  });
}

function readForm(lines, wanted) {
  const headings = lines.flatMap(({ heading }, at) =>
    heading ? [{ ...heading, at, field: fieldOf(heading.title) }] : []
  );
  const [first, ...later] = headings.filter(({ field }) => field === wanted);
  // `# Description` can be the title of a file with "Short description" further down.
  const main =
    (wanted !== 'instructions' && later.find(({ level }) => level > first.level)) || first;
  if (!main) return null;
  // Headings below this level belong to the text of the instructions.
  const outer = headings.filter(({ level }) => level <= main.level);
  const own = wanted === 'instructions' ? withoutContent(outer, main, lines) : outer;
  const start = own.find(({ field }) => field) ?? main;
  const before = lines.slice(0, start.at);
  const root = {};
  const counts = new Map();
  const put = (name, value) => {
    if (value.length === 0) return;
    let free = name;
    let count = counts.get(name) ?? 1;
    while (Object.hasOwn(root, free)) free = `${name} (${(count += 1)})`;
    counts.set(name, count);
    Object.defineProperty(root, free, { value, enumerable: true });
  };

  let title = '';
  const loose = [];
  for (const { line, heading } of before) {
    const stated = heading ? null : fieldLine(line);
    if (heading && !title) title = heading.title;
    else if (stated && ['name', 'description', 'model'].includes(stated.field)) {
      put(stated.field, stated.value);
    } else loose.push(line);
  }
  if (title) put('(title)', title);
  put('(start)', loose.join('\n').trim());

  own
    .filter(({ at }) => at >= start.at)
    .forEach(({ at, title: name, field }, index, all) => {
      const inside = lines.slice(at + 1, all[index + 1]?.at).map(({ line }) => line);
      const whole = inside.join('\n').trim();
      const { blocks, around } = blockOf(inside);
      if (field === 'starters' || field === 'capabilities') {
        const list = listOf(whole, field);
        put(name, list.entries);
        put(`${name} (around the block)`, list.around);
      } else if (field && field !== 'knowledge' && field !== 'actions' && blocks.length === 1) {
        put(name, blocks[0].trim() === '' ? '' : blocks[0]);
        put(`${name} (around the block)`, around);
      } else put(name, whole);
    });

  const has = Object.entries(root).filter(([key, value]) => fieldOf(key) && value.length > 0);
  const fields = new Set(has.map(([key]) => fieldOf(key)));
  if (wanted !== 'instructions') return fields.has(wanted) ? { root, title } : null;
  const others = ['name', 'description', 'starters', 'capabilities'].filter(one => fields.has(one));
  // A text to a model can have a heading "Knowledge" or "Actions" too, but hardly both.
  const more = ['knowledge', 'actions', 'model', 'privacy'].filter(one => fields.has(one));
  return fields.has('instructions') && (others.length > 0 || more.length > 1)
    ? { root, title }
    : null;
}

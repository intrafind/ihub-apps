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

/** Whether a line closes a block: the same sign, as many of them or more, and nothing behind. */
const closes = (fence, open) =>
  fence.isBare && fence.mark[0] === open.mark[0] && fence.mark.length >= open.mark.length;

/** `## STARTERS (copy this)`: a field of the form, whatever block was left open above it. */
const isCopyHeading = line => {
  const heading = /^ {0,3}#/.test(line) ? headingOf(line) : null;
  return Boolean(heading && SAYS_COPY.test(heading.title) && fieldOf(heading.title));
};

/**
 * The blocks of code in a text, the outer ones only. A fence with a language inside
 * an open block starts a block in it, when each has its end. Otherwise the first fence
 * that can close the open one does. Without one, the block ends at the next `## … (copy this)`,
 * or the fence is a line like any other.
 *
 * @returns {{from: number, to: number}[]} The first and the last line of each.
 */
function blocksIn(lines) {
  const blocks = [];
  let fences = [];
  const isField = at => {
    const heading = headingOf(lines[at]);
    return Boolean(heading && fieldOf(heading.title));
  };
  /** @param {number} [stop] - The heading that ends whatever is open. */
  const findIn = stop => {
    /** By sign the shortest fence that nothing below closes. */
    const unclosed = {};
    let tries = 0;
    for (let at = 0; at < fences.length; at += 1) {
      const open = fences[at];
      if (open.mark.length >= (unclosed[open.mark[0]] ?? Infinity)) continue;
      let first = at + 1;
      while (first < fences.length && !closes(fences[first], open)) first += 1;
      if (first === fences.length) {
        if (stop !== undefined) {
          blocks.push({ from: open.at, to: stop - 1 });
          break;
        }
        unclosed[open.mark[0]] = open.mark.length;
        continue;
      }
      let end = first;
      // Only a language inside says that blocks may be nested.
      if (tries < 100 && fences.slice(at + 1, first).some(({ isBare }) => !isBare)) {
        tries += 1;
        const inner = [open];
        let next = at;
        while (inner.length > 0 && (next += 1) < fences.length) {
          if (closes(fences[next], inner.at(-1))) inner.pop();
          else if (!fences[next].isBare) inner.push(fences[next]);
        }
        const isNested = inner.length === 0;
        const between = isNested ? fences[next].at - fences[first].at : 0;
        const hasField = Array.from({ length: between }, (_, n) => fences[first].at + n).some(
          isField
        );
        if (isNested && !hasField) end = next;
      }
      blocks.push({ from: open.at, to: fences[end].at });
      at = end;
    }
    fences = [];
  };
  lines.forEach((line, at) => {
    const mark = FENCE.exec(line)?.[1];
    if (mark) fences.push({ at, mark, isBare: line.trim() === mark });
    else if (fences.length > 0 && isCopyHeading(line)) findIn(at);
  });
  findIn();
  return blocks;
}

/** The lines of a text with the heading each one is, outside of blocks. */
function linesOf(text, readHeading = headingOf) {
  const lines = text.split(/\r?\n/);
  const inBlock = new Set();
  for (const { from, to } of blocksIn(lines)) {
    for (let at = from; at <= to; at += 1) inBlock.add(at);
  }
  return lines.map((line, at) => ({ line, heading: inBlock.has(at) ? null : readHeading(line) }));
}

/** `Name: Travel desk`, also in bold: a field on one line. */
function fieldLine(line) {
  const [, key, value] =
    /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?([\p{L} ]{2,30})(?:\*\*)?:(?:\*\*)?[ \t]*(\S.*)$/u.exec(line) ??
    [];
  const field = key && fieldOf(key);
  return field ? { field, value: value.trim() } : null;
}

/** The blocks of a section, the text around them, and the text in front of the first. */
function blockOf(lines) {
  const blocks = blocksIn(lines);
  if (blocks.length === 0) return { blocks: [], around: '', before: '' };
  const inBlock = new Set();
  for (const { from, to } of blocks) for (let at = from; at <= to; at += 1) inBlock.add(at);
  return {
    blocks: blocks.map(({ from, to }) => lines.slice(from + 1, to).join('\n')),
    around: lines
      .filter((_line, at) => !inBlock.has(at))
      .join('\n')
      .trim(),
    before: lines.slice(0, blocks[0].from).join('\n').trim()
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
  /** The next heading of a field, by the heading in front of it. */
  const nextField = [];
  for (let at = headings.length - 1, next = { at: lines.length }; at >= 0; at -= 1) {
    nextField[at] = next;
    if (headings[at].field) next = headings[at];
  }
  /** Whether the next field is one more of the same form, and not the start of a second GPT. */
  const goesOn = index => {
    const next = nextField[index];
    return next.level === main.level && !taken.has(next.field);
  };
  let isInside = false;
  return headings.filter((one, index) => {
    if (isInside) {
      // `# Role` below `## INSTRUCTIONS`, with `## STARTERS` still to come, was pasted there.
      if (!one.field && one.level > 0 && one.level < main.level && goesOn(index)) return false;
      if (one.field ? !isNew(one) : isLabel(one)) return false;
      const isMost = upTo[nextField[index].at] - upTo[one.at] > upTo.at(-1) / 2;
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
      const { blocks, around, before } = blockOf(inside);
      // One block among rules is an example, and the section is the text. `(copy this)` in the
      // heading speaks of the section.
      const isToCopy =
        blocks.length === 1 &&
        (field !== 'instructions' ||
          around.length <= Math.min(100, blocks[0].length) ||
          (before.length <= 300 && SAYS_COPY.test(before)));
      if (field === 'starters' || field === 'capabilities') {
        const list = listOf(whole, field);
        put(name, list.entries);
        put(`${name} (around the block)`, list.around);
      } else if (field && field !== 'knowledge' && field !== 'actions' && isToCopy) {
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

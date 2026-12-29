// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * YAML as Copilot Studio writes it. A text on one line can hold what strict
 * YAML forbids without quotes, such as `activity: Open: 9 to 5` or
 * `description: *new* prices`. Exactly the one-line values that are no valid
 * YAML on their own, or that YAML would take apart, get quotes, and then the
 * normal parser reads the file. Nothing else is touched, so no value changes.
 *
 * @module shared/switchover/readers/copilotStudio/yaml
 */

/** `key: value`, also as the first line of a list entry (`- key: value`). */
const FIELD = /^(\s*(?:-\s+)*)([\w.$@-]+):[ \t]+(\S.*)$/;
/** A list entry that is a text. */
const ITEM = /^(\s*(?:-\s+)+)(\S.*)$/;
const BLOCK_TEXT = /^[|>][-+\d]*\s*(#.*)?$/;

/** Lists of plain texts: `- Order: where is it` is a phrase there, not a field. */
const TEXT_LISTS = new Set(['triggerQueries', 'text']);

const indentOf = line => line.length - line.trimStart().length;

/**
 * The one-line values of a text, as `{ at, start, value, isText }`: the line,
 * what stands before the value, and the value. What goes on over several
 * lines is not among them.
 *
 * `cut`: the other lines whose end YAML takes for a remark.
 */
function valuesIn(lines) {
  const found = [];
  const cut = [];
  let list = null;
  let isBelowKey = false;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    if (line.trim() === '') continue;
    if (line.trimStart().startsWith('#')) {
      if (isBelowKey) cut.push(line.trim());
      continue;
    }
    isBelowKey = false;
    const indent = indentOf(line);
    const isEntry = /^\s*-\s/.test(line);
    if (list && (indent < list.indent || (indent === list.indent && !isEntry))) list = null;
    const opened = /^(\s*(?:-\s+)*)([\w.$@-]+):\s*$/.exec(line);
    if (opened) {
      list = TEXT_LISTS.has(opened[2]) ? { indent: opened[1].length } : null;
      continue;
    }
    const isText = Boolean(list && isEntry);
    const [, before, key, fieldValue] = (!isText && FIELD.exec(line)) || [];
    const [, dash, itemValue] = key ? [] : ITEM.exec(line) || [];
    const value = (fieldValue ?? itemValue)?.trimEnd();
    if (value === undefined) {
      isBelowKey = true;
      if (hasRemark(line)) cut.push(line.trim());
      continue;
    }
    // The column the value belongs to: whatever is deeper goes on with it.
    const column = key ? before.length : dash.lastIndexOf('-');
    let next = at + 1;
    const isInside = other => other.trim() === '' || indentOf(other) > column;
    while (next < lines.length && isInside(lines[next])) next += 1;
    const goesOn = lines.slice(at + 1, next).some(other => other.trim() !== '');
    if (goesOn && !BLOCK_TEXT.test(value)) {
      const whole = lines.slice(at, next);
      cut.push(...remarksOver(whole, value));
    }
    if (goesOn || BLOCK_TEXT.test(value)) {
      at = next - 1;
      continue;
    }
    found.push({ at, start: key ? `${before}${key}: ` : dash, value, isText });
  }
  return { found, cut };
}

const isPlain = value => !/^["'[{]/.test(value);

/** Where a text in quotes ends, or -1. */
function endOfQuotes(text, start) {
  const quote = text[start];
  let at = start + 1;
  while (at < text.length && text[at] !== quote) at += quote === '"' && text[at] === '\\' ? 2 : 1;
  return at < text.length ? at : -1;
}

/** Whether a text has a remark in it. In quotes a `#` is text. */
function hasRemark(text) {
  const open = new Set();
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at];
    const isStart = at === 0 || /[\s[{,:]/.test(text[at - 1]);
    if (character === '#' && (at === 0 || /\s/.test(text[at - 1]))) return true;
    if (!isStart || !/["']/.test(character) || open.has(character)) continue;
    const end = endOfQuotes(text, at);
    // A quote that nothing closes is an apostrophe, and so is every later one.
    if (end < 0) open.add(character);
    else at = end;
  }
  return false;
}

/** The lines of one value over several lines from which YAML drops an end. */
function remarksOver(lines, value) {
  if (/^["']/.test(value)) {
    // Quotes go on over the lines too; what they hold is text.
    const text = lines.join('\n');
    const end = endOfQuotes(text, text.indexOf(value));
    const rest = end < 0 ? '' : text.slice(end + 1);
    return hasRemark(rest) ? [rest.trim()] : [];
  }
  const isCut = isPlain(value) ? line => /(^|\s)#/.test(line) : hasRemark;
  return lines.map(line => line.trim()).filter(isCut);
}

/** Brackets and quotes that open are closed too: otherwise the file is cut off or damaged. */
function isWhole(value) {
  const closing = { '"': '"', "'": "'", '[': ']', '{': '}' }[value[0]];
  return !closing || value.indexOf(closing, 1) > 0;
}

/** What YAML reads without an error, but not as the text it is. */
const isTakenApart = ({ value, isText }) =>
  // `- Order: status` in a list of phrases
  (isText && isPlain(value) && !value.startsWith('kind:') && /:(\s|$)/.test(value)) ||
  // `&More about it` loses its first word, `{Topic.Name}` becomes an empty field.
  /^&\S+\s+\S/.test(value) ||
  /^\{\s*[A-Za-z][\w.]*\s*\}$/.test(value);

/** Whether a value is no valid YAML on its own. */
function isRefused(files, { value }) {
  if (/^[\w./-]+$/.test(value) || !isWhole(value)) return false;
  try {
    files.parseYaml(`x: ${value}`);
    return false;
  } catch {
    return true;
  }
}

const quoteLines = (lines, values) => {
  const quoted = [...lines];
  for (const { at, start, value } of values) {
    quoted[at] = `${start}'${value.replaceAll("'", "''")}'`;
  }
  return quoted.join('\n');
};

/** Texts after ` #`, which YAML takes for a remark and leaves out without a word. */
const remarksIn = values =>
  values
    .filter(({ value }) => (isPlain(value) ? /\s#/.test(value) : hasRemark(value)))
    .map(({ start, value }) => `${start.trim()} ${value}`);

/**
 * @returns {{ value: unknown, remarks: string[] }} `remarks`: the lines of
 *   which the parser dropped an end that starts with `#`.
 * @throws When the text is no YAML with quotes either.
 */
export function readYaml(files, text) {
  // A file that names a value and points to it is no work of Copilot Studio.
  const hasReferences = /[:-][ \t]+&\S+/.test(text) && /[:-][ \t]+\*\S+[ \t]*$/m.test(text);
  const lines = text.split(/\r?\n/);
  const { found: values, cut } = /^\s*[{[]/.test(text) ? { found: [], cut: [] } : valuesIn(lines);
  const read = quoted => ({
    value: files.parseYaml(quoted.length > 0 ? quoteLines(lines, quoted) : text),
    remarks: [...remarksIn(values.filter(one => !quoted.includes(one))), ...cut]
  });
  const apart = hasReferences ? [] : values.filter(isTakenApart);
  try {
    return read(apart);
  } catch (error) {
    if (hasReferences) throw error;
    return read(values.filter(one => apart.includes(one) || isRefused(files, one)));
  }
}

/** The kind and the name of a part whose file is no YAML at all, as far as the text says so. */
export function glimpse(text) {
  const unquoted = value => value?.trim().replace(/^(["'])(.*)\1$/, '$2') ?? '';
  return {
    kind: /^kind:[ \t]*\W?(\w+)/m.exec(text)?.[1] ?? '',
    name: unquoted(
      (/^#[ \t]*Name:[ \t]*(\S.*)$/im.exec(text) ||
        /^[ \t]+componentName:[ \t]*(\S.*)$/m.exec(text) ||
        /^(?:modelDisplayName|displayName):[ \t]*(\S.*)$/m.exec(text))?.[1]
    )
  };
}

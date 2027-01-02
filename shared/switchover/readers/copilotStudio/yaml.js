// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * YAML as Copilot Studio writes it. A text on one line can hold what strict
 * YAML forbids without quotes, such as `activity: Open: 9 to 5` or
 * `description: *new* prices`. Exactly the one-line values that are no valid
 * YAML on their own, or that YAML would take apart, get quotes, and then the
 * normal parser reads the file. Nothing else is touched, so no value changes.
 *
 * A file that is no YAML even then is read once more with its texts put right
 * (`repaired`): those over several lines get quotes too, and a block text
 * whose lines lost their indent gets it back when its end is clear.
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

/** Fields at the start of a line that end a block text without an indent: no prose starts like this. */
const ENDS_BLOCK =
  /^(kind|mcs\.metadata|conversationStarters|gptCapabilities|aISettings|responseInstructions|displayName|schemaName|instructions|modelDisplayName|modelDescription|beginDialog|inputType|outputType|outputMode|triggerQueries|startBehavior|knowledgeSources|authoringSource|agentSettings):(\s|$)/;
/** Fields that can end it as well as be a line of the text. */
const MAY_END_BLOCK =
  /^(name|description|content|text|title|model|source|settings|inputs|outputs|action|actions|capabilities|tools|id|type|condition|priority|extensionData):(\s|$)/;
const OWN_KEY = /^(\s*(?:-\s+)*)(@[\w.$@-]+):(\s.*)?$/;
const OPENED = /^(\s*(?:-\s+)*)([\w.$@-]+):(?:[ \t]+(\S.*))?$/;
/** A line of a file, not of a text: a field, an entry of a list, a remark. */
const isStructure = line => /^\s*(#|-(\s|$)|[\w.$@-]+:(\s|$)|["'][^"']*["']:(\s|$))/.test(line);

const quoted = text => `'${text.replaceAll("'", "''")}'`;

/** The lines of a plain text as YAML joins them: an empty line is a line break. */
const folded = lines =>
  lines
    .map(line => line.trim())
    .join('\n')
    .replace(/(?<!\n)\n(?!\n)/g, ' ')
    .replace(/\n\n/g, '\n');

/**
 * The lines with their texts put right, and the fields whose block text had
 * lost its indent, each with the field that ended it.
 *
 * @throws When nobody can tell where such a text ends.
 */
function repaired(files, lines) {
  const result = [];
  const lenient = [];
  let at = 0;
  const copy = end => {
    while (at < end) {
      result.push(lines[at]);
      at += 1;
    }
  };
  const isRefusedText = own => {
    try {
      files.parseYaml(own.join('\n'));
      return false;
    } catch {
      return true;
    }
  };
  while (at < lines.length) {
    const own = OWN_KEY.exec(lines[at]);
    if (own) {
      result.push(`${own[1]}${quoted(own[2])}:${own[3] ?? ''}`);
      at += 1;
      continue;
    }
    const [, before, key, ofField = ''] = OPENED.exec(lines[at]) ?? [];
    const [, dash, ofEntry] = (key === undefined && ITEM.exec(lines[at])) || [];
    if (key === undefined && dash === undefined) {
      copy(at + 1);
      continue;
    }
    const value = ofEntry ?? ofField;
    const column = dash === undefined ? before.length : dash.lastIndexOf('-');
    const isBlank = index => lines[index].trim() === '';
    let next = at + 1;
    while (next < lines.length && (isBlank(next) || indentOf(lines[next]) > column)) next += 1;
    let first = at + 1;
    while (first < lines.length && isBlank(first)) first += 1;

    if (dash === undefined && BLOCK_TEXT.test(value)) {
      const isEmpty = first >= next;
      const after = lines[next] ?? '';
      const isEnd = line => ENDS_BLOCK.test(line.slice(Math.min(indentOf(line), column)));
      const goesOn =
        next < lines.length &&
        !isEnd(after) &&
        (isEmpty
          ? !MAY_END_BLOCK.test(after.trim())
          : !isStructure(after) || /^(#|-\s)/.test(after));
      if (!goesOn) {
        copy(next);
        continue;
      }
      let end = next;
      while (end < lines.length && !(indentOf(lines[end]) <= column && isEnd(lines[end]))) {
        if (MAY_END_BLOCK.test(lines[end])) throw new Error('Unclear where the text ends.');
        end += 1;
      }
      const indent = isEmpty ? 0 : indentOf(lines[first]);
      const chomping = /^[|>]\d*([-+]?)\d*/.exec(value)?.[1] ?? '';
      result.push(`${before}${key}: ${value[0]}2${chomping}`);
      for (const line of lines.slice(at + 1, end)) {
        const text = line.slice(Math.min(indentOf(line), indent));
        result.push(text.trim() === '' ? '' : ' '.repeat(column + 2) + text);
      }
      lenient.push({ key, until: /^\s*([\w.]+):/.exec(lines[end] ?? '')?.[1] ?? '' });
      at = end;
      continue;
    }

    // A plain text that goes on, or starts, below its field.
    const below = lines.slice(at + 1, next).filter(line => line.trim() !== '');
    const [opening = ''] = value ? [value] : below.map(line => line.trim());
    const isText =
      !/^["'|>[&]/.test(opening) &&
      (value !== '' || /^\{\s*[A-Za-z][\w.]*\s*\}/.test(opening)) &&
      !below.slice(value ? 0 : 1).some(isStructure);
    const all = lines.slice(at, next);
    if (below.length > 0 && isText && isRefusedText(all)) {
      const text = folded([value, ...lines.slice(at + 1, next)]).trim();
      const start = dash ?? `${before}${key}: `;
      result.push(start + quoted(text.replaceAll('\n', `\n\n${' '.repeat(column + 2)}`)));
      at = next;
      continue;
    }
    copy(at + 1);
  }
  return { lines: result, lenient };
}

/**
 * Whether the file is valid YAML only because the first line of a text without
 * an indent looks like a field (`Note: …`). Fields start with a small letter.
 */
const hasOutdentedText = text =>
  /^[ \t]*[\w.$]+:[ \t]*[|>][-+\d]*[ \t]*\r?\n(?:[ \t]*\r?\n)*[A-Z][\w ]*:/m.test(text);

/**
 * @returns {{ value: unknown, remarks: string[], lenient: {key: string, until: string}[] }}
 *   `remarks`: the lines of which the parser dropped an end that starts with
 *   `#`. `lenient`: the fields whose text had no indent, and the field it was
 *   read up to (`''`: to the end of the file).
 * @throws When the text is no YAML with quotes either.
 */
export function readYaml(files, text) {
  try {
    const read = readQuoted(files, text);
    if (!hasOutdentedText(text)) return { ...read, lenient: [] };
    throw new Error('A text has no indent.');
  } catch (error) {
    let fixed;
    try {
      const { lines, lenient } = repaired(files, text.split(/\r?\n/));
      fixed = { ...readQuoted(files, lines.join('\n')), lenient };
    } catch {
      // It is read as YAML reads it when nothing better is known.
      if (!hasOutdentedText(text)) throw error;
      return { ...readQuoted(files, text), lenient: [] };
    }
    return fixed;
  }
}

function readQuoted(files, text) {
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
  } catch {
    const isReference = ({ value }) => hasReferences && /^[&*]/.test(value);
    return read(
      values.filter(one => apart.includes(one) || (!isReference(one) && isRefused(files, one)))
    );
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

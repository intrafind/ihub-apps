// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

const SPACE = /(?:[ \t\r\n]+|#[^\r\n]*)*/y;
const LINE_END = /[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/y;
const NAME = /[ \t]*(?:([\w-]+)|"([^"\\\r\n]*)"|'([^'\r\n]*)')[ \t]*/y;
const LONG_TEXT = /"""([\s\S]*?)"""(?!")/y;
const LONG_LITERAL = /'''([\s\S]*?)'''(?!')/y;
const TEXT = /"(?:[^"\\\r\n]|\\.)*"/y;
const LITERAL = /'([^'\r\n]*)'/y;
const PLAIN = /(?:true|false|-?\d+(?:\.\d+)?)(?![\w:.-])/y;

/** Deeper than any configuration somebody writes by hand. */
const MAX_DEPTH = 20;

/** A text over several lines: the first line break does not count, `\` at the end of a line joins. */
function longText(raw) {
  const text = raw.replace(/^\r?\n/, '').replace(/\\[ \t]*\r?\n\s*/g, '');
  if (!text.includes('\\')) return text;
  const quoted = text.replace(/\\[\s\S]|["\n\r\t]/g, part =>
    part.length === 2 ? part : JSON.stringify(part).slice(1, -1)
  );
  return JSON.parse(`"${quoted}"`);
}

/** Reads a text from its start; whatever it does not know throws. */
class Reader {
  #text;
  #at = 0;

  constructor(text) {
    this.#text = text;
  }

  get isAtEnd() {
    return this.#at >= this.#text.length;
  }

  next(pattern) {
    pattern.lastIndex = this.#at;
    const match = pattern.exec(this.#text);
    if (match) this.#at = pattern.lastIndex;
    return match;
  }

  need(pattern) {
    const match = this.next(pattern);
    if (!match) throw new SyntaxError('Not known');
    return match;
  }

  /** `a`, `"a b"` or `a.b` as a list of names. */
  names() {
    const names = [];
    do {
      const [, bare, quoted, literal] = this.need(NAME);
      names.push(bare ?? quoted ?? literal);
    } while (this.next(/\./y));
    return names;
  }

  value(depth = 0) {
    if (depth > MAX_DEPTH) throw new SyntaxError('Too deep');
    const long = this.next(LONG_TEXT);
    if (long) return longText(long[1]);
    const longLiteral = this.next(LONG_LITERAL);
    if (longLiteral) return longLiteral[1].replace(/^\r?\n/, '');
    const text = this.next(TEXT);
    if (text) return JSON.parse(text[0]);
    const literal = this.next(LITERAL);
    if (literal) return literal[1];
    if (!this.next(/\[/y)) return JSON.parse(this.need(PLAIN)[0]);
    const list = [];
    for (;;) {
      this.next(SPACE);
      if (this.next(/\]/y)) return list;
      list.push(this.value(depth + 1));
      this.next(SPACE);
      if (!this.next(/,/y)) {
        this.need(/\]/y);
        return list;
      }
    }
  }
}

const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Set a field of its own, also one called `__proto__`. */
const define = (table, key, value) =>
  Object.defineProperty(table, key, { value, enumerable: true });

/** The table below another one, made when it is not there. */
function tableIn(table, names) {
  let current = table;
  for (const name of names) {
    if (!Object.hasOwn(current, name)) define(current, name, {});
    current = current[name];
    if (!isTable(current)) throw new SyntaxError('No table');
  }
  return current;
}

/**
 * The fields of a TOML file: texts, numbers, switches and lists of them, also
 * in tables (`[prompt]`).
 *
 * @returns {object|null} `null` for everything else: dates, lists of tables, a mistake.
 */
export function readTomlTexts(text) {
  const fields = {};
  const reader = new Reader(text);
  const opened = new Set();
  let table = fields;
  try {
    for (reader.next(SPACE); !reader.isAtEnd; reader.next(SPACE)) {
      if (reader.next(/\[(?!\[)/y)) {
        const names = reader.names();
        reader.need(/\]/y);
        const id = JSON.stringify(names);
        if (opened.has(id) || names.length > MAX_DEPTH) return null;
        opened.add(id);
        table = tableIn(fields, names);
      } else {
        const names = reader.names();
        const key = names.pop();
        const target = tableIn(table, names);
        reader.need(/=[ \t]*/y);
        if (Object.hasOwn(target, key)) return null;
        define(target, key, reader.value());
      }
      reader.need(LINE_END);
    }
  } catch {
    return null;
  }
  return fields;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** `key = """text"""`, `'''text'''`, `"text"`, `'text'`, or a list, number or switch on one line. */
const ENTRY =
  /[ \t]*([\w-]+)[ \t]*=[ \t]*(?:"""([\s\S]*?)"""(?!")|'''([\s\S]*?)'''(?!')|("(?:[^"\\\r\n]|\\.)*")|'([^'\r\n]*)'|(\[[^\r\n]*\]|true|false|-?\d+(?:\.\d+)?))[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/y;
const SPACE = /(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*(?:[ \t]*(?:#[^\r\n]*)?$)?/y;

/** A text over several lines: the first line break does not count, `\` at the end of a line joins. */
function longText(raw) {
  const text = raw.replace(/^\r?\n/, '').replace(/\\[ \t]*\r?\n\s*/g, '');
  if (!text.includes('\\')) return text;
  const quoted = text.replace(/\\[\s\S]|["\n\r\t]/g, part =>
    part.length === 2 ? part : JSON.stringify(part).slice(1, -1)
  );
  return JSON.parse(`"${quoted}"`);
}

/**
 * The fields of a TOML file that holds only plain `key = value` lines.
 *
 * @returns {object|null} `null` for everything else: tables, dates, a mistake.
 */
export function readTomlTexts(text) {
  const fields = {};
  let at = 0;
  const next = pattern => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) at = pattern.lastIndex;
    return match;
  };
  try {
    for (next(SPACE); at < text.length; next(SPACE)) {
      const match = next(ENTRY);
      if (!match || Object.hasOwn(fields, match[1])) return null;
      const [, key, long, literalLong, short, literal, other] = match;
      const value =
        long !== undefined
          ? longText(long)
          : (literalLong?.replace(/^\r?\n/, '') ?? literal ?? JSON.parse(short ?? other));
      Object.defineProperty(fields, key, { value, enumerable: true });
    }
  } catch {
    return null;
  }
  return fields;
}

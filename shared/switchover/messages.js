// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import de from './messages/de.js';

/**
 * The texts of the report, in every language it is available in.
 *
 * A text is written in English where its fate is decided, as a tagged
 * template: `` say`The file is now called ${name}.` ``. The English text with
 * numbered gaps, `The file is now called {1}.`, is its key in the catalogue of
 * every other language (`messages/de.js`). So a text that is changed here has
 * no translation until somebody looks at it again, and
 * `server/tests/switchover-messages.test.js` fails until then.
 *
 * Do not put a message into a plain template, `join` it or change it with
 * `replace`: that leaves only its English text. Use `say` and `joined`.
 *
 * Pure: runs in the browser and on the server, without i18next.
 *
 * @module shared/switchover/messages
 */

/** Pattern in English → pattern in the other language. */
export const CATALOGUES = { de };

/** The languages of the report. Every other language gets the English text. */
export const REPORT_LANGUAGES = ['en', ...Object.keys(CATALOGUES)];

/** A pattern without a word, such as `{1} ({2})`, is the same in every language. */
export const hasWords = pattern => /\p{L}/u.test(pattern);

function write(value, language, change = text => text) {
  if (value instanceof Message) return value.in(language, change);
  // A damaged export can hold an object where a name belongs.
  if (value === null || value === undefined) return '';
  return change(typeof value === 'object' ? JSON.stringify(value) : String(value));
}

/** A text whose words are the importer's, with values of the export in its gaps. */
export class Message {
  /**
   * @param {string} pattern - The English text, with `{1}` for the first value and so on
   * @param {unknown[]} values - Values of the export as they are, or messages
   */
  constructor(pattern, values) {
    this.pattern = pattern;
    this.values = values;
  }

  /** @param {(text: string) => string} [change] - What is done to each value of the export. */
  in(language, change) {
    const pattern = CATALOGUES[language]?.[this.pattern] ?? this.pattern;
    return pattern.replace(/\{(\d+)\}/g, (_gap, n) => write(this.values[n - 1], language, change));
  }

  /** The English text, for a place that knows no language. */
  toString() {
    return this.in('en');
  }

  toJSON() {
    return this.in('en');
  }
}

/** A text of the report: `` say`File ${name}` ``. */
export const say = (texts, ...values) =>
  new Message(
    texts.reduce((pattern, text, index) => `${pattern}{${index}}${text}`),
    values
  );

/** Texts one after the other, or `''` when there are none. What is empty is left out. */
export function joined(parts, separator = ' ') {
  const all = parts.filter(Boolean);
  if (all.length < 2) return all[0] ?? '';
  const values = all.flatMap((part, index) => (index === 0 ? [part] : [separator, part]));
  return new Message(values.map((_value, index) => `{${index + 1}}`).join(''), values);
}

/**
 * A text of the report in a language. A plain string stays as it is, unless
 * `change` says what is done to a text that is not the importer's own.
 */
export const inLanguage = (text, language, change) => write(text, language, change);

/**
 * A finished line with other fields, such as what an import really did with a
 * value. Its texts (`what`, `why`, `to`, `record`) may be messages.
 */
export function corrected(line, { ...change }) {
  const texts = Object.entries(change).filter(([, value]) => value instanceof Message);
  for (const [key, text] of texts) change[key] = text.in('en');
  // A line of a report from before the translations stays English as a whole.
  if (!line.translations) return { ...line, ...change };
  const translations = Object.fromEntries(
    Object.entries(line.translations).map(([language, before]) => {
      const after = Object.fromEntries(Object.entries(before).filter(([key]) => !(key in change)));
      for (const [key, text] of texts) {
        if (text.in(language) !== change[key]) after[key] = text.in(language);
      }
      return [language, after];
    })
  );
  return { ...line, ...change, translations };
}

/**
 * A line of the report in a language. `language` of the result is the one its
 * texts are in: `en` when the report was made before there was another one.
 */
export function lineIn(line, language) {
  const { translations, ...english } = line;
  const texts = translations?.[language];
  if (!texts) return { ...english, language: 'en' };
  const { parts, ...rest } = texts;
  return {
    ...english,
    ...rest,
    ...(parts && { parts: english.parts.map((part, index) => ({ ...part, ...parts[index] })) }),
    language
  };
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How iFinder reads the document-id queries iHub sends (`_id:"…"`, several
 * joined with ` OR `), for the iFinder stand-ins of the tests.
 *
 * The phrase follows the grammar of iFinder's query parser
 * (`core/nlp/lucene-search/os/src/main/java/com/intrafind/queryparser/IntraFindQueryParser.jj`
 * in the iFinder repository, lines 144-179):
 *
 *   <#_ESCAPED_CHAR: "\\" ~[] >
 *   <#_QUOTED_CHAR: ( ~[ "\"", "\\" ] | <_ESCAPED_CHAR> ) >
 *   <QUOTED: "\"" (<_QUOTED_CHAR>)* "\"">
 *
 * and its text is the phrase with every escaping backslash dropped
 * (`QueryParserController.handleQuoted` → `discardEscapeChar`). A stand-in that
 * reads a query this strictly can tell an id that stayed inside its phrase from
 * one that broke out of it: such a query does not parse here, and the stand-in
 * answers it as iFinder would answer an injected `*:*`, with every document.
 */

/**
 * Read one quoted phrase from the start of `input`.
 *
 * @param {string} input - Text that starts with `"`.
 * @returns {{text: string, rest: string}|null} the phrase's text (unescaped)
 *   and what follows its closing quote, or null when `input` does not start
 *   with a complete phrase
 *
 * @example
 * parsePhrase('"a\\"b" OR x'); // → { text: 'a"b', rest: ' OR x' }
 */
export function parsePhrase(input) {
  if (typeof input !== 'string' || !input.startsWith('"')) return null;
  let text = '';
  for (let index = 1; index < input.length; index++) {
    const char = input[index];
    if (char === '\\') {
      // `\` escapes any one character; a `\` at the very end leaves the phrase open.
      if (index + 1 >= input.length) return null;
      text += input[index + 1];
      index++;
    } else if (char === '"') {
      return { text, rest: input.slice(index + 1) };
    } else {
      text += char;
    }
  }
  return null;
}

/**
 * The document ids a query asks for, when it is nothing but `_id:"…"` clauses
 * joined with ` OR `; otherwise null (the query is something else, for
 * example an id that broke out of its phrase).
 *
 * @param {string} query
 * @returns {string[]|null}
 *
 * @example
 * idsOfQuery('_id:"a" OR _id:"b\\-c"'); // → ['a', 'b-c']
 * idsOfQuery('_id:"a"||*:*||"b"');       // → null
 */
export function idsOfQuery(query) {
  if (typeof query !== 'string') return null;
  const ids = [];
  let rest = query;
  for (;;) {
    if (!rest.startsWith('_id:')) return null;
    const phrase = parsePhrase(rest.slice('_id:'.length));
    if (!phrase) return null;
    ids.push(phrase.text);
    if (phrase.rest === '') return ids;
    if (!phrase.rest.startsWith(' OR ')) return null;
    rest = phrase.rest.slice(' OR '.length);
  }
}

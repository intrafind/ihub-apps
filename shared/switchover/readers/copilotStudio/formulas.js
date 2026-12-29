// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Power Fx between braces in a text: `{System.User.Language}`,
 * `{Text(Today())}`. A brace inside quotes does not end one: names stand in
 * `'…'`, texts of a function in `"…"`.
 *
 * @module shared/switchover/readers/copilotStudio/formulas
 */

const START = /(?<!\{)\{+\s*(?=(System|Topic|Global|Env|Bot)\.|[A-Za-z]+\()/g;

/**
 * For every place outside quotes, where the closing brace of a formula there
 * stands, or -1. Read from the end, so that no text takes longer than another.
 */
function endsIn(text, quote) {
  const ends = new Int32Array(text.length + 1).fill(-1);
  let outside = -1;
  let inside = -1;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    const character = text[at];
    if (character === quote) [outside, inside] = [inside, outside];
    else if (character === '}') outside = at;
    else if (character === '{') outside = -1;
    ends[at] = outside;
  }
  return ends;
}

/** @returns {{ at: number, whole: string, inner: string }[]} In the order of the text. */
export function formulasIn(text) {
  const found = [];
  const ends = {};
  let from = 0;
  for (const match of text.matchAll(START)) {
    if (match.index < from) continue;
    const quote = match[1] ? "'" : '"';
    ends[quote] ??= endsIn(text, quote);
    const start = match.index + match[0].length;
    const end = ends[quote][start];
    if (end < 0) continue;
    const inner = text.slice(start, end).trimEnd();
    if (!match[1] && !inner.endsWith(')')) continue;
    from = end;
    while (text[from] === '}') from += 1;
    found.push({ at: match.index, whole: text.slice(match.index, from), inner });
  }
  return found;
}

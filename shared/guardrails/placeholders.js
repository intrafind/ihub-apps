// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Placeholders of masked values (`[IBAN_1]`) as a model writes them back,
 * and putting the values back. The server restores its own placeholders
 * (`services/guardrails/pseudonymizer.js`); the browser restores those of
 * "Send masked", whose values never left it (#4434 Q5).
 *
 * @module shared/guardrails/placeholders
 */

/**
 * The ways a model writes a placeholder back: `[EMAIL_1]`, `[EMAIL 1]`,
 * `[Email_1]`, `[EMAIL\_1]`, `%5BEMAIL_1%5D`, and `EMAIL_1` as a whole word.
 */
const WRITTEN =
  /%5B([A-Za-z][A-Za-z0-9_\\]*?)(?:_|\\_| )(\d+)%5D|\[([A-Za-z][A-Za-z0-9_\\]*?)(?:_|\\_| )(\d+)\]|(?<![\p{L}\p{N}_])([A-Z][A-Z0-9_\\]*?)(?:_|\\_)(\d+)(?![\p{L}\p{N}_])/gu;

/**
 * Put values back into `text`. A placeholder `valueOf` does not know stays as
 * written.
 *
 * @param {string} text
 * @param {(token: string, at: {offset: number, length: number}) => (string|undefined)} valueOf -
 *   `IBAN_1` → the value; `at` is where the placeholder stands in `text`
 * @returns {string}
 */
export function restorePlaceholders(text, valueOf) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(WRITTEN, (match, k1, n1, k2, n2, k3, n3, offset) => {
    const kind = (k1 || k2 || k3).replace(/\\/g, '').toUpperCase();
    const value = valueOf(`${kind}_${n1 || n2 || n3}`, { offset, length: match.length });
    return value ?? match;
  });
}

/**
 * The token of `text` when it is one placeholder as a model writes it
 * (`[Email 1]` → `EMAIL_1`), or null.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function placeholderToken(text) {
  if (typeof text !== 'string') return null;
  const matches = [...text.matchAll(WRITTEN)];
  if (matches.length !== 1 || matches[0][0] !== text) return null;
  const [, k1, n1, k2, n2, k3, n3] = matches[0];
  return `${(k1 || k2 || k3).replace(/\\/g, '').toUpperCase()}_${n1 || n2 || n3}`;
}

/**
 * Every placeholder token in `text`, in any way a model writes it
 * (`[Email 1]` → `EMAIL_1`).
 *
 * @param {string} text
 * @returns {string[]}
 */
export function placeholderTokens(text) {
  if (typeof text !== 'string') return [];
  return [...text.matchAll(WRITTEN)].map(
    ([, k1, n1, k2, n2, k3, n3]) =>
      `${(k1 || k2 || k3).replace(/\\/g, '').toUpperCase()}_${n1 || n2 || n3}`
  );
}

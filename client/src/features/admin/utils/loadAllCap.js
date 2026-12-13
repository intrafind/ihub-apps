// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The load-all cap of Admin → Projects → Project settings
 * (`platform.projects.loadAllMaxTokens`): the most tokens of project text a
 * request loads in full. An empty field is no cap (`null`): the budget is then
 * 40 % of the model's context window. Saving an empty field sends `null`, which
 * removes the key from `platform.json`; it never writes 0.
 */

/** Bounds of the field; the server takes any positive whole number. */
export const LOAD_ALL_CAP_RANGE = Object.freeze({ min: 1, max: Number.MAX_SAFE_INTEGER });

/**
 * A stored cap as the text of its field.
 *
 * @param {number|null|undefined} cap - `loadAllMaxTokens` as the server returned it.
 * @returns {string} The number as text, or '' when no cap is set.
 */
export function loadAllCapText(cap) {
  return typeof cap === 'number' && Number.isFinite(cap) && cap > 0 ? String(cap) : '';
}

/**
 * The text of the field as a cap.
 *
 * @param {string} text - What the admin typed.
 * @returns {{valid: boolean, value: number|null}} `value` is null for an empty field
 *   (no cap); `valid` is false for anything that is not a positive whole number.
 *
 * @example
 * parseLoadAllCap('');      // { valid: true, value: null }
 * parseLoadAllCap('50000'); // { valid: true, value: 50000 }
 * parseLoadAllCap('0');     // { valid: false, value: null }
 */
export function parseLoadAllCap(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return { valid: true, value: null };
  const number = Number(trimmed);
  if (
    !Number.isInteger(number) ||
    number < LOAD_ALL_CAP_RANGE.min ||
    number > LOAD_ALL_CAP_RANGE.max
  ) {
    return { valid: false, value: null };
  }
  return { valid: true, value: number };
}

/**
 * What a save sends for the cap: nothing when it did not change, else
 * `{ loadAllMaxTokens }` with the number, or `null` to remove the cap.
 *
 * @param {{valid: boolean, value: number|null}} parsed - {@link parseLoadAllCap} of the field.
 * @param {number|null|undefined} storedCap - `loadAllMaxTokens` as stored.
 * @returns {{loadAllMaxTokens?: number|null}}
 */
export function loadAllCapPatch(parsed, storedCap) {
  if (!parsed.valid) return {};
  const stored = typeof storedCap === 'number' && storedCap > 0 ? storedCap : null;
  return parsed.value === stored ? {} : { loadAllMaxTokens: parsed.value };
}

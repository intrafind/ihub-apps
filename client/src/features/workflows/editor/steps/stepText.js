// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Small helpers the step forms share: localized texts, and writing a field.
 *
 * @module features/workflows/editor/steps/stepText
 */

/** The text of a title in the reader's language; a plain string as it is. */
export function localText(value, language) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value[language] ?? value.en ?? '';
  return '';
}

/**
 * A title written back in the shape it had: a string, or one text per
 * language. A language whose text was cleared is left out, as the schema
 * refuses an empty text.
 */
export function withLocalText(old, text, language) {
  if (old && typeof old === 'object') {
    const key = language in old ? language : 'en';
    const next = { ...old };
    if (text) next[key] = text;
    else delete next[key];
    return Object.values(next).some(Boolean) ? next : undefined;
  }
  return text || undefined;
}

/** The first name `prefix1`, `prefix2`, … that no row has yet. */
export function freeName(prefix, taken) {
  const used = new Set(taken);
  for (let n = 1; ; n += 1) {
    if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
  }
}

/** Sets a field; undefined, '' and an empty list remove it. */
export function setField(step, field, value) {
  const next = { ...step };
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
    delete next[field];
  } else next[field] = value;
  return next;
}

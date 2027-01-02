// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The name under which a Start input or a result field is stored when a
 * conversation gave it another one ("Customer name" is `Customer_name`): one a
 * step or a template can read, of letters, digits and `_`.
 *
 * @param {string} given
 * @returns {string} '' when nothing of it can be used.
 */
export function storedName(given) {
  const name = given
    .trim()
    .slice(0, 60)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!name) return '';
  return /^[A-Za-z]/.test(name) ? name : `f_${name}`;
}

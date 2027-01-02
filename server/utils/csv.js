// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shared CSV helpers for admin export endpoints.
 */

/**
 * Escape a single CSV field. Wraps the value in double quotes and doubles any
 * embedded quotes when it contains a comma, quote, CR, or newline. Also guards
 * against spreadsheet formula injection: a value starting with =, +, -, @, or a
 * tab is prefixed with a single quote so Excel/Sheets/LibreOffice treat it as
 * text rather than executing it as a formula.
 *
 * @param {*} value - Value to render as a CSV field
 * @param {{quoteAll?: boolean}} [options] - `quoteAll` wraps every value. A spreadsheet that
 *   splits at another character than the comma, such as a German one at `;`, then still sees
 *   one cell, and no part of a value becomes a formula of its own.
 * @returns {string}
 */
export function escapeCsvField(value, { quoteAll = false } = {}) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (
    quoteAll ||
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

/**
 * Build a CSV document from a header row and an array of row arrays.
 *
 * @param {string[]} headers - Column headers
 * @param {Array<Array<*>>} rows - Row values (each inner array is one row)
 * @param {{quoteAll?: boolean}} [options] - See {@link escapeCsvField}
 * @returns {string}
 */
export function buildCsv(headers, rows, options) {
  const line = row => row.map(value => escapeCsvField(value, options)).join(',');
  const headerLine = line(headers);
  const body = rows.map(line).join('\n');
  return body ? `${headerLine}\n${body}\n` : `${headerLine}\n`;
}

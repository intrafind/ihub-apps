// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A table of index values, such as a diesel or a labour cost index: one line
 * per index and month, with the columns name, month and value.
 *
 * @module shared/moneyFinder/indexFile
 */
import { cmp } from './decimal.js';
import { itemKey } from './names.js';
import { TableError, decodeTable, findTable, numberReader } from './table.js';

const COLUMNS = {
  name: ['name', 'index', 'indexname', 'bezeichnung', 'reihe', 'series'],
  month: ['monat', 'month', 'zeitraum', 'period', 'datum', 'date'],
  value: ['wert', 'value', 'indexstand', 'indexwert', 'indexvalue', 'stand', 'punkte', 'points']
};

const MONTHS = [
  ['jan', 'januar', 'january'],
  ['feb', 'februar', 'february'],
  ['mar', 'mär', 'mrz', 'märz', 'march'],
  ['apr', 'april'],
  ['mai', 'may'],
  ['jun', 'juni', 'june'],
  ['jul', 'juli', 'july'],
  ['aug', 'august'],
  ['sep', 'sept', 'september'],
  ['okt', 'oct', 'oktober', 'october'],
  ['nov', 'november'],
  ['dez', 'dec', 'dezember', 'december']
];

/** `2024-10` from `2024-10`, `10/2024`, `01.10.2024`, `Oktober 2024` and the like. */
function monthOf(written) {
  const text = String(written).trim().toLowerCase();
  let match = /^(\d{4})[-/.m](\d{1,2})(?:[-/.]\d{1,2})?$/.exec(text);
  let [year, month] = match ? [match[1], Number(match[2])] : [];
  if (!match) {
    match = /^(?:\d{1,2}\.)?(\d{1,2})[-/.](\d{4})$/.exec(text);
    if (match) [year, month] = [match[2], Number(match[1])];
  }
  if (!match) {
    match = /^(\p{L}+)\.?[ -](\d{4})$/u.exec(text);
    if (match) [year, month] = [match[2], MONTHS.findIndex(names => names.includes(match[1])) + 1];
  }
  return match && month >= 1 && month <= 12 ? `${year}-${String(month).padStart(2, '0')}` : null;
}

/**
 * @param {Array<{ name: string, content: string | Uint8Array }>} files
 * @returns {Array<{ id: string, name: string, source: string, values: Object<string, string> }>}
 * @throws {TableError}
 */
export function readIndexes(files) {
  const byName = new Map();
  for (const file of files) {
    const { at, rows } = findTable(decodeTable(file.content), COLUMNS);
    if (!at.name || !at.month || !at.value) {
      const [en, de] = !at.name
        ? ['name', 'Name']
        : !at.month
          ? ['month', 'Monat']
          : ['value', 'Wert'];
      throw new TableError(
        `index_${en}_missing`,
        `The index file has no column "${en}". It needs the columns name, month and value.`,
        `In der Indexdatei fehlt die Spalte „${de}“. Sie braucht die Spalten Name, Monat und Wert.`
      );
    }
    const cell = (row, name) => row.cells[at[name][0]] ?? '';
    const number = numberReader(rows.map(row => cell(row, 'value')).filter(Boolean));
    for (const row of rows) {
      const name = cell(row, 'name');
      const month = monthOf(cell(row, 'month'));
      const value = number?.(cell(row, 'value'));
      if (!name || !month || !value || !/[1-9]/.test(value) || value.startsWith('-'))
        throw new TableError(
          'index_line_unreadable',
          `Line ${row.line} of the index file cannot be read. It needs a name, a month such as 2024-10 and a value such as 103.9.`,
          `Zeile ${row.line} der Indexdatei ist nicht lesbar. Sie braucht einen Namen, einen Monat wie 2024-10 und einen Wert wie 103,9.`
        );
      const key = itemKey(name);
      if (!byName.has(key))
        byName.set(key, { id: `index-${byName.size + 1}`, name, source: file.name, values: {} });
      const { values } = byName.get(key);
      if (values[month] !== undefined && cmp(values[month], value) !== 0)
        throw new TableError(
          'index_two_values',
          `Line ${row.line} of the index file gives a second, different value for the same index and month.`,
          `Zeile ${row.line} der Indexdatei nennt für denselben Index und Monat einen zweiten, anderen Wert.`
        );
      values[month] ??= value;
    }
  }
  return [...byName.values()];
}

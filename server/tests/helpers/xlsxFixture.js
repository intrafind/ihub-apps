// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Small Excel files for tests, written part by part. */
import JSZip from 'jszip';
import { xmlEscape } from '../../services/documents/ooxml/opcPackage.js';

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${OFFICE}"`;

const relsOf = list =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(
      ([id, type, target]) =>
        `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`
    )
    .join('')}</Relationships>`;

/**
 * A workbook.
 *
 * @param {Array<Object>} sheets - `cells`: by address; a text, a number, `{ f, v }` for a formula
 *   with its saved result, or `{ si }` for the XML of a formatted text. `table`: `[ref, columns]`.
 *   `cols`, `rules`: XML before and after the cells. `drawing`: XML of its drawing.
 * @param {{ names?: Object, extra?: Object, bookRels?: Array }} [options]
 */
export function workbook(sheets, { names = {}, extra = {}, bookRels = [] } = {}) {
  const zip = new JSZip();
  const strings = [];
  const stringAt = xml => {
    if (!strings.includes(xml)) strings.push(xml);
    return strings.indexOf(xml);
  };
  const cellOf = (address, value) => {
    if (typeof value === 'number') return `<c r="${address}"><v>${value}</v></c>`;
    if (typeof value === 'string') {
      const xml = `<t xml:space="preserve">${xmlEscape(value)}</t>`;
      return `<c r="${address}" t="s"><v>${stringAt(xml)}</v></c>`;
    }
    if (value.si) return `<c r="${address}" t="s"><v>${stringAt(value.si)}</v></c>`;
    const isText = typeof value.v === 'string';
    const formula = value.xml || `<f>${xmlEscape(value.f)}</f>`;
    return `<c r="${address}"${isText ? ' t="str"' : ''}>${formula}<v>${xmlEscape(value.v ?? 0)}</v></c>`;
  };
  sheets.forEach((sheet, index) => {
    const { cells = {}, cols = '', rules = '', table, drawing } = sheet;
    const rows = new Map();
    for (const [address, value] of Object.entries(cells)) {
      const row = address.replace(/\D/g, '');
      rows.set(row, (rows.get(row) || '') + cellOf(address, value));
    }
    const data = [...rows].map(([row, xml]) => `<row r="${row}">${xml}</row>`).join('');
    const number = index + 1;
    zip.file(
      `xl/worksheets/sheet${number}.xml`,
      `<worksheet ${MAIN}>${cols}<sheetData>${data}</sheetData>${rules}${drawing ? '<drawing r:id="d1"/>' : ''}</worksheet>`
    );
    const rels = [];
    if (table) {
      const [ref, columns] = table;
      const xml = columns
        .map((name, at) => `<tableColumn id="${at + 1}" name="${name}"/>`)
        .join('');
      zip.file(
        `xl/tables/table${number}.xml`,
        `<table ${MAIN} id="${number}" name="Table${number}" displayName="Table${number}" ref="${ref}"><tableColumns count="${columns.length}">${xml}</tableColumns></table>`
      );
      rels.push(['t1', 'table', `../tables/table${number}.xml`]);
    }
    if (drawing) {
      zip.file(`xl/drawings/drawing${number}.xml`, drawing);
      rels.push(['d1', 'drawing', `../drawings/drawing${number}.xml`]);
    }
    rels.push(...(sheet.rels || []));
    if (rels.length) zip.file(`xl/worksheets/_rels/sheet${number}.xml.rels`, relsOf(rels));
  });
  const list = sheets
    .map(
      ({ name }, at) =>
        `<sheet name="${name || `Sheet${at + 1}`}" sheetId="${at + 1}" r:id="s${at + 1}"/>`
    )
    .join('');
  const defined = Object.entries(names)
    .map(([name, formula]) => `<definedName name="${name}">${xmlEscape(formula)}</definedName>`)
    .join('');
  zip.file(
    'xl/workbook.xml',
    `<workbook ${MAIN}><sheets>${list}</sheets>${defined ? `<definedNames>${defined}</definedNames>` : ''}</workbook>`
  );
  zip.file(
    'xl/sharedStrings.xml',
    `<sst ${MAIN}>${strings.map(xml => `<si>${xml}</si>`).join('')}</sst>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    relsOf([
      ...sheets.map((_, at) => [`s${at + 1}`, 'worksheet', `worksheets/sheet${at + 1}.xml`]),
      ['ss', 'sharedStrings', 'sharedStrings.xml'],
      ...bookRels
    ])
  );
  zip.file('_rels/.rels', relsOf([['r1', 'officeDocument', 'xl/workbook.xml']]));
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
  );
  for (const [name, content] of Object.entries(extra)) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}

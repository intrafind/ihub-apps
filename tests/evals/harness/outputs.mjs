// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Reads the files a harness made, so the checks and the blind reader see what is in them. */

import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));

const TEXT = new Set(['.md', '.txt', '.csv', '.json', '.html', '.py', '.js', '.svg', '.eml']);

function readWorkbook(buffer) {
  const XLSX = require('xlsx');
  const book = XLSX.read(buffer, { type: 'buffer', cellFormula: true, sheetStubs: true });
  const formulas = [];
  const values = [];
  const text = [];
  for (const name of book.SheetNames) {
    text.push(`# ${name}`);
    for (const [ref, cell] of Object.entries(book.Sheets[name])) {
      if (ref.startsWith('!')) continue;
      if (cell.f) formulas.push(cell.f);
      else if (cell.v === undefined) continue;
      else values.push(cell.v);
      text.push(`${ref}: ${cell.f ? `=${cell.f}` : cell.v}`);
    }
  }
  return { sheets: book.SheetNames, formulas, values, text: text.join('\n') };
}

/**
 * @param {string} name
 * @param {Buffer} buffer
 * @returns {Promise<{name: string, bytes: number, text?: string, sheets?: string[], formulas?: string[], values?: any[], unreadable?: string}>}
 */
export async function readOutput(name, buffer) {
  const file = { name, bytes: buffer.length };
  const extension = path.extname(name).toLowerCase();
  try {
    if (extension === '.xlsx') return { ...file, ...readWorkbook(buffer) };
    if (extension === '.docx') {
      const { value } = await require('mammoth').extractRawText({ buffer });
      return { ...file, text: value };
    }
    if (TEXT.has(extension)) return { ...file, text: buffer.toString('utf8') };
  } catch (error) {
    return { ...file, unreadable: error.message };
  }
  return file;
}

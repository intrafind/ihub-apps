// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Excel saves "CSV" in Windows-1252 and "Unicode text" in UTF-16: no umlaut may get lost. */
import { TextDecoder } from 'node:util';

global.TextDecoder ??= TextDecoder;

jest.mock('../../../client/src/api/endpoints/config', () => ({
  fetchMimetypesConfig: jest.fn(async () => ({ categories: {}, mimeTypes: {} })),
  fetchPlatformConfig: jest.fn(async () => ({ features: [] }))
}));

const { readTextFile } = require('../../../client/src/features/upload/utils/fileProcessing');

const TEXT = 'Müller & Söhne;12,50 €';
const windows = Uint8Array.from([...TEXT], c => (c === '€' ? 0x80 : c.charCodeAt(0)));

it.each([
  ['UTF-8', [Buffer.from(TEXT, 'utf8')]],
  ['UTF-8 with a mark', [Uint8Array.of(0xef, 0xbb, 0xbf), Buffer.from(TEXT, 'utf8')]],
  ['UTF-16 with a mark', [Uint8Array.of(0xff, 0xfe), Buffer.from(TEXT, 'utf16le')]],
  ['Windows-1252', [windows]]
])('reads a text file in %s', async (_name, parts) => {
  expect(await readTextFile(new File(parts, 'payments.csv'))).toBe(TEXT);
});

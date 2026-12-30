// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Excel saves "CSV" in Windows-1252 and "Unicode text" in UTF-16: no umlaut may get lost. */
import { TextDecoder } from 'node:util';

global.TextDecoder ??= TextDecoder;

jest.mock('../../../client/src/api/endpoints/config', () => ({
  fetchMimetypesConfig: jest.fn(async () => ({ categories: {}, mimeTypes: {} })),
  fetchPlatformConfig: jest.fn(async () => ({ features: [] }))
}));

const {
  looksLikeBinaryText,
  readTextFile
} = require('../../../client/src/features/upload/utils/fileProcessing');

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

it('keeps valid UTF-8 whose letters were lost before', async () => {
  const text = 'M\uFFFDller GmbH;12.50';
  expect(await readTextFile(new File([Buffer.from(text, 'utf8')], 'payments.csv'))).toBe(text);
});

it('keeps the umlauts of UTF-8 with one damaged letter', async () => {
  const parts = [Buffer.from('Müller;Söhne;M', 'utf8'), Uint8Array.of(0xc3), Buffer.from('ller')];
  expect(await readTextFile(new File(parts, 'a.csv'))).toBe('Müller;Söhne;M\uFFFDller');
});

it('reads a file with the UTF-8 mark as UTF-8, also when a letter is damaged', async () => {
  const parts = [Uint8Array.of(0xef, 0xbb, 0xbf), Buffer.from('M'), Uint8Array.of(0xfc, 0x6c)];
  expect(await readTextFile(new File(parts, 'a.csv'))).toBe('M\uFFFDl');
});

it('still sees that a file is binary', async () => {
  const bytes = Uint8Array.from({ length: 400 }, (_, i) => 1 + ((i * 97) % 255));
  expect(looksLikeBinaryText(await readTextFile(new File([bytes], 'x.dat')))).toBe(true);
});

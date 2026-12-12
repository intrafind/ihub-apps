// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The old iFinder pickers are gone from the client (plan 5.2 S6c: "no client
 * code references `/api/projects/pickers/ifinder/*`"). The iFinder browser
 * reads E1–E4 under `/api/integrations/ifinder/` and adds through E5/E6; the
 * old picker routes are removed on the server in the same release (D-1, D-10).
 *
 * The scan covers every client bundle (`client/src`, the Office add-in, the
 * browser extension, the Nextcloud app) and `client/index.html`, and matches
 * the path however it is written: `pickers/ifinder`, an escaped slash, or the
 * two halves joined by a template or `+`.
 */
import fs from 'fs';
import path from 'path';

const ROOTS = ['client/src', 'client/office', 'client/extension', 'client/nextcloud'].map(dir =>
  path.resolve(dir)
);
const FILES = [path.resolve('client/index.html')];
const SOURCE = /\.(js|jsx|mjs|cjs|ts|tsx|html)$/;

/** Every source file below `dir`, without dependencies and build output. */
function sourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'build'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (SOURCE.test(entry.name)) out.push(full);
  }
  return out;
}

/** The old routes, written directly or with an escaped slash. */
const OLD_ROUTE = /pickers\s*(?:\/|\\\/)\s*ifinder/i;
/** The old picker functions of the client API, by name. */
const OLD_FUNCTIONS =
  /\b(searchPickerIFinder|fetchPickerIFinderProfiles|searchProjectPickerIFinder|fetchProjectPickerIFinderProfiles|IFinderDocumentPicker)\b/;

/**
 * The saved-search picker of the old "iFinder search" tab and its profile
 * helpers (plan 5.2 S7): a saved search is kept and edited in the browser.
 */
const OLD_SEARCH_PICKER =
  /\b(IFinderQueryPicker|IFinderProfileSelect|useInitialProfile|initialProfile)\b/;

describe('the old iFinder picker routes are gone from the client (S6c)', () => {
  const files = [...ROOTS.flatMap(root => sourceFiles(root)), ...FILES];

  test('Given the client sources, then the scan finds them (it works)', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toEqual(
      expect.arrayContaining([path.resolve('client/src/api/endpoints/projects.js')])
    );
  });

  test('Given every client source, then none names /api/projects/pickers/ifinder/*', () => {
    const offenders = files
      .filter(file => OLD_ROUTE.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });

  test('Given every client source, then none builds the path from "pickers" and "ifinder" parts', () => {
    const joined = /['"`]\/?pickers\/?['"`]\s*\+\s*['"`]\/?ifinder|\/pickers\/\$\{[^}]*\}/i;
    const offenders = files
      .filter(file => {
        const text = fs.readFileSync(file, 'utf8');
        return joined.test(text) && /ifinder/i.test(text);
      })
      .map(file => path.relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });

  test('Given every client source, then none keeps the old picker functions or component', () => {
    const offenders = files
      .filter(file => OLD_FUNCTIONS.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });

  test('Given every client source, then none keeps the saved-search picker or its profile helpers (S7)', () => {
    const offenders = files
      .filter(file => OLD_SEARCH_PICKER.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });

  test.each([
    ['/api/projects/pickers/ifinder/search', true],
    ['projects\\/pickers\\/ifinder\\/profiles', true],
    ['`${base}/pickers/iFinder/search`', true],
    ['/api/integrations/ifinder/profiles', false],
    ['/api/projects/pickers/pages', false]
  ])('Given %p, then the route pattern says %p', (text, matches) => {
    expect(OLD_ROUTE.test(text)).toBe(matches);
  });
});

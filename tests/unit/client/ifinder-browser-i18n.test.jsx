// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of the iFinder browser (frontend.md 1.15), in English and German.
 *
 * `translation-keys-exist.test.jsx` reads only literal first arguments of
 * `t()`, and only in English. The browser also picks keys from maps (notice
 * kinds, file types, date presets, preview metadata) and passes plural keys
 * (`_one` / `_other`). So this test checks, in both languages:
 *
 * - every string in the feature folder that names a key under `ifinderBrowser.`;
 * - every value of the exported key maps;
 * - every key of the frontend.md 1.15 table that S6b core, S6c and S7 own (all
 *   of them except the question above the two review cards and "Also add the
 *   selected documents", which belong to the cards variant of the review that
 *   O2 did not choose, and the limits panel with the token estimate and the
 *   restricted-document count, which no slice has delivered yet: see the S6c
 *   and S7 traceability, "Left open");
 * - that English and German use the same `{{placeholders}}`, and that German
 *   addresses the user with "Sie", never "du".
 */
import fs from 'fs';
import path from 'path';
import { tokenize } from 'espree';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const FEATURE = path.resolve('client/src/features/ifinder-browser');
const LOCALES = { en, de };

const { NOTICES } = require('../../../client/src/features/ifinder-browser/errorStates');
const {
  FILE_TYPE_KEYS
} = require('../../../client/src/features/ifinder-browser/components/FileTypeTile');
const {
  DATE_PRESET_KEYS
} = require('../../../client/src/features/ifinder-browser/components/IFinderFilterChips');
const {
  PREVIEW_META_KEYS
} = require('../../../client/src/features/ifinder-browser/components/IFinderPreviewPane');
const { REASON_KEYS } = require('../../../client/src/features/ifinder-browser/review/outcome');

const KEY_MAPS = {
  NOTICES: Object.values(NOTICES).flatMap(notice =>
    [notice.titleKey, notice.bodyKey, notice.actionKey].filter(Boolean)
  ),
  FILE_TYPE_KEYS: Object.values(FILE_TYPE_KEYS),
  DATE_PRESET_KEYS: Object.values(DATE_PRESET_KEYS),
  PREVIEW_META_KEYS: Object.values(PREVIEW_META_KEYS),
  REASON_KEYS: Object.values(REASON_KEYS)
};

/**
 * Keys of 1.15 that are not there yet: the question and "Also add the selected
 * documents" of the review's cards variant (O2 chose the link, S7), and the
 * limits panel of the review with the token estimate and the count of
 * restricted documents (left open by S6c, which shows the project's usage bar).
 */
const LATER = [
  /^ifinderBrowser\.review\.(question|alsoAdd)$/,
  /^ifinderBrowser\.review\.(limits|projectDocuments|estimate|estimateNote|estimateCut|restricted)$/
];

const lookup = (dictionary, key) => key.split('.').reduce((node, part) => node?.[part], dictionary);

/** The texts a key stands for: itself, or its `_one` and `_other` forms. */
function textsOf(dictionary, key) {
  const text = lookup(dictionary, key);
  if (typeof text === 'string') return [text];
  const one = lookup(dictionary, `${key}_one`);
  const other = lookup(dictionary, `${key}_other`);
  return typeof one === 'string' && typeof other === 'string' ? [one, other] : null;
}

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Every string literal of the feature folder that names a key under `ifinderBrowser.`. */
function literalKeys() {
  const keys = new Set();
  for (const file of sourceFiles(FEATURE)) {
    const tokens = tokenize(fs.readFileSync(file, 'utf8'), {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true }
    });
    for (const token of tokens) {
      if (token.type !== 'String') continue;
      const value = token.value.slice(1, -1);
      if (/^ifinderBrowser\.[A-Za-z0-9_.]+$/.test(value)) keys.add(value);
    }
  }
  return [...keys].sort();
}

/** The keys of the frontend.md 1.15 table, with `_one/_other` and `.a` / `.b` rows expanded. */
function tableKeys() {
  const doc = fs.readFileSync(
    path.resolve('concepts/ifinder-project-browser/implementation/frontend.md'),
    'utf8'
  );
  const section = doc.slice(doc.indexOf('### 1.15'), doc.indexOf('### 1.16'));
  const keys = [];
  for (const line of section.split('\n')) {
    const cell = /^\| (`[^|]+`)(?: \([^)]*\))? \|/.exec(line);
    if (!cell) continue;
    const names = [...cell[1].matchAll(/`([^`]+)`/g)].map(match => match[1]);
    let base = null;
    for (const name of names) {
      if (name.startsWith('.')) {
        keys.push(base.replace(/\.[^.]+$/, '') + name);
        continue;
      }
      base = name;
      keys.push(name.replace(/_one\/_other$/, ''));
    }
  }
  return keys.filter(key => !LATER.some(pattern => pattern.test(key)));
}

/** The `{{name}}` placeholders of a text; a format (`{{count, number}}`) counts with its name. */
const placeholdersOf = text =>
  [...text.matchAll(/\{\{(\w+)(?:,\s*(\w+))?\}\}/g)]
    .map(match => (match[2] ? `${match[1]}, ${match[2]}` : match[1]))
    .sort();

describe('iFinder browser texts', () => {
  const literal = literalKeys();
  const fromMaps = Object.entries(KEY_MAPS).flatMap(([map, keys]) => keys.map(key => [map, key]));
  const table = tableKeys();

  test('Given the feature folder, then it names keys (the scan works)', () => {
    expect(literal.length).toBeGreaterThan(80);
    expect(table.length).toBeGreaterThan(100);
    expect(table).toContain('ifinderBrowser.preview.meta.folder');
    expect(table).not.toContain('ifinderBrowser.review.limits');
    // S6c's keys are checked now: the review, the outcome and the project banner.
    expect(table).toEqual(
      expect.arrayContaining([
        'ifinderBrowser.review.submitDocuments',
        'ifinderBrowser.outcome.partial',
        'projects.items.addedFromIFinder'
      ])
    );
    // S7's search review is checked too.
    expect(table).toEqual(
      expect.arrayContaining([
        'ifinderBrowser.review.matchesNow',
        'ifinderBrowser.review.searchCounts',
        'ifinderBrowser.review.backToDocuments',
        'ifinderBrowser.review.submitSearch'
      ])
    );
    expect(table).not.toContain('ifinderBrowser.review.alsoAdd');
  });

  test.each(Object.keys(LOCALES))(
    'Given %s, then every key named in the feature folder is a text',
    locale => {
      const missing = literal.filter(key => !textsOf(LOCALES[locale], key));
      expect(missing).toEqual([]);
    }
  );

  test.each(Object.keys(LOCALES))(
    'Given %s, then every value of every exported key map is a text',
    locale => {
      const missing = fromMaps
        .filter(([, key]) => !textsOf(LOCALES[locale], key))
        .map(([map, key]) => `${map}: ${key}`);
      expect(missing).toEqual([]);
    }
  );

  test.each(Object.keys(LOCALES))(
    'Given %s, then every S6b core, S6c and S7 key of the frontend.md 1.15 table is a text',
    locale => {
      const missing = table.filter(key => !textsOf(LOCALES[locale], key));
      expect(missing).toEqual([]);
    }
  );

  test('Given each key, then English and German use the same placeholders', () => {
    const all = [...new Set([...literal, ...fromMaps.map(([, key]) => key), ...table])];
    const mismatched = all.filter(key => {
      const english = textsOf(en, key);
      const german = textsOf(de, key);
      if (!english || !german) return false;
      const used = texts => [...new Set(texts.flatMap(placeholdersOf))].sort().join(',');
      return used(english) !== used(german);
    });
    expect(mismatched).toEqual([]);
  });

  test('Given the German texts of the browser, then they say "Sie", never "du"', () => {
    const texts = [];
    const walk = node =>
      Object.values(node).forEach(value =>
        typeof value === 'string' ? texts.push(value) : walk(value)
      );
    walk(de.ifinderBrowser);
    const informal = texts.filter(text => /\b(du|dich|dir|dein\w*)\b/i.test(text));
    expect(informal).toEqual([]);
  });

  test('Given the add dialog keys of the browser, then the iFinder tab and titles exist in both languages', () => {
    for (const key of [
      'projects.addItem.tabs.ifinder',
      'projects.addItem.titleDocuments',
      'projects.addItem.toProject'
    ]) {
      expect(textsOf(en, key)).not.toBeNull();
      expect(textsOf(de, key)).not.toBeNull();
    }
  });
});

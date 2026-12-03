// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Specs for scripts/mdbook-search-index.js — rebuilds the breadcrumbs field of the documentation
 * site's search index after `mdbook build`, so it no longer holds every word of every section.
 *
 * The real elasticlunr.js comes with an mdBook build and is not in the repository; these tests use a
 * stand-in with the same interface (Pipeline.load, InvertedIndex.addToken / toJSON).
 *
 * Run: node --test server/tests/mdbook-search-index.test.js
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findSearchIndex,
  formatSearchIndexJs,
  parseSearchIndexJs,
  rebuildBreadcrumbsField,
  tokenize
} from '../../scripts/mdbook-search-index.js';

const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const script = path.join(rootDir, 'scripts', 'mdbook-search-index.js');

/**
 * elasticlunr.js as far as the script uses it. The pipeline drops tokens without a letter or digit
 * (as the trimmer does), drops `the` and strips a final `s`.
 */
const ELASTICLUNR_STANDIN = `
module.exports = {
  Pipeline: {
    load: () => ({
      run: tokens =>
        tokens.filter(t => /\\w/.test(t) && t !== 'the').map(t => t.replace(/s$/, ''))
    })
  },
  InvertedIndex: class {
    constructor() { this.root = { docs: {}, df: 0 }; }
    addToken(token, info) {
      let node = this.root;
      for (const ch of token) node = node[ch] = node[ch] || { docs: {}, df: 0 };
      if (!node.docs[info.ref]) node.df += 1;
      node.docs[info.ref] = { tf: info.tf };
    }
    toJSON() { return { root: this.root }; }
  }
};
`;

/** A search index as mdBook 0.5 writes it, with the polluted breadcrumbs field. */
const sampleSearch = () => ({
  results_options: { limit_results: 30, teaser_word_count: 30 },
  search_options: { bool: 'OR', expand: true, fields: { body: { boost: 1 } } },
  doc_urls: ['admin-ui.html#features', 'releases/5.7.1/index.html#fixes'],
  index: {
    fields: ['title', 'body', 'breadcrumbs'],
    pipeline: ['trimmer', 'stopWordFilter', 'stemmer'],
    ref: 'id',
    version: '0.9.5',
    index: {
      title: { root: { docs: {}, df: 0 } },
      body: { root: { docs: {}, df: 0 } },
      breadcrumbs: {
        root: { docs: {}, df: 0, x: { docs: { 0: { tf: 1 }, 1: { tf: 1 } }, df: 2 } }
      }
    },
    documentStore: {
      save: true,
      docs: {
        0: { id: '0', title: 'Features', body: "It's x and y", breadcrumbs: 'Admin UI » Features' },
        1: {
          id: '1',
          title: 'Fixes',
          body: 'x',
          breadcrumbs: 'Release notes » 5.7.x » Version 5.7.1 » Fixes'
        }
      },
      docInfo: {},
      length: 2
    },
    lang: 'English'
  }
});

let tmp;
before(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'mdbook-search-index-'));
});
after(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** Every token of a field with its documents. */
function postings(field) {
  const out = {};
  const walk = (node, prefix) => {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'docs') {
        if (Object.keys(value).length) out[prefix] = Object.keys(value).sort();
      } else if (key !== 'df') walk(value, prefix + key);
    }
  };
  walk(field.root, '');
  return out;
}

describe('tokenize', () => {
  test('splits as mdBook does: white space and hyphens, lower case, no overlong words', () => {
    assert.deepEqual(tokenize('Admin UI » Add-in\tSign-In'), [
      'admin',
      'ui',
      '»',
      'add',
      'in',
      'sign',
      'in'
    ]);
    assert.deepEqual(tokenize(`short ${'a'.repeat(81)}`), ['short']);
    assert.deepEqual(tokenize(undefined), []);
  });
});

describe('searchindex.js format', () => {
  test('reads and writes the file as mdBook does, quotes and backslashes included', () => {
    const search = sampleSearch();
    const js = formatSearchIndexJs(search);
    assert.ok(js.startsWith("window.search = Object.assign(window.search, JSON.parse('"));
    assert.ok(js.includes("It\\'s"));
    assert.deepEqual(parseSearchIndexJs(js), search);
  });

  test('refuses a file in another format', () => {
    assert.throws(() => parseSearchIndexJs('var x = 1;'), /Unexpected search index format/);
  });
});

describe('rebuildBreadcrumbsField', () => {
  const elasticlunr = (() => {
    const module = { exports: {} };
    new Function('module', ELASTICLUNR_STANDIN)(module);
    return module.exports;
  })();

  test('indexes only the words of each breadcrumb trail', () => {
    const search = rebuildBreadcrumbsField(sampleSearch(), elasticlunr);
    assert.deepEqual(postings(search.index.index.breadcrumbs), {
      admin: ['0'],
      ui: ['0'],
      feature: ['0'],
      release: ['1'],
      note: ['1'],
      '5.7.x': ['1'],
      version: ['1'],
      '5.7.1': ['1'],
      fixe: ['1']
    });
  });

  test('weighs a word by how often it appears in the trail', () => {
    const search = sampleSearch();
    search.index.documentStore.docs['1'].breadcrumbs = 'Fixes » Fixes';
    rebuildBreadcrumbsField(search, elasticlunr);
    const node = search.index.index.breadcrumbs.root.f.i.x.e;
    assert.equal(node.docs['1'].tf, Math.sqrt(2));
    assert.equal(node.df, 1);
  });

  test('leaves the other fields and the stored text alone', () => {
    const original = sampleSearch();
    const search = rebuildBreadcrumbsField(sampleSearch(), elasticlunr);
    assert.deepEqual(search.index.index.body, original.index.index.body);
    assert.deepEqual(search.index.documentStore, original.index.documentStore);
  });

  test('changes nothing when the index does not store the text', () => {
    const search = sampleSearch();
    search.index.documentStore.save = false;
    rebuildBreadcrumbsField(search, elasticlunr);
    assert.deepEqual(search.index.index.breadcrumbs, sampleSearch().index.index.breadcrumbs);
  });
});

describe('the script after mdbook build', () => {
  test('rewrites the search index of an output directory with an html/ subdirectory', () => {
    const html = path.join(tmp, 'book', 'html');
    mkdirSync(html, { recursive: true });
    writeFileSync(path.join(html, 'elasticlunr-0123abcd.min.js'), ELASTICLUNR_STANDIN);
    const file = path.join(html, 'searchindex-89abcdef.js');
    writeFileSync(file, formatSearchIndexJs(sampleSearch()));
    assert.equal(findSearchIndex(path.join(tmp, 'book')).file, file);

    const result = spawnSync(process.execPath, [script, path.join(tmp, 'book')]);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.match(result.stdout.toString(), /Search index: .* MB → .* MB/);
    const search = parseSearchIndexJs(readFileSync(file, 'utf8'));
    assert.deepEqual(postings(search.index.index.breadcrumbs).admin, ['0']);
    assert.equal(postings(search.index.index.breadcrumbs).x, undefined);
  });

  test('does nothing when there is no search index', () => {
    const empty = path.join(tmp, 'empty');
    mkdirSync(empty);
    const result = spawnSync(process.execPath, [script, empty]);
    assert.equal(result.status, 0);
    assert.match(result.stdout.toString(), /nothing to do/);
  });

  test('runs after mdbook build in npm run docs:build', () => {
    const pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    assert.match(
      pkg.scripts['docs:build'],
      /mdbook build && node \.\.\/scripts\/mdbook-search-index\.js book/
    );
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rules of the real-server iFinder browser suite (`tests/e2e-ifinder/`,
 * `npm run test:e2e:ifinder`), checked without a browser or a server:
 *
 * - no spec or helper intercepts a request of the page (`page.route`,
 *   `route.fulfill`, `routeFromHAR`, `routeWebSocket`): the suite exists to run
 *   the browser against the real server, and an intercepted request would
 *   report a flow as working that the server never ran. The mocked tier is
 *   `tests/e2e/ifinder-browser.spec.js`;
 * - the stand-in's index restricts exactly one document of the profile the
 *   specs search, to Ada and the admin, and every call returns a fresh copy (a
 *   reset must undo what a spec changed);
 * - the titles the specs pick result rows by are unique on page 1, and the
 *   total the specs expect is the fixture's;
 * - the walkthrough (`walkthrough.spec.js`, screens and a video) runs on its
 *   own: the suite's projects ignore it, and its config runs nothing else, at
 *   the root deployment only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suiteCorpus } from '../../tests/config/ifinder-e2e-corpus.mjs';
import {
  ADA,
  ADA_ONLY,
  ADMIN,
  FOLDER,
  PAGE1,
  PROFILE,
  TOTAL_HITS
} from '../../tests/config/ifinder-e2e-scenario.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SUITE_DIR = path.join(root, 'tests', 'e2e-ifinder');

/** Every `.js` file of the suite, helpers included. */
function suiteFiles(dir = SUITE_DIR) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return suiteFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

/** Source text without block comments and without lines that are only a line comment. */
const withoutComments = source =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The calls that would answer or replay a request instead of the server. */
const INTERCEPTION = /\.(route|unroute|routeFromHAR|routeWebSocket|fulfill)\s*\(/;

test('no file of tests/e2e-ifinder intercepts a request', () => {
  const files = suiteFiles();
  assert.ok(
    files.some(file => file.endsWith('.spec.js')),
    'the suite was found'
  );
  for (const file of files) {
    const match = INTERCEPTION.exec(withoutComments(fs.readFileSync(file, 'utf8')));
    assert.equal(
      match,
      null,
      `${path.relative(root, file)} must run against the real server (found ${match?.[0]})`
    );
  }
});

test('the rule finds an interception and lets a comment about one pass', () => {
  assert.match(withoutComments(`await page.route('**/api/x', r => r.fulfill({}));`), INTERCEPTION);
  assert.match(withoutComments(`await context.routeFromHAR('x.har');`), INTERCEPTION);
  assert.doesNotMatch(
    withoutComments(`// page.route() is not used here\nconst a = 1;`),
    INTERCEPTION
  );
});

test('the stand-in restricts one document of the profile, to Ada and the admin', () => {
  const corpus = suiteCorpus();
  const inProfile = new Set(corpus.profileDocuments[PROFILE]);
  const restricted = corpus.documents.filter(
    document => inProfile.has(document.id) && document.readers
  );
  assert.deepEqual(
    restricted.map(document => [document.id, document.readers]),
    [[ADA_ONLY.documentId, [ADA.email, ADMIN.email]]]
  );
  assert.equal(inProfile.size, TOTAL_HITS);
});

test('the stand-in lists folders: the levels the specs open, with their counts (S8)', () => {
  const corpus = suiteCorpus();
  // Without it the stand-in answers getfacetentries with "Invalid action" and the browser hides
  // the Folder group.
  assert.deepEqual(corpus.facetEntries, {});
  const inProfile = new Set(corpus.profileDocuments[PROFILE]);
  const documents = corpus.documents.filter(entry => inProfile.has(entry.id));
  // A document carries each folder of its path as a value: "SharePoint", "SharePoint\x1fEinkauf", …
  const holds = (document, path) => document.fields.navigationTree.includes(path.join('\x1f'));
  /** The subfolders of `path`, most documents first, as the stand-in lists them. */
  const childrenOf = path => {
    const counts = new Map();
    for (const document of documents) {
      for (const value of document.fields.navigationTree) {
        const levels = value.split('\x1f');
        if (levels.length !== path.length + 1) continue;
        if (path.some((name, index) => levels[index] !== name)) continue;
        const name = levels.at(-1);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return [...counts]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([name, count]) => ({ name, count }));
  };
  const countOf = path => documents.filter(document => holds(document, path)).length;

  assert.deepEqual(childrenOf([]), FOLDER.top);
  for (const level of FOLDER.opened) {
    assert.equal(countOf(level.path), level.count, level.path.join(' › '));
    assert.deepEqual(childrenOf(level.path), level.children, level.path.join(' › '));
  }
  // Each opened folder is inside the one before; the chosen one is a subfolder of the last.
  FOLDER.opened.forEach((level, index) => assert.equal(level.path.length, index + 1));
  const deepest = FOLDER.opened.at(-1);
  assert.deepEqual(FOLDER.chosen.path.slice(0, -1), deepest.path);
  // The specs reach it with one ↓ from the first subfolder.
  const chosenName = FOLDER.chosen.path.at(-1);
  assert.equal(
    deepest.children.findIndex(child => child.name === chosenName),
    1
  );
  assert.equal(countOf(FOLDER.chosen.path), FOLDER.chosen.count);
  assert.equal(countOf(FOLDER.leaf.path), FOLDER.leaf.count);
  assert.deepEqual(childrenOf(FOLDER.leaf.path), []);
  assert.deepEqual(FOLDER.leaf.path.slice(0, -1), deepest.path);
});

test('each call returns a fresh index, so a reset undoes a change', () => {
  const first = suiteCorpus();
  first.documents[0].title = 'changed';
  assert.notEqual(suiteCorpus().documents[0].title, 'changed');
});

test('the titles the specs pick rows by are unique on page 1', () => {
  // Row 0's title is part of row 1's; the specs take the first match for it.
  for (const hit of PAGE1.slice(1)) {
    assert.equal(
      PAGE1.filter(other => other.title.includes(hit.title)).length,
      1,
      `"${hit.title}" names one row`
    );
  }
});

test('the walkthrough runs on its own, never as part of the suite', async () => {
  const suite = (await import('../../tests/config/playwright.ifinder.config.js')).default;
  const walkthrough = (await import('../../tests/config/playwright.ifinder-walkthrough.config.js'))
    .default;
  assert.ok(fs.existsSync(path.join(SUITE_DIR, 'walkthrough.spec.js')), 'the walkthrough exists');
  assert.equal(suite.testIgnore, 'walkthrough.spec.js');
  assert.deepEqual(
    suite.projects.map(project => project.name),
    ['root', 'subpath']
  );
  assert.equal(walkthrough.testMatch, 'walkthrough.spec.js');
  assert.deepEqual(
    walkthrough.projects.map(project => [project.name, project.metadata.basePath]),
    [['walkthrough', '']]
  );
});

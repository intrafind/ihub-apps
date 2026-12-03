// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Specs for scripts/mdbook-release-notes.js — the mdBook preprocessor that publishes docs/releases/
 * on the documentation site: one page per release, laid out like What's New, with links between
 * release files pointing at the pages.
 *
 * Run: node --test server/tests/mdbook-release-notes.test.js
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PART_TITLE,
  buildReleaseNotesItems,
  insertItems,
  lastNumber,
  readReleases,
  renderReleasePage,
  rewriteReleaseLink
} from '../../scripts/mdbook-release-notes.js';

const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const script = path.join(rootDir, 'scripts', 'mdbook-release-notes.js');

const assertContains = (text, part) =>
  assert.ok(text.includes(part), `expected the page to contain ${JSON.stringify(part)}`);

let tmp;
let releasesDir;

const write = (version, file, content) => {
  mkdirSync(path.join(releasesDir, version), { recursive: true });
  writeFileSync(path.join(releasesDir, version, file), content);
};

before(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'mdbook-release-notes-'));
  releasesDir = path.join(tmp, 'releases');
  write(
    '5.7.1',
    'features.md',
    [
      '# New features',
      '',
      '## Highlights',
      '',
      'The big picture. Read the [upgrade checklist](breaking-changes.md#upgrade-checklist).',
      '',
      '## Chat: a new chip',
      '',
      '**For:** users',
      '',
      '### How it works',
      '',
      'See the [fix](fixes.md#chat-fixed) and [the docs](../../chat.md).',
      '',
      '```md',
      '## not a heading [link](fixes.md)',
      '```',
      ''
    ].join('\n')
  );
  write(
    '5.7.1',
    'breaking-changes.md',
    ['# Breaking changes', '', '## Upgrade checklist', '', 'Do this first.', ''].join('\n')
  );
  write('5.7.1', 'fixes.md', ['# Fixes', '', '## Chat fixed', '', 'Fixed.', ''].join('\n'));
  write(
    '5.7.2',
    'fixes.md',
    [
      '# Fixes',
      '',
      '## Another fix',
      '',
      'Follows [the chip](../5.7.1/features.md#chat-a-new-chip) from [5.7.1](../5.7.1/fixes.md).',
      ''
    ].join('\n')
  );
  write('5.6.4', 'fixes.md', ['# Fixes', '', '## Old fix', '', 'Fixed long ago.', ''].join('\n'));
  write(
    'next',
    'features.md',
    ['# New features', '', '## Coming soon', '', 'Soon.', ''].join('\n')
  );
  write('next', 'fixes.md', '# Fixes\n');
  // A release directory with no entries gets no page.
  write('5.6.5', 'fixes.md', '# Fixes\n');
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('readReleases', () => {
  test('reads releases newest first, unreleased first, and skips empty ones', () => {
    const releases = readReleases(releasesDir);
    assert.deepEqual(
      releases.map(release => release.version),
      ['next', '5.7.2', '5.7.1', '5.6.4']
    );
  });

  test('takes the highlights out of the counted features', () => {
    const release = readReleases(releasesDir).find(r => r.version === '5.7.1');
    assert.equal(release.highlights.id, 'highlights');
    assert.deepEqual(
      [release.counts.breakingChanges, release.counts.features, release.counts.fixes],
      [1, 1, 1]
    );
  });

  test('returns nothing for a missing directory', () => {
    assert.deepEqual(readReleases(path.join(tmp, 'missing')), []);
  });
});

describe('rewriteReleaseLink', () => {
  const anchors = new Map([
    [
      '5.7.1',
      new Map([
        ['chatanewchip', 'chat-a-new-chip'],
        ['fixes', 'fixes']
      ])
    ],
    ['5.7.2', new Map()]
  ]);

  test('points a link to another section of the same release into the page', () => {
    assert.equal(
      rewriteReleaseLink('features.md#chat-a-new-chip', '5.7.1', anchors),
      '#chat-a-new-chip'
    );
    assert.equal(rewriteReleaseLink('./fixes.md', '5.7.1', anchors), '#fixes');
  });

  test('points a link to another release at its page, matching the fragment loosely', () => {
    assert.equal(
      rewriteReleaseLink('../5.7.1/features.md#chat--a-new-chip', '5.7.2', anchors),
      '../5.7.1/index.md#chat-a-new-chip'
    );
    assert.equal(
      rewriteReleaseLink('../5.7.1/fixes.md', '5.7.2', anchors),
      '../5.7.1/index.md#fixes'
    );
  });

  test('leaves documentation, image and external links alone', () => {
    for (const target of [
      '../../chat.md',
      '../../assets/screenshots/releases/chip.png',
      'https://example.com/a.md',
      '../9.9.9/features.md'
    ]) {
      assert.equal(rewriteReleaseLink(target, '5.7.1', anchors), target);
    }
  });
});

describe('renderReleasePage', () => {
  // Pages are rendered through buildReleaseNotesItems, which knows every release's ids.
  const releasePage = version => {
    const series = buildReleaseNotesItems(readReleases(releasesDir)).find(
      item => item.Chapter?.name === `${version.split('.').slice(0, 2).join('.')}.x`
    );
    return series.Chapter.sub_items.find(item => item.Chapter.name === `Version ${version}`).Chapter
      .content;
  };

  test('lays a release out like What’s New with stable heading ids', () => {
    const page = releasePage('5.7.1');

    const headings = page
      .split('\n')
      .filter(line => /^#{1,3} /.test(line) && !line.includes('not a heading'));
    assert.deepEqual(headings, [
      '# Version 5.7.1',
      '## Highlights {#highlights}',
      '## Breaking changes {#breaking-changes}',
      '### Upgrade checklist {#upgrade-checklist}',
      '## New & improved {#new-and-improved}',
      '### Chat: a new chip {#chat-a-new-chip}',
      '## Fixes {#fixes}',
      '### Chat fixed {#chat-fixed}'
    ]);
    assertContains(page, '1 breaking change · 1 new & improved · 1 fix.');
    assertContains(page, '> [!WARNING]');
    // Headings inside an entry move down one level; code blocks stay as written.
    assertContains(page, '#### How it works');
    assertContains(page, '## not a heading [link](fixes.md)');
    // Links between the release's files point into the page; documentation links stay.
    assertContains(page, '[upgrade checklist](#upgrade-checklist)');
    assertContains(page, '[fix](#chat-fixed)');
    assertContains(page, '[the docs](../../chat.md)');
  });

  test('links to another release point at its page', () => {
    const page = releasePage('5.7.2');
    assertContains(page, '[the chip](../5.7.1/index.md#chat-a-new-chip)');
    assertContains(page, '[5.7.1](../5.7.1/index.md#fixes)');
  });

  test('gives duplicate entry titles distinct ids', () => {
    const release = {
      version: '5.7.9',
      highlights: null,
      sections: {
        breakingChanges: { entries: [] },
        features: { entries: [{ id: 'same', title: 'Same', body: 'A' }] },
        fixes: { entries: [{ id: 'same', title: 'Same', body: 'B' }] }
      },
      counts: { breakingChanges: 0, features: 1, fixes: 1, total: 2 }
    };
    const page = renderReleasePage(release, new Map([['5.7.9', new Map()]]));
    assertContains(page, '### Same {#same}');
    assertContains(page, '### Same {#same-2}');
  });
});

describe('buildReleaseNotesItems', () => {
  test('adds a part with the index, unreleased changes and one chapter per series', () => {
    const items = buildReleaseNotesItems(readReleases(releasesDir), 20);
    assert.deepEqual(items[0], { PartTitle: PART_TITLE });
    const chapters = items.slice(1).map(item => item.Chapter);
    assert.deepEqual(
      chapters.map(c => [c.name, c.path, c.number]),
      [
        ['All releases', 'releases/index.md', [20]],
        ['Unreleased', 'releases/next/index.md', [21]],
        ['5.7.x', 'releases/5.7.md', [22]],
        ['5.6.x', 'releases/5.6.md', [23]]
      ]
    );
    const releasesOf57 = chapters[2].sub_items.map(item => item.Chapter);
    assert.deepEqual(
      releasesOf57.map(c => [c.name, c.path, c.number, c.parent_names]),
      [
        ['Version 5.7.2', 'releases/5.7.2/index.md', [22, 1], ['5.7.x']],
        ['Version 5.7.1', 'releases/5.7.1/index.md', [22, 2], ['5.7.x']]
      ]
    );
    assertContains(chapters[0].content, '- [Version 5.7.1](5.7.1/index.md) — ');
  });

  test('adds nothing when there are no release notes', () => {
    assert.deepEqual(buildReleaseNotesItems([]), []);
  });
});

describe('insertItems and lastNumber', () => {
  const book = () => [
    { Chapter: { name: 'A', number: [1] } },
    { PartTitle: 'Developer docs' },
    { Chapter: { name: 'B', number: [7] } },
    { Chapter: { name: 'Intro', number: null } }
  ];

  test('inserts before the named part, or at the end', () => {
    const items = book();
    insertItems(items, [{ PartTitle: 'X' }], 'Developer docs');
    assert.deepEqual(items[1], { PartTitle: 'X' });
    const appended = book();
    insertItems(appended, [{ PartTitle: 'X' }], 'Missing');
    assert.deepEqual(appended.at(-1), { PartTitle: 'X' });
  });

  test('finds the highest top-level section number', () => {
    assert.equal(lastNumber(book()), 7);
    assert.equal(lastNumber([]), 0);
  });
});

describe('the preprocessor as mdBook runs it', () => {
  test('answers the supports check', () => {
    assert.equal(spawnSync(process.execPath, [script, 'supports', 'html']).status, 0);
  });

  test('adds the release notes to the book before the configured part', () => {
    const context = {
      root: tmp,
      config: { book: { src: '.' }, preprocessor: { 'release-notes': { 'before-part': 'Dev' } } }
    };
    const book = {
      items: [{ Chapter: { name: 'Intro', number: [3], sub_items: [] } }, { PartTitle: 'Dev' }]
    };
    const result = spawnSync(process.execPath, [script], {
      input: JSON.stringify([context, book])
    });
    assert.equal(result.status, 0);
    const out = JSON.parse(result.stdout.toString());
    assert.deepEqual(out.items[1], { PartTitle: PART_TITLE });
    assert.equal(out.items[2].Chapter.name, 'All releases');
    assert.deepEqual(out.items[2].Chapter.number, [4]);
    assert.deepEqual(out.items.at(-1), { PartTitle: 'Dev' });
  });

  test('is registered in book.toml', () => {
    const toml = readFileSync(path.join(rootDir, 'docs', 'book.toml'), 'utf8');
    assertContains(toml, 'command = "node ../scripts/mdbook-release-notes.js"');
  });
});

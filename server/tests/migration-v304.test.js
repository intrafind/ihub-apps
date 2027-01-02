// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Migration V304: apps with the former standard web search values get the new ones. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { up, precondition, version } from '../migrations/V304__web_search_reads_three_pages.js';

const FORMER = {
  enabled: true,
  provider: 'auto',
  maxResults: 5,
  extractContent: true,
  contentMaxLength: 3000
};

function contextWith(files) {
  const writes = [];
  return {
    files,
    writes,
    fileExists: async path => Object.keys(files).some(file => file.startsWith(path)),
    listFiles: async directory => Object.keys(files).map(file => file.slice(directory.length + 1)),
    readJson: async path => structuredClone(files[path]),
    writeJson: async (path, data) => {
      writes.push(path);
      files[path] = data;
    },
    log: () => {}
  };
}

test('needs apps', async () => {
  assert.equal(version, '304');
  assert.equal(await precondition(contextWith({})), false);
});

test('the former standard becomes what a fresh install gets', async () => {
  const shipped = JSON.parse(
    await readFile(new URL('../defaults/apps/chat.json', import.meta.url), 'utf8')
  ).websearch;
  const ctx = contextWith({ 'apps/chat.json': { id: 'chat', websearch: { ...FORMER } } });
  await up(ctx);
  const { maxResults, maxPages } = ctx.files['apps/chat.json'].websearch;
  assert.deepEqual([maxResults, maxPages], [shipped.maxResults, shipped.maxPages]);
  await up(ctx);
  assert.equal(ctx.writes.length, 1, 'a second run changes nothing');
});

test('an app with its own values, or a third-party engine, stays', async () => {
  const ctx = contextWith({
    'apps/none.json': { id: 'none' },
    'apps/results.json': { websearch: { ...FORMER, maxResults: 8 } },
    'apps/length.json': { websearch: { ...FORMER, contentMaxLength: 9000 } },
    'apps/excerpts.json': { websearch: { ...FORMER, extractContent: false } },
    'apps/pages.json': { websearch: { ...FORMER, maxPages: 5 } },
    'apps/engine.json': { websearch: { ...FORMER, provider: 'acme' } }
  });
  await up(ctx);
  assert.deepEqual(ctx.writes, []);
});

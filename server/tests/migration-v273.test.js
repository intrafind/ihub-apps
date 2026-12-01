#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V273 specs — the iFinder search app gets a single-line input,
 * unless an admin changed the shipped five-row field.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { up, precondition, version } from '../migrations/V273__ifinder_search_singleline_input.js';

const APP_FILE = 'apps/ifinder-search.json';

const SHIPPED_INPUT = {
  type: 'multiline',
  rows: 5,
  microphone: { enabled: true, mode: 'manual', showTranscript: true }
};

function fakeCtx(files) {
  const logs = [];
  return {
    files,
    logs,
    fileExists: async p => p in files,
    readJson: async p => JSON.parse(JSON.stringify(files[p])),
    writeJson: async (p, d) => {
      files[p] = d;
    },
    log: m => logs.push(m),
    warn: m => logs.push(m)
  };
}

test('version is 273', () => {
  assert.equal(version, '273');
});

test('precondition is false when the app does not exist', async () => {
  assert.equal(await precondition(fakeCtx({})), false);
  assert.equal(await precondition(fakeCtx({ [APP_FILE]: { id: 'ifinder-search' } })), true);
});

test('the shipped five-row input becomes a single line, nothing else changes', async () => {
  const ctx = fakeCtx({ [APP_FILE]: { id: 'ifinder-search', inputMode: SHIPPED_INPUT } });

  await up(ctx);

  assert.deepEqual(ctx.files[APP_FILE], {
    id: 'ifinder-search',
    inputMode: { ...SHIPPED_INPUT, type: 'singleline' }
  });
});

test('an input an admin changed, or none at all, is left alone', async () => {
  for (const app of [
    { id: 'ifinder-search', inputMode: { ...SHIPPED_INPUT, rows: 8 } },
    { id: 'ifinder-search', inputMode: { ...SHIPPED_INPUT, type: 'singleline' } },
    { id: 'ifinder-search', inputMode: { microphone: { enabled: false } } },
    { id: 'ifinder-search' }
  ]) {
    const ctx = fakeCtx({ [APP_FILE]: app });

    await up(ctx);

    assert.deepEqual(ctx.files[APP_FILE], app);
    assert.equal(ctx.logs.length, 0);
  }
});

#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V271 specs — seeding `startPage.sidebarChatsCount` in ui.json.
 *
 * The sidebar's Recents section is now configurable. The migration writes the
 * five chats installs already show, so upgrading changes nothing on screen —
 * and it must never overwrite a value an admin has already set.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { up, precondition, version } from '../migrations/V271__add_sidebar_chats_count.js';
import { setDefault } from '../migrations/utils.js';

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
    setDefault,
    log: m => logs.push(m),
    warn: m => logs.push(m)
  };
}

test('version is 271', () => {
  assert.equal(version, '271');
});

test('precondition is false when ui.json does not exist', async () => {
  assert.equal(await precondition(fakeCtx({})), false);
  assert.equal(await precondition(fakeCtx({ 'config/ui.json': {} })), true);
});

test('an install without the setting gets the current five, and nothing else changes', async () => {
  const ctx = fakeCtx({
    'config/ui.json': {
      title: { en: 'iHub Apps' },
      startPage: { defaultPage: 'start', sidebarAppsCount: 3 }
    }
  });

  await up(ctx);

  assert.deepEqual(ctx.files['config/ui.json'], {
    title: { en: 'iHub Apps' },
    startPage: { defaultPage: 'start', sidebarAppsCount: 3, sidebarChatsCount: 5 }
  });
});

test('a ui.json without a startPage section gets the field', async () => {
  const ctx = fakeCtx({ 'config/ui.json': {} });

  await up(ctx);

  assert.deepEqual(ctx.files['config/ui.json'].startPage, { sidebarChatsCount: 5 });
});

test('a value an admin already configured is preserved, zero included', async () => {
  for (const configured of [9, 0]) {
    const ctx = fakeCtx({ 'config/ui.json': { startPage: { sidebarChatsCount: configured } } });

    await up(ctx);

    assert.equal(ctx.files['config/ui.json'].startPage.sidebarChatsCount, configured);
  }
});

test('the migration reports what it did', async () => {
  const ctx = fakeCtx({ 'config/ui.json': {} });
  await up(ctx);
  assert.ok(ctx.logs.some(l => l.includes('startPage.sidebarChatsCount')));
});

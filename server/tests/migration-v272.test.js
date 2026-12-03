#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V272 specs — the iFinder search app loads its skill on every turn.
 *
 * Set only on an app that still lists the skill with skills turned on, and
 * never over an `autoActivate` an admin has set.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  up,
  precondition,
  version
} from '../migrations/V272__ifinder_search_autoactivate_skill.js';

const APP_FILE = 'apps/ifinder-search.json';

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

function shippedApp(skillSettings = { enabled: true }) {
  return { id: 'ifinder-search', skills: ['ifinder-search'], skillSettings };
}

test('version is 272', () => {
  assert.equal(version, '272');
});

test('precondition is false when the app does not exist', async () => {
  assert.equal(await precondition(fakeCtx({})), false);
  assert.equal(await precondition(fakeCtx({ [APP_FILE]: shippedApp() })), true);
});

test('the shipped app gets autoActivate and nothing else changes', async () => {
  const ctx = fakeCtx({ [APP_FILE]: shippedApp() });

  await up(ctx);

  assert.deepEqual(ctx.files[APP_FILE], shippedApp({ enabled: true, autoActivate: true }));
});

test('an autoActivate an admin set is preserved', async () => {
  for (const configured of [false, true]) {
    const app = shippedApp({ enabled: true, autoActivate: configured });
    const ctx = fakeCtx({ [APP_FILE]: app });

    await up(ctx);

    assert.equal(ctx.files[APP_FILE].skillSettings.autoActivate, configured);
  }
});

test('an app with skills turned off or without the skill is left alone', async () => {
  for (const app of [
    shippedApp({ enabled: false }),
    { id: 'ifinder-search', skills: ['ifinder-search'] },
    { id: 'ifinder-search', skills: ['other'], skillSettings: { enabled: true } },
    { id: 'ifinder-search', skillSettings: { enabled: true } }
  ]) {
    const ctx = fakeCtx({ [APP_FILE]: app });

    await up(ctx);

    assert.deepEqual(ctx.files[APP_FILE], app);
    assert.equal(ctx.logs.length, 0);
  }
});

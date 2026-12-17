// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V282 specs — dynamic client registration gets its approval
 * settings, with `auto` so that upgrades behave as before.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { up, precondition, version } from '../migrations/V282__add_oauth_dcr_approval_defaults.js';

const PLATFORM = 'config/platform.json';

function fakeCtx(files) {
  const logs = [];
  let writes = 0;
  return {
    files,
    logs,
    get writes() {
      return writes;
    },
    fileExists: async p => p in files,
    readJson: async p => JSON.parse(JSON.stringify(files[p])),
    writeJson: async (p, d) => {
      writes += 1;
      files[p] = d;
    },
    log: m => logs.push(m),
    warn: m => logs.push(m)
  };
}

test('version is 282', () => {
  assert.equal(version, '282');
});

test('precondition needs platform.json', async () => {
  assert.equal(await precondition(fakeCtx({})), false);
  assert.equal(await precondition(fakeCtx({ [PLATFORM]: {} })), true);
});

test('adds auto approval and the claude.ai host to an existing dcr section', async () => {
  const ctx = fakeCtx({ [PLATFORM]: { oauth: { dcr: { enabled: true, maxClients: 50 } } } });

  await up(ctx);

  assert.deepEqual(ctx.files[PLATFORM].oauth.dcr, {
    enabled: true,
    maxClients: 50,
    approvalMode: 'auto',
    autoApproveRedirectHosts: ['claude.ai']
  });
});

test('keeps values an administrator already set', async () => {
  const dcr = { enabled: true, approvalMode: 'approval', autoApproveRedirectHosts: [] };
  const ctx = fakeCtx({ [PLATFORM]: { oauth: { dcr: { ...dcr } } } });

  await up(ctx);

  assert.deepEqual(ctx.files[PLATFORM].oauth.dcr, dcr);
  assert.equal(ctx.writes, 0);
});

test('leaves an installation without a dcr section alone', async () => {
  for (const platform of [{}, { oauth: {} }, { oauth: { dcr: null } }]) {
    const ctx = fakeCtx({ [PLATFORM]: platform });
    await up(ctx);
    assert.deepEqual(ctx.files[PLATFORM], platform);
    assert.equal(ctx.writes, 0);
  }
});

test('running twice changes nothing the second time', async () => {
  const ctx = fakeCtx({ [PLATFORM]: { oauth: { dcr: { enabled: false } } } });
  await up(ctx);
  const after = structuredClone(ctx.files[PLATFORM]);
  await up(ctx);
  assert.deepEqual(ctx.files[PLATFORM], after);
  assert.equal(ctx.writes, 1);
});

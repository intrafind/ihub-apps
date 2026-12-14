// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A best-effort loader (`emptyOnError`) that throws at boot leaves its empty
 * fallback in the cache. A reader must be able to tell that fallback from data
 * that was read: an empty agent-profile list after a failed load is not "every
 * agent was deleted" (the job claim would end every queued agent job).
 * `configCache.loadFailed(key)` says so until a later load succeeds.
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-cache-fail-')));
fsSync.mkdirSync(path.join(ROOT, 'contents', 'config'), { recursive: true });
fsSync.mkdirSync(path.join(ROOT, 'contents', 'agents', 'profiles'), { recursive: true });
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { default: configCache } = await import('../configCache.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');

const AGENTS_KEY = 'config/agents.json';
const PROJECTS_KEY = 'config/projects.json';

/** Run `fn` while the store fails to list the agent profiles, and only those. */
async function withAgentListingFailing(fn) {
  const listDocuments = configStore.listDocuments;
  configStore.listDocuments = async function (target, ...rest) {
    if (String(target).startsWith('agents')) throw new Error('storage unavailable');
    return listDocuments.call(this, target, ...rest);
  };
  try {
    return await fn();
  } finally {
    configStore.listDocuments = listDocuments;
  }
}

before(async () => {
  await withAgentListingFailing(() => configCache.initialize());
});

after(async () => {
  configCache.clear();
  await fs.rm(ROOT, { recursive: true, force: true });
});

describe('an emptyOnError entry whose load failed at boot', () => {
  it('holds the empty fallback and is marked as failed', () => {
    assert.deepEqual(configCache.get(AGENTS_KEY).data, []);
    assert.equal(configCache.loadFailed(AGENTS_KEY), true);
  });

  it('does not mark an entry of the same kind that loaded', () => {
    assert.deepEqual(configCache.get(PROJECTS_KEY).data, []);
    assert.equal(configCache.loadFailed(PROJECTS_KEY), false);
  });

  it('stays marked while refreshes fail, and is cleared by the first that succeeds', async () => {
    await withAgentListingFailing(() => configCache.refreshCacheEntry(AGENTS_KEY));
    assert.equal(configCache.loadFailed(AGENTS_KEY), true, 'a failed refresh keeps the fallback');

    // The directory is still empty, so the successful load reads the same
    // empty list (same ETag): the mark goes anyway, the list is real now.
    await configCache.refreshCacheEntry(AGENTS_KEY);
    assert.equal(configCache.loadFailed(AGENTS_KEY), false);
    assert.deepEqual(configCache.get(AGENTS_KEY).data, []);
  });

  it('is cleared when the entry is stored, and by clear()', () => {
    configCache.loadFailures.add(AGENTS_KEY);
    configCache.setCacheEntry(AGENTS_KEY, [{ id: 'reporter' }]);
    assert.equal(configCache.loadFailed(AGENTS_KEY), false);

    configCache.loadFailures.add(AGENTS_KEY);
    configCache.clear();
    assert.equal(configCache.loadFailed(AGENTS_KEY), false);
  });
});

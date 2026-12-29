// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The wakes of a chat, counted for every server process and across a restart
 * (#4666): two counters over one document store stand for two workers.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FilesystemDocumentStore } from '../../../storage/providers/filesystem/FilesystemDocumentStore.js';
import { AdmissionStore, QUOTA_NAMESPACE } from '../../../services/run/jobs/admission.js';
import {
  SharedWakeCounter,
  WAKE_REFUSAL_CODES,
  wakeScope
} from '../../../services/run/events/wakeLimits.js';

const LIMITS = { maxGenerations: 3, maxWakesPerChatPerHour: 3 };
const HOUR_MS = 60 * 60 * 1000;

let baseDir;
let documents;
let clock;
const now = () => clock;

/** A worker: its own memory, the shared records. */
const worker = (options = {}) =>
  new SharedWakeCounter({
    store: new AdmissionStore({ documents, now }),
    now,
    shared: () => true,
    ...options
  });

before(() => {
  baseDir = mkdtempSync(path.join(os.tmpdir(), 'wake-counter-'));
  documents = new FilesystemDocumentStore({ baseDir });
  clock = Date.parse('2026-01-01T00:00:00Z');
});

after(() => rmSync(baseDir, { recursive: true, force: true }));

describe('the wake rate in storage', () => {
  it('holds over two workers and a restart; the oldest wake falls out after an hour', async () => {
    const a = worker();
    const b = worker();
    const owner = { ownerId: 'user-1' };
    assert.equal((await a.admit('chat-1', 1, LIMITS, owner)).ok, true);
    clock += 1000;
    assert.equal((await b.admit('chat-1', 1, LIMITS, owner)).ok, true);
    clock += 1000;
    // A worker that just started knows nothing itself.
    assert.equal((await worker().admit('chat-1', 1, LIMITS, owner)).ok, true);
    clock += 1000;
    assert.deepEqual(await a.admit('chat-1', 1, LIMITS, owner), {
      ok: false,
      code: WAKE_REFUSAL_CODES.RATE
    });
    assert.deepEqual(await worker().admit('chat-1', 1, LIMITS, owner), {
      ok: false,
      code: WAKE_REFUSAL_CODES.RATE
    });
    // Another chat has its own count.
    assert.equal((await b.admit('chat-2', 1, LIMITS, owner)).ok, true);
    clock += HOUR_MS - 2500;
    assert.equal((await b.admit('chat-1', 1, LIMITS, owner)).ok, true);
  });

  it('takes one of two wakes at once when one place is left', async () => {
    const owner = { ownerId: 'user-2' };
    const one = { maxGenerations: 3, maxWakesPerChatPerHour: 1 };
    const results = await Promise.all([
      worker().admit('chat-3', 1, one, owner),
      worker().admit('chat-3', 1, one, owner)
    ]);
    assert.equal(results.filter(result => result.ok).length, 1);
  });

  it('refuses a generation over the limit without counting it', async () => {
    const a = worker();
    const owner = { ownerId: 'user-3' };
    assert.deepEqual(await a.admit('chat-4', 4, LIMITS, owner), {
      ok: false,
      code: WAKE_REFUSAL_CODES.GENERATION
    });
    const { data } = await new AdmissionStore({ documents, now }).read(
      QUOTA_NAMESPACE,
      wakeScope('chat-4')
    );
    assert.equal(data, null);
  });

  it('files the record under the chat’s owner, without the chat id in its key', async () => {
    await worker().admit('chat-secret-5', 1, LIMITS, { ownerId: 'user-5' });
    const page = await documents.list(QUOTA_NAMESPACE, { limit: 1000, includeData: false });
    const mine = page.items.filter(doc => doc.key.startsWith(wakeScope('chat-secret-5')));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].ownerId, 'user-5');
    assert.ok(!page.items.some(doc => doc.key.includes('chat-secret-5')));
  });

  it('counts in the process without create-only writes, without an owner, or when the store fails', async () => {
    const one = { maxGenerations: 3, maxWakesPerChatPerHour: 1 };
    const local = worker({ shared: () => false });
    assert.equal((await local.admit('chat-6', 1, one, { ownerId: 'user-6' })).ok, true);
    assert.equal((await local.admit('chat-6', 1, one, { ownerId: 'user-6' })).ok, false);
    assert.equal((await worker({ shared: () => false }).admit('chat-6', 1, one)).ok, true);

    const failing = worker({
      store: {
        transition: async () => {
          throw new Error('storage is down');
        }
      }
    });
    assert.equal((await failing.admit('chat-7', 1, one, { ownerId: 'user-7' })).ok, true);
    assert.equal((await failing.admit('chat-7', 1, one, { ownerId: 'user-7' })).ok, false);
  });
});

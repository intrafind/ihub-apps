// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V276 specs — `answers.unverifiedLinks` defaults to `confirm` and
 * keeps a value the admin set.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { up, precondition, version } from '../migrations/V276__answers_unverified_links.js';
import { setDefault } from '../migrations/utils.js';

let baseDir;

function makeCtx(dir) {
  return {
    fileExists: async rel =>
      fs
        .stat(path.join(dir, rel))
        .then(() => true)
        .catch(() => false),
    readJson: async rel => JSON.parse(await fs.readFile(path.join(dir, rel), 'utf8')),
    writeJson: async (rel, data) => {
      await fs.writeFile(path.join(dir, rel), JSON.stringify(data, null, 2), 'utf8');
    },
    setDefault,
    log: () => {},
    warn: () => {}
  };
}

async function runWith(platform) {
  const dir = await fs.mkdtemp(path.join(baseDir, 'case-'));
  await fs.mkdir(path.join(dir, 'config'), { recursive: true });
  await fs.writeFile(path.join(dir, 'config/platform.json'), JSON.stringify(platform), 'utf8');
  const ctx = makeCtx(dir);
  await up(ctx);
  const first = JSON.parse(await fs.readFile(path.join(dir, 'config/platform.json'), 'utf8'));
  await up(ctx); // idempotent
  const second = JSON.parse(await fs.readFile(path.join(dir, 'config/platform.json'), 'utf8'));
  assert.deepEqual(second, first);
  return first;
}

describe('migration V276 — links in answers that no source backs', () => {
  before(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'v276-'));
  });
  after(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  it('has version 276', () => assert.equal(version, '276'));

  it('skips an installation without platform.json', async () => {
    const dir = await fs.mkdtemp(path.join(baseDir, 'empty-'));
    assert.equal(await precondition(makeCtx(dir)), false);
  });

  it('adds confirm and keeps the other settings', async () => {
    const result = await runWith({ defaultLanguage: 'de' });
    assert.deepEqual(result, { defaultLanguage: 'de', answers: { unverifiedLinks: 'confirm' } });
  });

  it('keeps a value the admin set', async () => {
    const result = await runWith({ answers: { unverifiedLinks: 'allow', other: 1 } });
    assert.deepEqual(result.answers, { unverifiedLinks: 'allow', other: 1 });
  });
});

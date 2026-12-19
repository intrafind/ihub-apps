// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The shipped secrets guardrail is on only in new installations: an existing
 * installation that gets guardrails.json with an update gets it switched off,
 * and an admin's later choice is never changed by a restart.
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = fsSync.realpathSync(fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-guardrails-')));
const DEFAULTS = path.join(ROOT, 'server', 'defaults', 'config');
fsSync.mkdirSync(DEFAULTS, { recursive: true });
fsSync.writeFileSync(path.join(DEFAULTS, 'platform.json'), '{}');
fsSync.copyFileSync(
  new URL('../defaults/config/guardrails.json', import.meta.url),
  path.join(DEFAULTS, 'guardrails.json')
);
process.env.APP_ROOT_DIR = ROOT;
process.env.CONTENTS_DIR = 'contents';

const { performInitialSetup, isGuardrailsUpdatePending } = await import('../utils/setupUtils.js');

const CONTENTS = path.join(ROOT, 'contents');
const GUARDRAILS = path.join(CONTENTS, 'config', 'guardrails.json');

async function enabledOf(id) {
  const config = JSON.parse(await fs.readFile(GUARDRAILS, 'utf8'));
  return config.guardrails.find(g => g.id === id)?.enabled;
}

describe('guardrails.json on a new installation and on an update', () => {
  beforeEach(async () => {
    await fs.rm(CONTENTS, { recursive: true, force: true });
  });

  it('a new installation starts with the secrets guardrail on', async () => {
    await performInitialSetup();
    assert.equal(await enabledOf('installation-secrets'), true);
  });

  it('an existing installation gets the secrets guardrail switched off', async () => {
    await fs.mkdir(path.join(CONTENTS, 'config'), { recursive: true });
    await fs.writeFile(path.join(CONTENTS, 'config', 'platform.json'), '{}');
    await performInitialSetup();
    assert.equal(await enabledOf('installation-secrets'), false);
    assert.equal(await enabledOf('personal-data'), false);
  });

  it('a restart keeps what the admin chose', async () => {
    await fs.mkdir(path.join(CONTENTS, 'config'), { recursive: true });
    await fs.writeFile(path.join(CONTENTS, 'config', 'platform.json'), '{}');
    await performInitialSetup();
    const config = JSON.parse(await fs.readFile(GUARDRAILS, 'utf8'));
    config.guardrails.find(g => g.id === 'installation-secrets').enabled = true;
    await fs.writeFile(GUARDRAILS, JSON.stringify(config));
    await performInitialSetup();
    assert.equal(await enabledOf('installation-secrets'), true);
  });

  it('an update whose adjustment fails leaves no file, and the next start tries again', async () => {
    const shipped = await fs.readFile(path.join(DEFAULTS, 'guardrails.json'), 'utf8');
    await fs.mkdir(path.join(CONTENTS, 'config'), { recursive: true });
    await fs.writeFile(path.join(CONTENTS, 'config', 'platform.json'), '{}');
    await fs.writeFile(path.join(DEFAULTS, 'guardrails.json'), '{ not json');
    try {
      await performInitialSetup();
      await assert.rejects(fs.access(GUARDRAILS), { code: 'ENOENT' });
      // The missing file then loads as the update's switched-off guardrails.
      assert.equal(isGuardrailsUpdatePending(), true);
      // Handed to cluster workers, which run no setup of their own.
      assert.equal(process.env.IHUB_GUARDRAILS_UPDATE_PENDING, '1');
    } finally {
      await fs.writeFile(path.join(DEFAULTS, 'guardrails.json'), shipped);
    }
    await performInitialSetup();
    assert.equal(isGuardrailsUpdatePending(), false);
    assert.equal(process.env.IHUB_GUARDRAILS_UPDATE_PENDING, undefined);
    assert.equal(await enabledOf('installation-secrets'), false);
    const leftovers = (await fs.readdir(path.join(CONTENTS, 'config'))).filter(name =>
      name.endsWith('.tmp')
    );
    assert.deepEqual(leftovers, []);
  });
});

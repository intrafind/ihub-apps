// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A guardrails.json that cannot be read never turns the secrets guardrail off:
 * a missing file falls back to it, a broken one keeps the last good copy.
 */
import '../helpers/scratchContents.js';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../../configCache.js';

const KEY = 'config/guardrails.json';
const file = path.join(process.env.CONTENTS_DIR, KEY);

const ids = () => (configCache.get(KEY)?.data?.guardrails || []).map(entry => entry.id);

describe('loading guardrails.json', () => {
  after(() => {
    for (const timer of configCache.refreshTimers.values()) clearTimeout(timer);
  });

  it('falls back to the secrets guardrail when the file is missing', async () => {
    await configCache._reloadEntry(KEY);
    assert.deepEqual(ids(), ['installation-secrets']);
  });

  it('keeps the last good copy when the file is not valid JSON', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const good = {
      version: 1,
      guardrails: [
        {
          id: 'installation-secrets',
          name: { en: 'Edited secrets' },
          stages: ['input'],
          detectors: [{ type: 'secrets' }],
          action: 'block',
          message: { en: 'm' },
          appliesTo: { platform: true }
        }
      ]
    };
    fs.writeFileSync(file, JSON.stringify(good));
    await configCache._reloadEntry(KEY);
    assert.deepEqual(ids(), ['installation-secrets']);

    fs.writeFileSync(file, '{ "version": 1, "guardrails": [');
    await configCache._reloadEntry(KEY);
    assert.equal(configCache.get(KEY).data.guardrails[0].name.en, 'Edited secrets');
  });
});

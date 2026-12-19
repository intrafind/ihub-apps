// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V282 specs — the shipped AI-use notice text becomes iFinder's
 * wording; a text an admin changed is kept.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  up,
  precondition,
  version,
  PREVIOUS_TEXT,
  TEXT
} from '../migrations/V282__ai_acknowledgement_ifinder_text.js';
import { FALLBACK_TEXT } from '../services/aiAcknowledgement/aiAcknowledgementService.js';

const PLATFORM = 'config/platform.json';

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

test('version is 282', () => {
  assert.equal(version, '282');
});

test('precondition needs platform.json', async () => {
  assert.equal(await precondition(fakeCtx({})), false);
  assert.equal(await precondition(fakeCtx({ [PLATFORM]: {} })), true);
});

test('the shipped text becomes the new one, the version stays', async () => {
  const ctx = fakeCtx({
    [PLATFORM]: {
      aiAcknowledgement: { enabled: true, requiredVersion: 3, text: { ...PREVIOUS_TEXT } }
    }
  });
  await up(ctx);
  assert.deepEqual(ctx.files[PLATFORM].aiAcknowledgement, {
    enabled: true,
    requiredVersion: 3,
    text: { ...TEXT }
  });
});

test('a language an admin changed is kept, the other one still updated', async () => {
  const ctx = fakeCtx({
    [PLATFORM]: {
      aiAcknowledgement: { text: { en: 'Our own notice.', de: PREVIOUS_TEXT.de, fr: 'Avis.' } }
    }
  });
  await up(ctx);
  assert.deepEqual(ctx.files[PLATFORM].aiAcknowledgement.text, {
    en: 'Our own notice.',
    de: TEXT.de,
    fr: 'Avis.'
  });
});

test('nothing is written without a shipped text', async () => {
  for (const platform of [
    {},
    { aiAcknowledgement: {} },
    { aiAcknowledgement: { text: { en: 'x' } } }
  ]) {
    const ctx = fakeCtx({ [PLATFORM]: platform });
    let written = false;
    ctx.writeJson = async () => {
      written = true;
    };
    await up(ctx);
    assert.equal(written, false);
  }
});

test('the built-in fallback is the same text', () => {
  assert.deepEqual({ ...FALLBACK_TEXT }, { ...TEXT });
});

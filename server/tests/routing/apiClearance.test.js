// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCallClearance } from '../../services/routing/apiClearance.js';
import { modelNotClearedError } from '../../services/inference/errors.js';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = JSON.parse(
  fs.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

const VALID_IBAN = 'DE02 1203 0000 0000 2020 51';
const CLOUD = { id: 'cloud', default: true };
const ONPREM = { id: 'onprem', dataHandling: { maxSensitivity: 'confidential' } };
const MODELS = [CLOUD, ONPREM];

function policyOf(extra = {}) {
  return modelRoutingConfigSchema.parse({ ...shipped, mode: 'enforce', ...extra });
}

function check({ policy = policyOf(), model = CLOUD, text, groups = [], ...rest }) {
  return checkCallClearance({
    policy,
    user: { id: 'u1', groups },
    model,
    models: MODELS,
    messages: [{ role: 'user', content: text }],
    ...rest
  });
}

test('a call to a model cleared for the messages goes', () => {
  assert.equal(check({ text: `Pay ${VALID_IBAN}`, model: ONPREM }), null);
  assert.equal(check({ text: 'Hello' }), null);
});

test('a call to a model that is not cleared is refused with the cleared models', () => {
  assert.deepEqual(check({ text: `Pay ${VALID_IBAN}` }), {
    modelId: CLOUD.id,
    level: 'confidential',
    clearedModels: [ONPREM.id]
  });
});

test('the API never reroutes, even when the chat would', () => {
  const found = check({
    policy: policyOf({ manualSelection: 'reroute' }),
    text: `Pay ${VALID_IBAN}`
  });
  assert.equal(found?.modelId, CLOUD.id);
});

test('the API offers no expert override and no confirmation', () => {
  const policy = policyOf({
    manualSelection: 'warn',
    warnUpToLevel: 'confidential',
    override: { groups: ['experts'], reasonRequired: false }
  });
  assert.equal(
    check({ policy, groups: ['experts'], text: `Pay ${VALID_IBAN}` })?.modelId,
    CLOUD.id
  );
});

test('a stored conversation keeps the level it reached', () => {
  assert.equal(check({ text: 'Thanks', storedLevel: 'confidential' })?.level, 'confidential');
});

test('nothing is checked outside enforce mode, and an app may have its own mode', () => {
  const text = `Pay ${VALID_IBAN}`;
  assert.equal(check({ policy: policyOf({ mode: 'route' }), text }), null);
  assert.equal(check({ policy: null, text }), null);
  const appOff = policyOf({ appModes: { desk: 'observe' } });
  assert.equal(check({ policy: appOff, text, appId: 'desk' }), null);
  assert.notEqual(check({ policy: appOff, text, appId: 'other' }), null);
});

test('the refusal is a 403 with a stable code and the cleared models', () => {
  const error = modelNotClearedError({
    modelId: 'cloud',
    level: 'confidential',
    clearedModels: ['onprem']
  });
  assert.equal(error.status, 403);
  assert.equal(error.code, 'model_not_cleared');
  assert.equal(error.param, 'model');
  assert.deepEqual(error.details, { level: 'confidential', clearedModels: ['onprem'] });
  assert.match(error.message, /onprem/);
  // The message names levels and model ids, never the content.
  assert.doesNotMatch(error.message, /DE02/);
});

test('the named model is checked even when the list or the app leaves it out', () => {
  const app = { id: 'desk', allowedModels: ['onprem'] };
  const found = checkCallClearance({
    policy: policyOf(),
    user: { id: 'u1', groups: [] },
    app,
    model: CLOUD,
    models: [ONPREM],
    messages: [{ role: 'user', content: `Pay ${VALID_IBAN}` }]
  });
  // Never the default or another model in its place.
  assert.equal(found?.modelId, CLOUD.id);
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Enforce mode of automatic model routing (issue #2900, step 6): a model picked
 * by hand must be cleared for the chat's level, and the ways out of a block.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLEARANCE_REFUSAL, enforceManualPick } from '../../services/routing/enforceTurn.js';
import { turnNeeds } from '../../services/routing/routeTurn.js';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = JSON.parse(
  fs.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

const VALID_IBAN = 'DE02 1203 0000 0000 2020 51';
const EMAILS = ['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example', 'e@x.example'];

const CLOUD = { id: 'cloud', default: true };
const INTERNAL = { id: 'internal-model', dataHandling: { maxSensitivity: 'internal' } };
const ONPREM = { id: 'onprem', dataHandling: { maxSensitivity: 'confidential' } };
const MODELS = [CLOUD, INTERNAL, ONPREM];

function policyOf(extra = {}) {
  return modelRoutingConfigSchema.parse({ ...shipped, mode: 'enforce', ...extra });
}

function pick({ policy = policyOf(), text, modelId = CLOUD.id, groups = [], ...rest }) {
  return enforceManualPick({
    policy,
    user: { id: 'u1', groups },
    app: null,
    appId: 'desk',
    models: MODELS,
    modelId,
    messages: [{ role: 'user', content: text }],
    ...rest
  });
}

test('a model cleared for the chat passes and the chat takes the level', () => {
  const result = pick({ text: `Pay ${VALID_IBAN}`, modelId: ONPREM.id });
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(result.pass, {
    modelId: ONPREM.id,
    level: 'confidential',
    heldLevel: 'confidential',
    chatLevel: 'confidential'
  });
});

test('a model that is not cleared is blocked with its ways out', () => {
  const result = pick({ text: `Pay ${VALID_IBAN}` });
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.refusal.code, CLEARANCE_REFUSAL);
  assert.deepEqual(result.refusal.details, {
    modelId: CLOUD.id,
    level: 'confidential',
    because: 'rule',
    kinds: ['iban'],
    clearedModels: [ONPREM.id],
    canOverride: false,
    reasonRequired: true,
    canDismiss: false,
    canConfirm: false,
    canRequestReview: true,
    maskKinds: ['iban']
  });
});

test('the chat level from earlier turns blocks too, and masking cannot help', () => {
  const result = pick({ text: 'Thanks', storedLevel: 'confidential' });
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.refusal.details.because, 'chat');
  assert.equal(result.refusal.details.maskKinds, null);
});

test('an expert sends anyway with a reason; without one, or outside the group, it stays blocked', () => {
  const policy = policyOf({ override: { groups: ['finance-experts'] } });
  const text = `Pay ${VALID_IBAN}`;
  const ok = pick({
    policy,
    text,
    groups: ['finance-experts'],
    override: { kind: 'expert', reason: 'Test account' }
  });
  assert.equal(ok.outcome, 'overridden');
  assert.deepEqual(ok.pass, {
    modelId: CLOUD.id,
    level: 'public',
    heldLevel: 'public',
    chatLevel: 'confidential',
    override: { kind: 'expert', level: 'confidential', reason: 'Test account' }
  });
  const noReason = pick({
    policy,
    text,
    groups: ['finance-experts'],
    override: { kind: 'expert' }
  });
  assert.equal(noReason.outcome, 'blocked');
  assert.equal(noReason.refusal.details.canOverride, true);
  const outsider = pick({ policy, text, override: { kind: 'expert', reason: 'I know' } });
  assert.equal(outsider.outcome, 'blocked');
  assert.equal(outsider.refusal.details.canOverride, false);
});

test('anyone may set a soft rule aside with a reason; a hard rule stays', () => {
  const text = `Mail ${EMAILS.join(', ')}`;
  const blocked = pick({ text });
  assert.equal(blocked.refusal.details.canDismiss, true);
  const dismissed = pick({ text, override: { kind: 'dismiss', reason: 'Our own team' } });
  assert.equal(dismissed.outcome, 'dismissed');
  assert.equal(dismissed.pass.chatLevel, 'public', 'the chat does not rise for a dismissed rule');

  const hard = pick({ text: `Pay ${VALID_IBAN}`, override: { kind: 'dismiss', reason: 'Wrong' } });
  assert.equal(hard.outcome, 'blocked');
  assert.equal(hard.refusal.details.canDismiss, false);
});

test('a soft rule set aside stays aside for the later messages of the chat', () => {
  const text = `Mail ${EMAILS.join(', ')}`;
  const dismissed = pick({ text, override: { kind: 'dismiss', reason: 'Our own team' } });
  assert.deepEqual(dismissed.pass.override.rules, ['many-emails']);
  // The addresses are still in the conversation; the next message passes.
  const next = enforceManualPick({
    policy: policyOf(),
    user: { id: 'u1', groups: [] },
    app: null,
    appId: 'desk',
    models: MODELS,
    modelId: CLOUD.id,
    messages: [
      { role: 'user', content: text },
      { role: 'assistant', content: 'Done.' },
      { role: 'user', content: 'Make it shorter' }
    ],
    storedLevel: 'public',
    dismissedRules: dismissed.pass.override.rules
  });
  assert.equal(next.outcome, 'passed');
  // A hard rule is never set aside, whatever the chat says.
  const hard = pick({ text: `Pay ${VALID_IBAN}`, dismissedRules: ['iban'] });
  assert.equal(hard.outcome, 'blocked');
});

test('a kept Send anyway does not cover a later message at a higher level', () => {
  const policy = policyOf({ override: { groups: ['finance-experts'] } });
  const expert = (text, level) =>
    pick({
      policy,
      text,
      groups: ['finance-experts'],
      override: { kind: 'expert', reason: 'Test account', level }
    });
  assert.equal(expert(`Pay ${VALID_IBAN}`, 'confidential').outcome, 'overridden');
  assert.equal(
    expert(`Pay ${VALID_IBAN}`, 'internal').outcome,
    'blocked',
    'given for a lower level'
  );
});

test('warn asks up to its level and blocks above it', () => {
  const policy = policyOf({ manualSelection: 'warn' });
  const internal = `Mail ${EMAILS.join(', ')}`;
  const asked = pick({ policy, text: internal });
  assert.equal(asked.refusal.details.canConfirm, true);
  const confirmed = pick({ policy, text: internal, override: { kind: 'confirm' } });
  assert.equal(confirmed.outcome, 'confirmed');
  assert.equal(confirmed.pass.chatLevel, 'internal');

  const confidential = pick({
    policy,
    text: `Pay ${VALID_IBAN}`,
    override: { kind: 'confirm' }
  });
  assert.equal(confidential.outcome, 'blocked');
  assert.equal(confidential.refusal.details.canConfirm, false);
});

test('reroute lets a cleared model answer and keeps the model picked', () => {
  const result = pick({
    policy: policyOf({ manualSelection: 'reroute' }),
    text: `Pay ${VALID_IBAN}`
  });
  assert.equal(result.outcome, 'rerouted');
  assert.equal(result.reroute.modelId, ONPREM.id);
  assert.deepEqual(result.reroute.rerouted, { from: CLOUD.id });
  assert.equal(result.reroute.level, 'confidential');
});

test('reroute with nothing cleared is refused', () => {
  const result = pick({
    policy: policyOf({ manualSelection: 'reroute' }),
    text: 'key -----BEGIN PRIVATE KEY----- abc'
  });
  assert.equal(result.outcome, 'refused');
  assert.equal(result.refusal.code, 'ROUTING_NO_ELIGIBLE_MODEL');
});

test('the policy refuses an unknown warn level and accepts the enforce keys', () => {
  assert.throws(() => policyOf({ warnUpToLevel: 'secret' }));
  const policy = policyOf({ manualSelection: 'warn', warnUpToLevel: 'confidential' });
  assert.equal(policy.mode, 'enforce');
  assert.deepEqual(policy.override, { groups: [], reasonRequired: true });
  assert.equal(policy.levelRules.find(rule => rule.id === 'many-emails').dismiss, 'soft');
  assert.equal(policy.levelRules.find(rule => rule.id === 'iban').dismiss, 'hard');
});

test('replacement models must take the pictures and audio of the message', () => {
  const blind = { id: 'onprem-text', dataHandling: { maxSensitivity: 'confidential' } };
  const seeing = {
    id: 'onprem-vision',
    supportsImages: true,
    routing: { autoSelectable: false },
    dataHandling: { maxSensitivity: 'confidential' }
  };
  const result = enforceManualPick({
    policy: policyOf(),
    user: { id: 'u1', groups: [] },
    app: null,
    appId: 'desk',
    models: [CLOUD, blind, seeing],
    modelId: CLOUD.id,
    messages: [
      {
        role: 'user',
        content: `Pay ${VALID_IBAN}`,
        imageData: [{ base64: 'x', fileType: 'image/png' }]
      }
    ]
  });
  // A model Automatic leaves out may still be picked by hand.
  assert.deepEqual(result.refusal.details.clearedModels, [seeing.id]);
});

test('a scanned PDF needs a replacement model that takes pictures', () => {
  const blind = { id: 'onprem-text', dataHandling: { maxSensitivity: 'confidential' } };
  const seeing = {
    id: 'onprem-vision',
    supportsVision: true,
    dataHandling: { maxSensitivity: 'confidential' }
  };
  const result = enforceManualPick({
    policy: policyOf(),
    user: { id: 'u1', groups: [] },
    app: null,
    appId: 'desk',
    models: [CLOUD, blind, seeing],
    modelId: CLOUD.id,
    messages: [
      {
        role: 'user',
        content: `Pay ${VALID_IBAN}`,
        fileData: [{ fileName: 'scan.pdf', content: '', pageImages: ['page-1'] }]
      }
    ]
  });
  assert.deepEqual(result.refusal.details.clearedModels, [seeing.id]);
});

test('a PDF with text needs no picture model', () => {
  assert.equal(
    turnNeeds([{ role: 'user', fileData: [{ content: 'text', pageImages: ['page-1'] }] }]).vision,
    false
  );
  assert.equal(turnNeeds([{ role: 'user', fileData: { pageImages: ['page-1'] } }]).vision, true);
});

test('masking takes the soft rules set aside into account', () => {
  const result = enforceManualPick({
    policy: policyOf(),
    user: { id: 'u1', groups: [] },
    app: null,
    appId: 'desk',
    models: MODELS,
    modelId: CLOUD.id,
    messages: [
      { role: 'user', content: `Mail ${EMAILS.join(', ')}` },
      { role: 'assistant', content: 'Done.' },
      { role: 'user', content: `Pay ${VALID_IBAN}` }
    ],
    storedLevel: 'public',
    dismissedRules: ['many-emails']
  });
  assert.equal(result.outcome, 'blocked');
  assert.deepEqual(result.refusal.details.maskKinds, ['iban']);
});

test('the host context a message carries is scanned too', () => {
  const result = enforceManualPick({
    policy: policyOf(),
    user: { id: 'u1', groups: [] },
    app: null,
    appId: 'desk',
    models: MODELS,
    modelId: CLOUD.id,
    messages: [
      {
        role: 'user',
        content: 'Summarize this email',
        hostContext: { currentEmail: { subject: 'Invoice', body: `Pay ${VALID_IBAN}` } }
      }
    ]
  });
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.refusal.details.level, 'confidential');
});

test('a message too long to scan whole is not taken as harmless', () => {
  const filler = 'lorem ipsum '.repeat(12000);
  const result = pick({ text: `${filler}${filler}Pay ${VALID_IBAN} ${filler}${filler}` });
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.refusal.details.because !== null, true);
  const short = pick({ text: 'Hello there' });
  assert.equal(short.outcome, 'passed', 'a fully scanned message is unchanged');
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The confirmation of "Send anyway" (#4432 slice 4): bound to the person, the
 * chat, the app, the content and the guardrails, and valid for ten minutes.
 *
 * Run: node --test server/tests/guardrails/confirmationToken.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIRMATION_TTL_MS,
  issueConfirmation,
  verifyConfirmation
} from '../../services/guardrails/confirmationToken.js';

const NOW = Date.parse('2026-12-19T10:00:00Z');
const claims = { userId: 'u1', chatId: 'c1', appId: 'desk', contentHash: 'h1' };

describe('the confirmation of a guardrail warning', () => {
  const token = issueConfirmation({ ...claims, guardrailIds: ['b', 'a'], now: NOW });

  it('is valid for the same person, chat, app and content, and names its guardrails', () => {
    assert.deepEqual(verifyConfirmation(token, claims, NOW + 1000), {
      valid: true,
      guardrailIds: ['a', 'b']
    });
  });

  for (const [field, value] of [
    ['userId', 'u2'],
    ['chatId', 'c2'],
    ['appId', 'other'],
    ['contentHash', 'h2']
  ]) {
    it(`is refused for another ${field}`, () => {
      const result = verifyConfirmation(token, { ...claims, [field]: value }, NOW);
      assert.deepEqual(result, { valid: false, reason: 'mismatch' });
    });
  }

  it('is refused once ten minutes have passed', () => {
    assert.deepEqual(verifyConfirmation(token, claims, NOW + CONFIRMATION_TTL_MS + 1), {
      valid: false,
      reason: 'expired'
    });
  });

  it('cannot be widened to more guardrails or a later expiry', () => {
    const [version, , mac] = token.split('.');
    const widened = Buffer.from(
      JSON.stringify({ g: ['a', 'b', 'c'], e: NOW + CONFIRMATION_TTL_MS })
    ).toString('base64url');
    assert.equal(verifyConfirmation(`${version}.${widened}.${mac}`, claims, NOW).valid, false);
    const later = Buffer.from(
      JSON.stringify({ g: ['a', 'b'], e: NOW + 10 * CONFIRMATION_TTL_MS })
    ).toString('base64url');
    assert.equal(verifyConfirmation(`${version}.${later}.${mac}`, claims, NOW).valid, false);
  });

  it('refuses what is not a token', () => {
    for (const bad of [null, '', 'v1', 'v2.a.b', 'v1.%%%.b', 'x'.repeat(3000)]) {
      assert.equal(verifyConfirmation(bad, claims, NOW).valid, false);
    }
  });
});

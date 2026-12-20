// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A key or password of this installation found by a content guardrail is an
 * audit entry: who, where and what kind, never the text.
 */
import '../helpers/scratchContents.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recordGuardrailResults } from '../../services/guardrails/guardrailEvents.js';
import { flushAuditLog, queryAuditLog } from '../../services/AuditLogService.js';

const SECRET = 'sk-proj-Zq8vR2mT6wLp4XyN9cB1'; // gitleaks:allow (test value)

describe('audit entry for a secrets hit', () => {
  it('names the user, the guardrail and the kinds, never the text', async () => {
    await recordGuardrailResults({
      results: [
        {
          guardrailId: 'installation-secrets',
          detectors: ['secrets'],
          findings: [
            { part: 'userMessage', kind: 'secret', detector: 'secrets', start: 0, end: 28 }
          ],
          action: 'block',
          configured: 'block',
          ms: 0.4
        }
      ],
      context: {
        stage: 'input',
        user: { id: 'u1', username: 'alice', groups: ['users'] },
        appId: 'chat',
        modelId: 'm',
        surface: 'web'
      }
    });
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'guardrail', limit: 10 });
    const entry = entries.find(e => e.resourceId === 'installation-secrets');
    assert.ok(entry, JSON.stringify(entries));
    assert.equal(entry.action, 'verify');
    assert.equal(entry.result, 'failure');
    assert.equal(entry.actor.id, 'u1');
    assert.deepEqual(entry.details.kinds, { secret: 1 });
    assert.equal(entry.details.stage, 'input');
    assert.ok(!JSON.stringify(entry).includes(SECRET));
  });
});

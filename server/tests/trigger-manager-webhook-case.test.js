// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A webhook URL made before the V275 config migration lowercased its workflow's
 * ID still names the workflow in its old case, and must keep finding it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { TriggerManager } from '../services/workflow/triggers/TriggerManager.js';

const webhookWorkflow = id => ({
  id,
  schemaVersion: 2,
  steps: [],
  triggers: [{ id: 't1', type: 'webhook', secret: 's' }]
});

describe('TriggerManager.getWebhookTrigger', () => {
  it('finds a workflow by an ID that differs only in case', () => {
    const manager = new TriggerManager();
    manager.registerWorkflowTriggers(webhookWorkflow('myflow'));
    assert.equal(manager.getWebhookTrigger('myflow', 't1').workflowId, 'myflow');
    assert.equal(manager.getWebhookTrigger('MyFlow', 't1').workflowId, 'myflow');
    assert.equal(manager.getWebhookTrigger('MyFlow', 't2'), undefined);
    assert.equal(manager.getWebhookTrigger('other', 't1'), undefined);
  });

  it('prefers the exact ID and refuses a case-only match that is ambiguous', () => {
    const manager = new TriggerManager();
    manager.registerWorkflowTriggers(webhookWorkflow('MyFlow'));
    manager.registerWorkflowTriggers(webhookWorkflow('myflow'));
    assert.equal(manager.getWebhookTrigger('MyFlow', 't1').workflowId, 'MyFlow');
    assert.equal(manager.getWebhookTrigger('myflow', 't1').workflowId, 'myflow');
    assert.equal(manager.getWebhookTrigger('MYFLOW', 't1'), undefined);
  });
});

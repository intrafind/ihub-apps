// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A personal workflow cannot put its questions into another group's
 * approvals queue: an Ask a person step with `approvers` is refused.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateContent } from '../services/userWorkflows/userWorkflowDefinition.js';

const contentWith = ask => ({
  name: { en: 'Mine' },
  description: {},
  definition: {
    steps: [
      { id: 'start', kind: 'start' },
      { id: 'ask', kind: 'ask-person', question: 'Go?', answer: 'confirm', ...ask }
    ]
  }
});

describe('personal workflows and approver groups', () => {
  it('accepts an Ask a person step that the person answers', () => {
    const result = validateContent('mine', contentWith({}));
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  });

  it('refuses one that names approvers, with the step in the path', () => {
    const result = validateContent('mine', contentWith({ approvers: ['admins'] }));
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.errors.map(e => e.path),
      ['steps.1.approvers']
    );
  });
});

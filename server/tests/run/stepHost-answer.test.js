// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a workflow step hands on: its last answer, not the notes the model
 * wrote between tool calls (k3s01, the "Checked task" draft began with "Now
 * let me verify …").
 *
 * Run: node --test server/tests/run/stepHost-answer.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StepHost } from '../../services/run/hosts/StepHost.js';

const model = { id: 'm' };
const done = result => new StepHost().completed({ runId: 'r', result, model, provenance: null });

test('a step hands on its last answer, without the notes between tool calls', () => {
  const step = done({
    content: 'Now let me verify the dates.\n\n# Profile\nThe answer.',
    answerText: '# Profile\nThe answer.'
  });
  assert.equal(step.text, '# Profile\nThe answer.');
});

test('a step whose last answer is empty hands on the whole text', () => {
  assert.equal(done({ content: 'Notes only.', answerText: '  ' }).text, 'Notes only.');
  assert.equal(done({ content: 'Plain.' }).text, 'Plain.');
});

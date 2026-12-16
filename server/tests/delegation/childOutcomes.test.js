// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What this process knows of sub-agents (`delegation/childOutcomes.js`), the
 * open questions of a report, and how a `delegate` row is stored and shared.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  _resetChildOutcomes,
  childOutcomeOf,
  markRunning,
  recordOutcome,
  runningSubAgentsOf
} from '../../services/delegation/childOutcomes.js';
import { openQuestionsOf } from '../../services/delegation/report.js';
import { boundStoredActivity, shareableActivity } from '../../services/chat/runActivity.js';

beforeEach(() => _resetChildOutcomes());

describe('childOutcomes', () => {
  it('lists the working children of a run, oldest first, until each is unmarked', () => {
    const a = markRunning('p1', { runId: 'c-a', title: 'A', startedAt: '2026-12-14T10:00:00Z' });
    markRunning('p1', { runId: 'c-b', title: 'B', startedAt: '2026-12-14T10:00:01Z' });
    assert.deepEqual(
      runningSubAgentsOf('p1').map(child => child.runId),
      ['c-a', 'c-b']
    );
    a();
    assert.deepEqual(
      runningSubAgentsOf('p1').map(child => child.runId),
      ['c-b']
    );
    assert.deepEqual(runningSubAgentsOf('p2'), []);
  });

  it('keeps how each call ended, by the run id of its child', () => {
    recordOutcome('c-a', { state: 'completed', openQuestions: 1 });
    assert.deepEqual(childOutcomeOf('c-a'), { state: 'completed', openQuestions: 1 });
    assert.equal(childOutcomeOf('c-x'), null);
  });
});

describe('openQuestionsOf', () => {
  const report = body =>
    `# Sub-agent report\n\n## Findings\n\nx\n\n## Open questions\n\n${body}\n\n## Not done\n\nNothing.\n`;

  it('counts the list items under "Open questions"', () => {
    assert.equal(openQuestionsOf(report('- one?\n- two?\n* three?')), 3);
    assert.equal(openQuestionsOf(report('1. one?\n2) two?')), 2);
  });

  it('counts plain text as one, and "None" or nothing as none', () => {
    assert.equal(openQuestionsOf(report('Which year counts?')), 1);
    assert.equal(openQuestionsOf(report('None stated.')), 0);
    assert.equal(openQuestionsOf('# no sections'), 0);
    assert.equal(openQuestionsOf(null), 0);
  });
});

describe('a delegate row with the answer', () => {
  const item = {
    id: 'call-1',
    kind: 'delegate',
    toolId: 'delegate',
    name: 'delegate',
    status: 'completed',
    child: {
      runId: 'subagent-run-1',
      title: 'Find the policy',
      state: 'completed',
      report: {
        id: 'artifact-1',
        name: 'Sub-agent report: Find the policy',
        mimeType: 'text/markdown'
      },
      openQuestions: 2,
      startedAt: '2026-12-14T10:00:00Z',
      injected: '<script>'
    }
  };

  it('is stored with its sub-agent, known fields only', () => {
    const stored = boundStoredActivity({ toolActivity: { items: [item] } });
    assert.deepEqual(stored.toolActivity.items[0].child, {
      runId: 'subagent-run-1',
      title: 'Find the policy',
      state: 'completed',
      report: {
        id: 'artifact-1',
        name: 'Sub-agent report: Find the policy',
        mimeType: 'text/markdown'
      },
      openQuestions: 2
    });
  });

  it('is shared with its task and state, without its run or report', () => {
    const shared = shareableActivity({ toolActivity: { items: [item] } });
    assert.deepEqual(shared.toolActivity.items[0].child, {
      title: 'Find the policy',
      state: 'completed'
    });
  });
});

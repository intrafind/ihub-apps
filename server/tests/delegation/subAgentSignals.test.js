// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The signals of sub-agents (#4662): how many started, were refused and why,
 * how they ended and how long they ran. Every label is from a closed set and
 * in the allow-list; a task, a title or a file name never becomes one.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CHILD_REFUSAL_REASONS } from '../../../shared/runEvents.js';
import {
  initializeMetrics,
  METRIC_LABEL_KEYS,
  recordSubAgentEnded,
  recordSubAgentQuestionRefused,
  recordSubAgentRefused,
  SUB_AGENT_QUESTION_REFUSALS,
  recordSubAgentStarted,
  SUB_AGENT_MODES,
  SUB_AGENT_REFUSALS
} from '../../telemetry/metrics.js';

/** A meter that keeps every recording, by instrument name. */
function fakeMeter() {
  const recorded = {};
  const instrument = name => {
    recorded[name] = [];
    const push = (value, labels) => recorded[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback() {} })
    })
  });
  return recorded;
}

describe('the metrics of sub-agents', () => {
  let recorded;
  beforeEach(() => {
    recorded = fakeMeter();
  });

  it('count a start by its mode', () => {
    for (const mode of SUB_AGENT_MODES) recordSubAgentStarted(mode);
    assert.deepEqual(recorded['ihub.subagents.started'], [
      [1, { 'ihub.subagent.mode': 'wait' }],
      [1, { 'ihub.subagent.mode': 'background' }]
    ]);
  });

  it('count a question that was not shown, or an answer not passed on, by its reason', () => {
    for (const reason of SUB_AGENT_QUESTION_REFUSALS) recordSubAgentQuestionRefused(reason);
    recordSubAgentQuestionRefused('What is your password?');
    assert.deepEqual(
      recorded['ihub.subagents.questions_refused'].map(
        ([, labels]) => labels['ihub.subagent.question_refusal']
      ),
      ['secret', 'answer_secret', 'other']
    );
  });

  it('count a refusal by its reason', () => {
    for (const reason of SUB_AGENT_REFUSALS) recordSubAgentRefused(reason);
    assert.deepEqual(
      recorded['ihub.subagents.refused'].map(([, labels]) => labels['ihub.subagent.refusal']),
      [...SUB_AGENT_REFUSALS]
    );
  });

  it('name a refusal to the chat with the same reasons', () => {
    assert.deepEqual([...CHILD_REFUSAL_REASONS], [...SUB_AGENT_REFUSALS]);
  });

  it('count an end and its duration by state and mode', () => {
    recordSubAgentEnded('time', 'wait', 96.5);
    const labels = { 'ihub.subagent.state': 'time', 'ihub.subagent.mode': 'wait' };
    assert.deepEqual(recorded['ihub.subagents.ended'], [[1, labels]]);
    assert.deepEqual(recorded['ihub.subagents.duration'], [[96.5, labels]]);
    // A duration that cannot be measured is not recorded; the end still counts.
    recordSubAgentEnded('completed', 'background', NaN);
    assert.equal(recorded['ihub.subagents.ended'].length, 2);
    assert.equal(recorded['ihub.subagents.duration'].length, 1);
  });

  it('never take free text as a label: a task, a title or a file name becomes "other"', () => {
    const text = 'Find the salary of ada@example.com in payroll-2025.xlsx';
    recordSubAgentStarted(text);
    recordSubAgentRefused(text);
    recordSubAgentEnded(text, text, 1);
    const all = [
      ...recorded['ihub.subagents.started'],
      ...recorded['ihub.subagents.refused'],
      ...recorded['ihub.subagents.ended'],
      ...recorded['ihub.subagents.duration']
    ];
    for (const [, labels] of all) {
      for (const [key, value] of Object.entries(labels)) {
        assert.ok(METRIC_LABEL_KEYS.includes(key), key);
        assert.equal(value, 'other');
      }
    }
    assert.doesNotMatch(JSON.stringify(recorded), /salary|ada@example|payroll/);
  });
});

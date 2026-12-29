// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** `ihub.switch_over.*`: every label is a member of a closed set, never a name. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeMetrics, recordSwitchOver } from '../telemetry/metrics.js';

test('a step is counted and timed by operation, product and outcome', () => {
  const seen = {};
  const instrument = name => ({
    add: (value, labels) => (seen[name] ||= []).push([value, labels]),
    record: (value, labels) => (seen[name] ||= []).push([value, labels]),
    addCallback: () => {}
  });
  initializeMetrics({
    getMeter: () => ({
      createCounter: instrument,
      createHistogram: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: instrument
    })
  });
  recordSwitchOver('import_assistant', 'custom-gpt', 'done', 1.5);
  recordSwitchOver('convert', 'Secret GPT of Ada', 'rejected');
  recordSwitchOver('convert', undefined, 'too_large');
  const labels = (operation, product, outcome) => ({
    'switch_over.operation': operation,
    'switch_over.product': product,
    'switch_over.outcome': outcome
  });
  assert.deepEqual(seen['ihub.switch_over.operations'], [
    [1, labels('import_assistant', 'custom-gpt', 'done')],
    [1, labels('convert', 'other', 'rejected')],
    [1, labels('convert', 'other', 'too_large')]
  ]);
  assert.deepEqual(seen['ihub.switch_over.duration'], [
    [1.5, labels('import_assistant', 'custom-gpt', 'done')]
  ]);
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The metrics of document translation: every label is a member of a closed set, and what a
 * document says can never become one.
 *
 * Run: node --test server/tests/translation-metrics.test.js
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeMetrics, recordTranslation } from '../telemetry/metrics.js';

let recorded;

beforeEach(() => {
  recorded = {};
  const instrument = name => {
    const keep = (value, labels) => (recorded[name] ??= []).push([value, labels]);
    return { add: keep, record: keep };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
});

describe('ihub.translation.*', () => {
  it('a finished translation records duration, texts and findings', () => {
    recordTranslation({
      format: 'pptx',
      outcome: 'done',
      seconds: 12,
      segments: 40,
      findings: { numbersDiffer: 2 }
    });
    assert.deepEqual(recorded['ihub.translation.duration'], [
      [12, { 'ihub.translation.format': 'pptx', 'ihub.translation.outcome': 'done' }]
    ]);
    assert.deepEqual(recorded['ihub.translation.segments'], [
      [40, { 'ihub.translation.format': 'pptx' }]
    ]);
    assert.deepEqual(recorded['ihub.translation.findings'], [
      [2, { 'ihub.translation.format': 'pptx', 'ihub.translation.finding': 'numbersDiffer' }]
    ]);
  });

  it('a run that did not finish counts no texts', () => {
    recordTranslation({ format: 'pptx', outcome: 'cancelled', seconds: 3, segments: 40 });
    assert.equal(recorded['ihub.translation.duration'].length, 1);
    assert.equal(recorded['ihub.translation.segments'], undefined);
  });

  it('a value outside the sets makes no series of its own', () => {
    recordTranslation({
      format: 'Layoffs 2027.pptx',
      outcome: 'done',
      seconds: 1,
      findings: { 'Dear Ms Example': 1 }
    });
    const labels = JSON.stringify(recorded);
    assert.ok(!labels.includes('Layoffs') && !labels.includes('Example'));
  });
});

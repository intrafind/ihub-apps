// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** What a PDF accessibility repair puts on its metrics, and what never gets there. */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeMetrics,
  recordAccessibilityRepair,
  recordPageSteps,
  recordRepairedFile
} from '../telemetry/metrics.js';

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

describe('ihub.pdf_accessibility.*', () => {
  const STEP = 'ihub.pdf_accessibility.step';
  const OUTCOME = 'ihub.pdf_accessibility.outcome';

  it('a repair and its files record how they ended', () => {
    recordAccessibilityRepair({ outcome: 'done', seconds: 90 });
    recordRepairedFile({ outcome: 'needsPerson', seconds: 4, pages: 24, pagesToCheck: 3 });
    assert.deepEqual(recorded['ihub.pdf_accessibility.duration'], [[90, { [OUTCOME]: 'done' }]]);
    assert.deepEqual(recorded['ihub.pdf_accessibility.file.duration'], [
      [4, { [OUTCOME]: 'needsPerson' }]
    ]);
    assert.equal(recorded['ihub.pdf_accessibility.pages'][0][0], 24);
    assert.equal(recorded['ihub.pdf_accessibility.pages_to_check'][0][0], 3);
  });

  it('a file without a copy counts no pages', () => {
    recordRepairedFile({ outcome: 'failed', seconds: 600, pages: 24 });
    assert.equal(recorded['ihub.pdf_accessibility.file.duration'].length, 1);
    assert.equal(recorded['ihub.pdf_accessibility.pages'], undefined);
  });

  it('scanned pages count by what recognition made of them', () => {
    recordPageSteps('scan', { read: 5, empty: 0, skipped: 2, failed: 0, error: 'TypeError' });
    recordPageSteps('scan', undefined);
    assert.deepEqual(recorded['ihub.pdf_accessibility.page_steps'], [
      [5, { [STEP]: 'scan', [OUTCOME]: 'read' }],
      [2, { [STEP]: 'scan', [OUTCOME]: 'skipped' }]
    ]);
  });

  it('reviewed pages count by what a model said about them', () => {
    recordPageSteps('review', {
      confirmed: 7,
      corrected: 2,
      doubted: 1,
      small: 4,
      skipped: 0,
      refusals: { x: 3 }
    });
    recordPageSteps('review', undefined);
    assert.deepEqual(recorded['ihub.pdf_accessibility.page_steps'], [
      [7, { [STEP]: 'review', [OUTCOME]: 'confirmed' }],
      [2, { [STEP]: 'review', [OUTCOME]: 'corrected' }],
      [1, { [STEP]: 'review', [OUTCOME]: 'doubted' }],
      [4, { [STEP]: 'review', [OUTCOME]: 'small' }]
    ]);
  });

  it('a correction of a person counts by what became of it', () => {
    recordPageSteps('correction', { saved: 1 });
    recordPageSteps('correction', { refused: 1 });
    assert.deepEqual(recorded['ihub.pdf_accessibility.page_steps'], [
      [1, { [STEP]: 'correction', [OUTCOME]: 'saved' }],
      [1, { [STEP]: 'correction', [OUTCOME]: 'refused' }]
    ]);
  });

  it('a value outside the sets makes no series of its own', () => {
    recordRepairedFile({ outcome: 'Layoffs 2027.pdf', seconds: 1 });
    recordPageSteps('correction', { Layoffs: 1 });
    assert.ok(!JSON.stringify(recorded).includes('Layoffs'));
  });
});

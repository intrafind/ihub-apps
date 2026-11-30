// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ihub.watermark.detections` (RAG-1183): one count per "Check an output", by the
 * route whose verdict decided and the result. Both labels come from closed sets,
 * so no text, key, model or URL can become a series.
 */
import { jest } from '@jest/globals';
import {
  DEPENDENCY_KINDS,
  initializeMetrics,
  METRIC_LABEL_KEYS,
  recordWatermarkDetection
} from '../telemetry/metrics.js';

function fakeMeter() {
  const counters = {};
  const meter = {
    createHistogram: () => ({ record: jest.fn() }),
    createCounter: name => {
      counters[name] = { add: jest.fn() };
      return counters[name];
    },
    createUpDownCounter: () => ({ add: () => {} }),
    createObservableGauge: () => ({ addCallback: () => {} })
  };
  return { provider: { getMeter: () => meter }, counters };
}

let fake;
beforeEach(() => {
  fake = fakeMeter();
  initializeMetrics(fake.provider);
});
const added = () => fake.counters['ihub.watermark.detections'].add.mock.calls;

describe('ihub.watermark.detections', () => {
  test('counts a detection by route and result', () => {
    recordWatermarkDetection('gateway', 'detected');
    recordWatermarkDetection('model', 'too_short');
    expect(added()).toEqual([
      [1, { 'ihub.watermark.route': 'gateway', 'ihub.watermark.status': 'detected' }],
      [1, { 'ihub.watermark.route': 'model', 'ihub.watermark.status': 'too_short' }]
    ]);
  });

  test('no deciding route is `none`; a stray value cannot make a series', () => {
    recordWatermarkDetection(null, 'unavailable');
    recordWatermarkDetection('https://gw.example/v1', 'some free text');
    expect(added()).toEqual([
      [1, { 'ihub.watermark.route': 'none', 'ihub.watermark.status': 'unavailable' }],
      [1, { 'ihub.watermark.route': 'none', 'ihub.watermark.status': 'unavailable' }]
    ]);
  });

  test('the labels are allowed and the detector calls have their own dependency kind', () => {
    expect(METRIC_LABEL_KEYS).toEqual(
      expect.arrayContaining(['ihub.watermark.route', 'ihub.watermark.status'])
    );
    expect(DEPENDENCY_KINDS).toContain('watermark');
  });
});

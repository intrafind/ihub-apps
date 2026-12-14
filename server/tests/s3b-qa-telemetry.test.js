// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S3b QA: the closed sets behind E3's metrics (plan 4.8, docs/telemetry.md).
 *
 * - `ihub.ifinder.search_kind` is exactly `search` or `restore`; anything
 *   else is recorded as `other`, and a request that names none (the old
 *   picker search) carries no such label at all;
 * - an aborted request counts but records no duration, whatever its kind;
 * - the iFinder labels in `ALLOWED_METRIC_LABELS` are the closed set of the
 *   plan: S3b added `ihub.ifinder.search_kind` and nothing else.
 */
import {
  IFINDER_BROWSER_OUTCOMES,
  IFINDER_SEARCH_KINDS,
  METRIC_LABEL_KEYS,
  initializeMetrics,
  recordIFinderBrowserRequest
} from '../telemetry/metrics.js';

let recorded;
function fakeMeter() {
  const byName = {};
  const instrument = name => {
    byName[name] = [];
    const push = (value, labels) => byName[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
  return byName;
}
const labelsOf = name => (recorded[name] || []).map(([, labels]) => labels);

beforeEach(() => {
  recorded = fakeMeter();
});

describe('S3b QA: ihub.ifinder.search_kind', () => {
  test('Given the closed set, then it is exactly search and restore, and frozen', () => {
    expect(IFINDER_SEARCH_KINDS).toEqual(['search', 'restore']);
    expect(Object.isFrozen(IFINDER_SEARCH_KINDS)).toBe(true);
  });

  test.each([
    ['search', 'search', 'search'],
    ['restore', 'restore', 'restore'],
    ['a kind outside the set', 'lookup', 'other'],
    ['a document id', 'sharepoint:8798f082', 'other'],
    ['an empty string', '', 'other']
  ])(
    'Given a search kind that is %s, when the request is recorded, then the counter and the duration carry the kind or other',
    (_label, kind, expected) => {
      recordIFinderBrowserRequest({
        operation: 'search',
        outcome: 'ok',
        seconds: 0.2,
        searchKind: kind
      });
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        {
          'ihub.ifinder.operation': 'search',
          'ihub.ifinder.outcome': 'ok',
          'ihub.ifinder.search_kind': expected
        }
      ]);
      expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
        { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.search_kind': expected }
      ]);
    }
  );

  test('Given no search kind (the old picker search), when the request is recorded, then neither metric carries the label', () => {
    recordIFinderBrowserRequest({ operation: 'search', outcome: 'timeout', seconds: 10.02 });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'timeout' }
    ]);
    expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'error.type': 'timeout' }
    ]);
  });

  test.each(['search', 'restore'])(
    'Given an aborted %s, when it is recorded with a duration, then it is counted and no duration is recorded',
    searchKind => {
      recordIFinderBrowserRequest({
        operation: 'search',
        outcome: 'aborted',
        seconds: 1,
        searchKind
      });
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        {
          'ihub.ifinder.operation': 'search',
          'ihub.ifinder.outcome': 'aborted',
          'ihub.ifinder.search_kind': searchKind
        }
      ]);
      expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([]);
    }
  );

  test.each(IFINDER_BROWSER_OUTCOMES.filter(outcome => outcome !== 'aborted'))(
    'Given a restore with outcome %s, when it is recorded, then the duration carries the kind and, for a failure only, error.type',
    outcome => {
      recordIFinderBrowserRequest({
        operation: 'search',
        outcome,
        seconds: 0.3,
        searchKind: 'restore'
      });
      const [duration] = labelsOf('ihub.ifinder.browser.duration');
      const failed = !['ok', 'empty', 'fallback'].includes(outcome);
      expect(duration).toEqual({
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.search_kind': 'restore',
        ...(failed ? { 'error.type': outcome } : {})
      });
    }
  );
});

describe('S3b QA: the iFinder labels of ALLOWED_METRIC_LABELS', () => {
  test('Given the allowed label keys, then the iFinder ones are exactly the closed set of plan 4.8 plus search_kind and field_kind', () => {
    expect(METRIC_LABEL_KEYS.filter(key => key.startsWith('ihub.ifinder.')).sort()).toEqual(
      [
        'ihub.ifinder.fallback_reason',
        'ihub.ifinder.operation',
        'ihub.ifinder.outcome',
        'ihub.ifinder.search_kind',
        // S14: the kind of a field added through "+ Add filter" (terms | date).
        'ihub.ifinder.field_kind'
      ].sort()
    );
  });

  test('Given the allowed label keys, then none names a document, a profile, a project, a query or a count of ids', () => {
    for (const key of METRIC_LABEL_KEYS.filter(name => name.startsWith('ihub.ifinder.'))) {
      expect(key).not.toMatch(/document|profile|project|query|filter|ids?$|count/);
    }
  });
});

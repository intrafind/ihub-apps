// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of the telemetry and the outbound deadline of slice S1b:
 *
 *  - `ihub.ifinder.browser.requests` / `.duration`,
 *    `ihub.projects.items.linked` and `ihub.projects.items.unreadable`
 *    (`server/telemetry/metrics.js`, plan 4.8): every label from its closed
 *    set, whatever a caller passes (an id, a title, a query, an object), and
 *    every label key in `METRIC_LABEL_KEYS` (`ALLOWED_METRIC_LABELS`);
 *  - the id redaction on spans (`server/telemetry/spanRedaction.js`, control
 *    C21): document and profile ids in the attributes and span names of the
 *    files routes and of outbound iFinder calls, encoded ids included;
 *  - `withDeadline` of `httpFetch` (`server/utils/httpConfig.js`): which
 *    `timeout` values become a deadline, and that a deadline never fires
 *    before its time.
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/s1b-qa-telemetry.test.js` (Node 24).
 */
import { jest } from '@jest/globals';
import { SpanKind } from '@opentelemetry/api';

const {
  initializeMetrics,
  recordIFinderBrowserRequest,
  recordProjectItemLinked,
  recordProjectItemUnreadable,
  METRIC_LABEL_KEYS,
  IFINDER_BROWSER_OPERATIONS,
  IFINDER_BROWSER_OUTCOMES,
  PROJECT_ITEM_KINDS,
  PROJECT_ITEM_ORIGINS,
  PROJECT_ITEM_LINK_OUTCOMES,
  PROJECT_ITEM_UNREADABLE_REASONS
} = await import('../telemetry/metrics.js');
const { redactSpan, redactIdSegments } = await import('../telemetry/spanRedaction.js');
const { withDeadline } = await import('../utils/httpConfig.js');

const SENTINEL_ID = 'doc-qa-77aa';
const SENTINEL_PROFILE = 'board-secret-qa';

/** What each instrument was called with: `{ name: [[value, labels], …] }`. */
let recorded;
beforeEach(() => {
  recorded = {};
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
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
});

const labelsOf = name => (recorded[name] || []).map(([, labels]) => labels);

/** Values a careless caller could pass where a closed label is expected. */
const HOSTILE_VALUES = [
  SENTINEL_ID,
  `ifinder-document:${SENTINEL_ID}`,
  'Forbidden',
  'SOURCE_FORBIDDEN',
  'Vertrag (2024',
  '',
  undefined,
  null,
  42,
  { toString: () => 'search' },
  ['search']
];

describe('Given any value for a closed label, then the recorded label is from its closed set', () => {
  test.each(HOSTILE_VALUES.map(value => [value]))(
    'Given operation and outcome %p, when an iFinder browser request is recorded, then both labels are in their closed sets or `other`',
    value => {
      recordIFinderBrowserRequest({ operation: value, outcome: value, seconds: 0.5 });
      const [counted] = labelsOf('ihub.ifinder.browser.requests');
      expect([...IFINDER_BROWSER_OPERATIONS, 'other']).toContain(counted['ihub.ifinder.operation']);
      expect([...IFINDER_BROWSER_OUTCOMES, 'other']).toContain(counted['ihub.ifinder.outcome']);
      for (const labels of labelsOf('ihub.ifinder.browser.duration')) {
        expect([...IFINDER_BROWSER_OPERATIONS, 'other']).toContain(
          labels['ihub.ifinder.operation']
        );
        if ('error.type' in labels) {
          expect([...IFINDER_BROWSER_OUTCOMES, 'other']).toContain(labels['error.type']);
        }
      }
    }
  );

  test.each(HOSTILE_VALUES.map(value => [value]))(
    'Given kind, origin and outcome %p, when a linked item is recorded, then every label is in its closed set or `other`',
    value => {
      recordProjectItemLinked({ kind: value, origin: value, outcome: value, count: value });
      const [labels] = labelsOf('ihub.projects.items.linked');
      expect(PROJECT_ITEM_KINDS).toContain(labels['ihub.item.kind']);
      expect([...PROJECT_ITEM_ORIGINS, 'other']).toContain(labels['ihub.item.origin']);
      expect([...PROJECT_ITEM_LINK_OUTCOMES, 'other']).toContain(labels['ihub.item.outcome']);
      expect(['1', '2-5', '6-20', '21+']).toContain(labels['ihub.item.count_bucket']);
    }
  );

  test.each(HOSTILE_VALUES.map(value => [value]))(
    'Given kind and reason %p, when an unreadable item is recorded, then both labels are in their closed sets',
    value => {
      recordProjectItemUnreadable(value, value);
      const [labels] = labelsOf('ihub.projects.items.unreadable');
      expect(PROJECT_ITEM_KINDS).toContain(labels['ihub.item.kind']);
      expect(PROJECT_ITEM_UNREADABLE_REASONS).toContain(labels['ihub.item.unreadable_reason']);
    }
  );

  test('Given every metric of the slice, when it is recorded, then every label key is an allowed metric label', () => {
    recordIFinderBrowserRequest({ operation: 'search', outcome: 'timeout', seconds: 10 });
    recordProjectItemLinked({ kind: 'page', origin: 'single', outcome: 'added' });
    recordProjectItemUnreadable('ifinder-query', 'gone');
    const keys = [
      'ihub.ifinder.browser.requests',
      'ihub.ifinder.browser.duration',
      'ihub.projects.items.linked',
      'ihub.projects.items.unreadable'
    ].flatMap(name => labelsOf(name).flatMap(labels => Object.keys(labels)));
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(METRIC_LABEL_KEYS).toContain(key);
  });

  test.each([
    [2, '2-5'],
    [5, '2-5'],
    [6, '6-20'],
    [20, '6-20'],
    [21, '21+'],
    [200, '21+'],
    [0, '1'],
    [-3, '1'],
    [Number.NaN, '1']
  ])('Given %p items in one add, then the count bucket is %s', (count, bucket) => {
    recordProjectItemLinked({ kind: 'page', origin: 'batch', outcome: 'added', count });
    expect(labelsOf('ihub.projects.items.linked')[0]['ihub.item.count_bucket']).toBe(bucket);
  });
});

describe('Given the duration of an interactive iFinder request, then only answered requests are measured', () => {
  test.each([
    ['ok', undefined],
    ['empty', undefined],
    ['fallback', undefined],
    ['timeout', 'timeout'],
    ['upstream_error', 'upstream_error']
  ])(
    'Given outcome %s, when it is recorded with a duration, then the duration carries error.type %p',
    (outcome, errorType) => {
      recordIFinderBrowserRequest({ operation: 'search', outcome, seconds: 1.5 });
      const [[seconds, labels]] = recorded['ihub.ifinder.browser.duration'];
      expect(seconds).toBe(1.5);
      expect(labels['error.type']).toBe(errorType);
    }
  );

  test.each([
    ['aborted', 1],
    ['ok', -1],
    ['ok', Number.NaN],
    ['ok', undefined],
    ['ok', Infinity]
  ])(
    'Given outcome %s with %p seconds, when it is recorded, then it is counted but no duration is recorded',
    (outcome, seconds) => {
      recordIFinderBrowserRequest({ operation: 'search', outcome, seconds });
      expect(recorded['ihub.ifinder.browser.requests']).toHaveLength(1);
      expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    }
  );
});

/** A finished span as the SDK hands it to a processor. */
function spanOf(name, attributes, kind = SpanKind.CLIENT) {
  return { name, kind, attributes: { ...attributes }, events: [], status: {} };
}

describe('Given a span that names a document or a profile, then the ids are replaced', () => {
  test.each([
    [
      'an outbound content fetch',
      `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${SENTINEL_PROFILE}/docs/${SENTINEL_ID}?max_length=5`
    ],
    [
      'an outbound search',
      `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${SENTINEL_PROFILE}/_search?size=20`
    ],
    [
      'an outbound facet search',
      `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${SENTINEL_PROFILE}/facets/author/_search`
    ],
    [
      'an encoded document id with a slash',
      `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/std/docs/${encodeURIComponent(`folder/${SENTINEL_ID}`)}`
    ],
    [
      'an outbound call with user info and a fragment',
      `https://user:pw@ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${SENTINEL_PROFILE}/docs/${SENTINEL_ID}#${SENTINEL_ID}`
    ]
  ])(
    'Given %s in url.full and http.url, when the span is redacted, then neither id remains',
    (_label, url) => {
      const span = spanOf('GET', { 'url.full': url, 'http.url': url });
      redactSpan(span);
      const text = JSON.stringify(span);
      expect(text).not.toContain(SENTINEL_ID);
      expect(text).not.toContain(SENTINEL_PROFILE);
      expect(text).not.toContain('pw');
    }
  );

  test.each([
    `/api/integrations/ifinder/files/${SENTINEL_ID}`,
    `/api/integrations/ifinder/files/${SENTINEL_ID}/content`,
    `/api/integrations/ifinder/files/${SENTINEL_ID}/content/${SENTINEL_ID}.pdf`,
    `/api/integrations/ifinder/files/${encodeURIComponent(`a/${SENTINEL_ID}`)}/content`,
    `/ihub/api/integrations/ifinder/files/${SENTINEL_ID}/metadata`
  ])(
    'Given the inbound files path %s on a SERVER span, when the span is redacted, then the id is gone from name, url.path and http.target',
    path => {
      const span = spanOf(
        `GET ${path}`,
        {
          'url.path': path,
          'http.target': `${path}?scope=${SENTINEL_PROFILE}`,
          'url.query': `scope=${SENTINEL_PROFILE}`
        },
        SpanKind.SERVER
      );
      redactSpan(span);
      const text = JSON.stringify(span);
      expect(text).not.toContain(SENTINEL_ID);
      expect(text).not.toContain(SENTINEL_PROFILE);
      expect(span.attributes['url.path']).toMatch(/\/files\/\{id\}/);
    }
  );

  // Ran on the old picker metadata route (`?documentId=…&profile=…`) until S6c removed it. E2 is
  // the inbound route that names a profile and takes a query string; whatever a client puts in
  // the query (here a document id), the query is dropped.
  test('Given the profile read of the browser (E2) with a query string, when its SERVER span is redacted, then the profile in the path and the id in the query are gone', () => {
    const target = `/api/integrations/ifinder/profiles/${SENTINEL_PROFILE}?lang=de&documentId=${SENTINEL_ID}`;
    const span = spanOf(
      'GET /api/integrations/ifinder/profiles/:profileId',
      {
        'url.path': target.split('?')[0],
        'http.target': target,
        'url.query': target.split('?')[1],
        'http.url': `https://ihub.example.com${target}`
      },
      SpanKind.SERVER
    );
    redactSpan(span);
    const text = JSON.stringify(span);
    expect(text).not.toContain(SENTINEL_ID);
    expect(text).not.toContain(SENTINEL_PROFILE);
    expect(span.attributes['url.path']).toBe('/api/integrations/ifinder/profiles/{profile}');
  });

  test('Given a value that is not a string, when the ids are redacted, then it is returned unchanged', () => {
    expect(redactIdSegments(42)).toBe(42);
    expect(redactIdSegments(undefined)).toBeUndefined();
  });

  test('Given a path without ids, when the ids are redacted, then it is unchanged', () => {
    expect(redactIdSegments('/api/integrations/ifinder/documents/_search')).toBe(
      '/api/integrations/ifinder/documents/_search'
    );
    expect(redactIdSegments('/api/integrations/ifinder/profiles')).toBe(
      '/api/integrations/ifinder/profiles'
    );
  });
});

describe('Given a timeout option on httpFetch, then it becomes a deadline only when it is a positive number', () => {
  test.each([[undefined], [null], [0], [-5], [Number.NaN], ['abc'], [Infinity]])(
    'Given timeout %p and no caller signal, then there is no deadline',
    timeout => {
      const { signal, deadline } = withDeadline(undefined, timeout);
      expect(signal).toBeUndefined();
      expect(deadline).toBeNull();
    }
  );

  test('Given timeout 0 and a caller signal, then the caller signal is used as it is', () => {
    const caller = new AbortController();
    expect(withDeadline(caller.signal, 0).signal).toBe(caller.signal);
  });

  test("Given a caller signal and a deadline, when the caller aborts first, then the combined signal carries the caller's reason, not a TimeoutError", () => {
    const caller = new AbortController();
    const { signal } = withDeadline(caller.signal, 60000);
    caller.abort();
    expect(signal.aborted).toBe(true);
    expect(signal.reason?.name).toBe('AbortError');
  });

  test('Given a deadline of 40 ms, when it runs out, then the signal aborts with a TimeoutError and not before', async () => {
    const { signal, deadline } = withDeadline(undefined, 40);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(signal.aborted).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(deadline.aborted).toBe(true);
    expect(signal.reason?.name).toBe('TimeoutError');
  });
});

describe('a timeout above 2^31-1 ms is capped instead of aborting every call after 1 ms', () => {
  // `withDeadline` passes the value to `AbortSignal.timeout`, whose timer
  // overflows above 2147483647 ms and fires after 1 ms (Node prints a
  // TimeoutOverflowWarning). Before S1b node-fetch 3 ignored `timeout`, so
  // such a value ("practically never") had no effect; now every request of
  // the caller fails at once. Low severity: the iFinder form caps its
  // timeout at 300000 ms; other callers of httpFetch are not capped here.
  test('Given timeout 3000000000 ms, when 50 ms have passed, then the deadline has not fired', async () => {
    const { signal } = withDeadline(undefined, 3_000_000_000);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(signal.aborted).toBe(false);
  });
});

jest.setTimeout(20000);

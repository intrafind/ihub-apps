// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the iFinder project browser's inputs refuse (slice S1a, security review
 * #11 and reviewer nits), before anything is stored or sent to iFinder:
 *
 *   - a filter value or folder level with a control character (C0 with
 *     U+001F, DEL, C1) or a format character (`\p{Cf}`: zero-width characters,
 *     bidirectional overrides);
 *   - a date range end that is no calendar day, or a range that ends before it
 *     starts;
 *   - a `filters` list longer than 8 KiB in UTF-8 bytes (not characters);
 *   - a search profile id longer than 200 characters on the picker's metadata
 *     lookup, which is refused, not cut to another id;
 *   - (S3a security review) a day in the years 0000 to 0099 is read as that
 *     year, not as 1900 to 1999 (H4), and a stored iFinder ref with an unknown
 *     member or an unsearchable value is refused without naming either, with
 *     the item code in `errors[]` (L3).
 */
const { ifinderFiltersSchema, MAX_FILTERS_JSON_BYTES } =
  await import('../validators/ifinderBrowserSchema.js');

const accepts = filters => ifinderFiltersSchema.safeParse(filters).success;

describe('Given a value filter, when a value holds an invisible or control character, then it is refused', () => {
  test.each([
    ['U+001F, the folder separator', 'Ada\u001fGrace'],
    ['a NUL', 'Ada\u0000'],
    ['DEL', 'Ada\u007f'],
    ['a C1 control (NEL)', 'Ada\u0085'],
    ['a C1 control (CSI)', 'Ada\u009b'],
    ['a zero-width space', 'Ada\u200bGrace'],
    ['a right-to-left override', '\u202eAda'],
    ['a byte order mark', '\ufeffAda']
  ])('%s', (_label, value) => {
    expect(accepts([{ facet: 'creators.keyword', values: [value] }])).toBe(false);
  });

  test.each([
    ['a folder level with a zero-width joiner', ['Legal', 'Con\u200dtracts']],
    ['a folder level with a C1 control', ['Legal\u0090']]
  ])('%s', (_label, node) => {
    expect(accepts([{ facet: 'navigationTree', node }])).toBe(false);
  });

  test('the control case: values in any script, with spaces and punctuation, are accepted', () => {
    expect(
      accepts([
        { facet: 'creators.keyword', values: ['Ada Lovelace', 'Müller, Jörg', '山田 太郎'] },
        { facet: 'navigationTree', node: ['Recht & Verträge', 'Q1/2026'] }
      ])
    ).toBe(true);
  });
});

describe('Given a date range filter, when its ends are not calendar days or out of order, then it is refused', () => {
  const range = value => [{ facet: 'modificationDate', range: value }];

  test.each([
    ['30 February', { from: '2026-02-30' }],
    ['month 13', { to: '2026-13-01' }],
    ['day 00', { from: '2026-01-00' }],
    ['29 February of a common year', { from: '2025-02-29' }],
    ['an end before the start', { from: '2026-03-02', to: '2026-03-01' }]
  ])('%s', (_label, value) => {
    expect(accepts(range(value))).toBe(false);
  });

  test.each([
    ['one day', { from: '2026-03-01', to: '2026-03-01' }],
    ['29 February of a leap year', { from: '2024-02-29' }],
    ['an open end', { from: '2026-01-01' }],
    ['an open start', { to: '2026-12-31' }]
  ])('%s is accepted', (_label, value) => {
    expect(accepts(range(value))).toBe(true);
  });
});

describe('Given a date range in the years 0000 to 0099, when it is checked, then the day is read in that year (security review H4)', () => {
  const range = value => [{ facet: 'modificationDate', range: value }];

  test.each([
    ['the first day of year 0', { from: '0000-01-01' }],
    ['the last day of year 99', { to: '0099-12-31' }],
    ['29 February of the leap year 4', { from: '0004-02-29' }],
    ['a range across the year 99', { from: '0099-12-31', to: '0100-01-01' }]
  ])('%s is accepted', (_label, value) => {
    expect(accepts(range(value))).toBe(true);
  });

  test.each([
    ['29 February of the common year 1', { from: '0001-02-29' }],
    ['29 February of the year 100 (not a leap year)', { from: '0100-02-29' }],
    ['31 April of the year 50', { to: '0050-04-31' }]
  ])('%s is refused', (_label, value) => {
    expect(accepts(range(value))).toBe(false);
  });
});

describe('Given a stored iFinder ref, when it holds an unknown member or a value that cannot be searched for, then INVALID_REF names neither and carries the item code (security review L3)', () => {
  const CANARY = 'QZXCANARYQZX';
  let service;
  let toErrorResponse;

  beforeAll(async () => {
    const { ProjectService } = await import('../services/projects/ProjectService.js');
    ({ toErrorResponse } = await import('../utils/errorResponse.js'));
    service = new ProjectService({ repository: {} });
  });

  /** The answer to a ref the kind refuses, as the error middleware writes it. */
  function answerTo(kind, ref) {
    try {
      service._checkKindRef(kind, ref, { admin: true });
    } catch (error) {
      expect(error.code).toBe('INVALID_REF');
      return toErrorResponse(error).body;
    }
    throw new Error('The ref was accepted');
  }

  test.each([
    ['ifinder-query', { query: 'x', [CANARY]: 1 }],
    ['ifinder-document', { documentId: 'doc-1', [CANARY]: 1 }]
  ])('an unknown member of an %s ref is refused without its name', (kind, ref) => {
    const answer = answerTo(kind, ref);
    expect(answer.status).toBe(400);
    expect(answer.errors).toEqual([
      expect.objectContaining({ pointer: '/ref', code: 'unrecognized_keys' })
    ]);
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  });

  test('an unknown member of a stored filter is refused without its name', () => {
    const answer = answerTo('ifinder-query', {
      query: 'x',
      filters: [{ facet: 'creators.keyword', values: ['a'], [CANARY]: 1 }]
    });
    expect(answer.errors).toEqual([
      expect.objectContaining({ pointer: '/ref/filters/0', code: 'unrecognized_keys' })
    ]);
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  });

  test('Given an admin project whose third item holds a bad ref, when it is created, then the pointer names that item', async () => {
    const bad = { query: 'x', filters: [{ facet: 'creators.keyword', values: ['\u0007'] }] };
    // iFinder kinds are on only when iFinder is configured; the path the
    // project route passes is what is checked here, so the kind switch is
    // passed over as for an admin, and nothing else changes.
    const { ProjectService } = await import('../services/projects/ProjectService.js');
    const admin = new ProjectService({ repository: {} });
    const check = admin._checkKindRef.bind(admin);
    admin._checkKindRef = (kind, ref, options) => check(kind, ref, { ...options, admin: true });
    let refused;
    try {
      await admin.createAdminProject(
        {
          id: 'p-pointer',
          name: { en: 'p' },
          items: [
            { kind: 'url', ref: { url: 'https://example.com/a' }, name: 'a' },
            { kind: 'url', ref: { url: 'https://example.com/b' }, name: 'b' },
            { kind: 'ifinder-query', ref: bad, name: 'c' }
          ]
        },
        { actor: { id: 'admin' } }
      );
    } catch (error) {
      refused = error;
    }
    expect(refused?.code).toBe('INVALID_REF');
    expect(toErrorResponse(refused).body.errors).toEqual([
      expect.objectContaining({
        pointer: '/items/2/ref/filters/0/values/0',
        code: 'UNSUPPORTED_CHARACTERS'
      })
    ]);
  });

  test('Given a ref the request did not send, when it is refused, then the answer points at no field', () => {
    let refused;
    try {
      service._checkKindRef(
        'ifinder-query',
        { query: 'x', [CANARY]: 1 },
        { admin: true, path: null }
      );
    } catch (error) {
      refused = error;
    }
    expect(refused?.code).toBe('INVALID_REF');
    const answer = toErrorResponse(refused).body;
    expect(answer.errors).toBeUndefined();
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  });

  test('a stored value with a control character is UNSUPPORTED_CHARACTERS, not custom, and not repeated', () => {
    const answer = answerTo('ifinder-query', {
      query: 'x',
      filters: [{ facet: 'creators.keyword', values: [`\u0007${CANARY}`] }]
    });
    expect(answer.errors).toEqual([
      expect.objectContaining({
        pointer: '/ref/filters/0/values/0',
        code: 'UNSUPPORTED_CHARACTERS'
      })
    ]);
    expect(JSON.stringify(answer)).not.toContain(CANARY);
  });

  test.each([
    [
      'one issue, named by its path',
      'ifinder-document',
      {},
      'Invalid reference for ifinder-document: documentId: Invalid input: expected string, received undefined'
    ],
    [
      'an issue without a path, named "ref"',
      'ifinder-query',
      'x',
      'Invalid reference for ifinder-query: ref: Invalid input: expected object, received string'
    ],
    [
      'two issues, joined with "; "',
      'ifinder-query',
      { query: 5, filters: 'no' },
      'Invalid reference for ifinder-query: query: Invalid input: expected string, received number; filters: Invalid input: expected array, received string'
    ]
  ])('the INVALID_REF message lists %s', (_label, kind, ref, message) => {
    expect(() => service._checkKindRef(kind, ref, { admin: true })).toThrow(
      expect.objectContaining({ code: 'INVALID_REF', message })
    );
  });
});

describe('Given a filters list, when its size is counted, then UTF-8 bytes count, not characters', () => {
  /** One value filter of `valueChars` characters of `char`, in values of at most 400. */
  function filtersOf(char, valueChars) {
    const values = [];
    for (let left = valueChars; left > 0; left -= 400)
      values.push(char.repeat(Math.min(400, left)));
    return [{ facet: 'creators.keyword', values }];
  }

  test('a list under 8 KiB in characters but over it in bytes is refused', () => {
    // 4200 characters of `ä` are 8400 bytes, plus the JSON around them.
    const filters = filtersOf('ä', 4200);
    expect(JSON.stringify(filters).length).toBeLessThan(MAX_FILTERS_JSON_BYTES);
    expect(Buffer.byteLength(JSON.stringify(filters), 'utf8')).toBeGreaterThan(
      MAX_FILTERS_JSON_BYTES
    );
    expect(accepts(filters)).toBe(false);
  });

  test('the same number of ASCII characters is accepted', () => {
    expect(accepts(filtersOf('a', 4200))).toBe(true);
  });
});

describe('Given a filter, when it holds half of a surrogate pair or an unknown member, then it is refused without repeating it (slice S3a)', () => {
  test.each([
    ['a lone high surrogate in a value', [{ facet: 'creators.keyword', values: ['Ada\uD800'] }]],
    ['a lone low surrogate in a folder level', [{ facet: 'navigationTree', node: ['\uDC00Legal'] }]]
  ])('%s is refused as UNSUPPORTED_CHARACTERS', (_label, filters) => {
    const result = ifinderFiltersSchema.safeParse(filters);
    expect(result.success).toBe(false);
    expect(result.error.issues[0].params).toEqual({ code: 'UNSUPPORTED_CHARACTERS' });
  });

  test('a whole surrogate pair (an emoji) is accepted', () => {
    expect(accepts([{ facet: 'creators.keyword', values: ['Ada \u{1F600}'] }])).toBe(true);
  });

  test('an unknown member is refused without its name in the message', () => {
    const result = ifinderFiltersSchema.safeParse([
      { facet: 'creators.keyword', values: ['Ada'], SENTINEL_MEMBER: true }
    ]);
    expect(result.success).toBe(false);
    const messages = result.error.issues.map(issue => issue.message).join(' ');
    expect(messages).not.toContain('SENTINEL_MEMBER');
  });
});

// Ran on the picker metadata lookup (`?profile=`) until S6c removed it; the batch add of the
// iFinder browser (`POST /api/projects/{projectId}/items`, `{ items }`) takes the same profile id
// in `ref.searchProfile` and refuses a long one the same way, rather than cut it to another id.
describe('Given the batch add, when the profile id of an entry is longer than 200 characters, then it answers 400 before any iFinder call', () => {
  const ADA = {
    id: 'user-ada',
    name: 'ada',
    email: 'ada@example.com',
    groups: ['authenticated']
  };
  let h;
  let projectId;
  let addItems;

  beforeAll(async () => {
    const { createHarness } = await import('./helpers/ifinderTierHarness.js');
    h = await createHarness({ users: [ADA] });
    addItems = h.handlersFor('post', '/api/projects/:projectId/items');
  });
  afterAll(() => h?.close());
  beforeEach(async () => {
    h.reset();
    const created = await h.drive(h.handlersFor('post', '/api/projects'), {
      user: ADA,
      method: 'POST',
      body: { name: 'Leases' }
    });
    expect(created.statusCode).toBe(201);
    projectId = created.body.id;
    h.ifinder.addDocument('doc-a', { title: 'Lease agreement' });
    h.ifinder.reset();
  });

  /** A batch of one entry naming `doc-a` in the profile `searchProfile`. */
  const addInProfile = searchProfile =>
    h.drive(addItems, {
      user: ADA,
      method: 'POST',
      params: { projectId },
      body: { items: [{ kind: 'ifinder-document', ref: { documentId: 'doc-a', searchProfile } }] }
    });

  test('201 characters are a 400 VALIDATION_FAILED at the entry', async () => {
    const res = await addInProfile('p'.repeat(201));
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors.map(error => error.pointer)).toEqual(['/items/0/ref/searchProfile']);
    expect(JSON.stringify(res.body)).not.toContain('p'.repeat(201));
    expect(h.ifinder.requests).toEqual([]);
  });

  test('the control case: 200 characters reach the profile check', async () => {
    const res = await addInProfile('p'.repeat(200));
    expect(res.statusCode).not.toBe(400);
  });
});

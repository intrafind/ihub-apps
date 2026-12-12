// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The shared fixtures in `tests/fixtures/ifinder-browser/` as a contract
 * (plan 4.3/4.4, backend.md 1.3–1.6), checked from the other side:
 *
 * 1. The strict schemas of `helpers/ifinderBrowserSchemas.js` really reject a
 *    fixture with one field outside the plan (a schema that accepts anything
 *    would let every fixture pass).
 * 2. Rules the schemas cannot express: the cursor's structure and offsets, the
 *    facet blocks of an unfiltered search and their full lists, the profile
 *    listing variants, the batch's partition, the problem bodies against
 *    `shared/apiErrors.js` and `shared/i18n/en.json`, the sample-data rule of
 *    the fixture README.
 */

import fs from 'fs';
import path from 'path';
import { API_ERROR_CODES } from '../../../shared/apiErrors.js';
import { projectItemSchema } from '../../../server/validators/projectSchema.js';
import {
  RESPONSE_SCHEMAS,
  decodeCursor,
  e1Schema,
  e2Schema,
  e3Schema,
  e5Schema,
  hitSchema,
  problemSchema,
  restoreDocumentIdsSchema
} from './helpers/ifinderBrowserSchemas.js';

const FIXTURE_DIR = path.resolve(__dirname, '../../fixtures/ifinder-browser');
const readFixture = name =>
  JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8'));
const ERROR_FIXTURES = fs
  .readdirSync(path.join(FIXTURE_DIR, 'errors'))
  .filter(file => file.endsWith('.json'))
  .map(file => file.replace(/\.json$/, ''))
  .sort();
const EN = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../shared/i18n/en.json'), 'utf8')
);

const issuesOf = (schema, value) => {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues;
};
const encodeCursor = payload => Buffer.from(JSON.stringify(payload)).toString('base64url');
/**
 * An example `h` of the fixtures' cursors: 32 lowercase hex digits, the shortest truncation of
 * the HMAC-SHA-256 backend.md 1.3 allows (128 bits). Made up; no server key computes it.
 */
const CURSOR_HMAC = '16166ae29f54f00d8c3b1e0a5d7f2964';

describe('the strict schemas reject a fixture with one field outside plan 4.3', () => {
  const page1 = () => readFixture('search-page1');
  const grantedOf = page => page.items[1];

  test('Given every response fixture, when one unknown top-level member is added, then its schema fails', () => {
    for (const [name, schema] of Object.entries(RESPONSE_SCHEMAS)) {
      const fixture = readFixture(name);

      expect(issuesOf(schema, fixture)).toEqual([]);
      expect(issuesOf(schema, { ...fixture, debug: true }).length).toBeGreaterThan(0);
    }
  });

  test('Given a readable hit, when it carries a field iFinder sends but the plan does not (score, teasers, html), then E3 fails', () => {
    for (const extra of [{ score: 1.2 }, { teasers: ['<em>x</em>'] }, { html: '<b>x</b>' }]) {
      const page = page1();
      Object.assign(grantedOf(page), extra);

      expect(issuesOf(e3Schema, page).length).toBeGreaterThan(0);
    }
  });

  test('Given a hit, when it carries an access member of any value, then E3 fails (E3 hits carry no access mark)', () => {
    for (const access of ['granted', 'denied', 'restricted', null, false]) {
      const page = page1();
      grantedOf(page).access = access;

      expect(issuesOf(e3Schema, page).length).toBeGreaterThan(0);
      expect(issuesOf(hitSchema, { ...grantedOf(page1()), access }).length).toBeGreaterThan(0);
    }
  });

  test('Given a hit, when its deepLink is not an absolute http(s) URL, then E3 fails', () => {
    for (const deepLink of [
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      '/api/integrations/ifinder/files/x',
      '//sharepoint.example.com/x',
      'ftp://files.example.com/x'
    ]) {
      const page = page1();
      grantedOf(page).deepLink = deepLink;

      expect(issuesOf(e3Schema, page).length).toBeGreaterThan(0);
    }
  });

  test('Given a hit, when fileType is outside the closed set or a snippet still holds <em> or an entity, then E3 fails', () => {
    const mutations = [
      hit => {
        hit.fileType = 'cad';
      },
      hit => {
        hit.snippets = [[{ text: 'der <em>Rahmenvertrag</em>', match: false }]];
      },
      hit => {
        hit.snippets = [[{ text: 'Muster &amp; Co', match: false }]];
      },
      hit => {
        hit.snippets = [[{ text: 'x'.repeat(301), match: false }]];
      },
      hit => {
        hit.snippets = [1, 2, 3, 4].map(() => [{ text: 'x', match: false }]);
      },
      hit => {
        hit.snippets = [[{ text: 'x', match: false, html: '<em>x</em>' }]];
      },
      hit => {
        hit.documentId = 'id with space';
      },
      hit => {
        hit.documentId = 'a|b';
      },
      hit => {
        hit.documentId = 'x'.repeat(1025);
      }
    ];
    for (const mutate of mutations) {
      const page = page1();
      mutate(grantedOf(page));

      expect(issuesOf(e3Schema, page).length).toBeGreaterThan(0);
    }
  });

  test('Given a document id with any one character of the BMP, then the id schema refuses exactly the characters of the plan 4.5 id rule', () => {
    const refusedByRule = char =>
      /\s/.test(char) || '"\\()|'.includes(char) || char <= '\u001f' || char === '\u007f';
    const disagreements = [];
    for (let code = 0; code <= 0xffff; code += 1) {
      if (code >= 0xd800 && code <= 0xdfff) continue; // lone surrogates are no characters
      const char = String.fromCharCode(code);
      const refused = !restoreDocumentIdsSchema.safeParse([`doc${char}1`]).success;
      if (refused !== refusedByRule(char)) disagreements.push(code.toString(16));
    }

    expect(disagreements).toEqual([]);
  });

  test('Given page 1, when nextCursor is not base64url({ v: 1, o, h }), then E3 fails', () => {
    const bad = [
      'not-a-cursor',
      encodeCursor({ v: 2, o: 20, h: CURSOR_HMAC }),
      encodeCursor({ v: 1, o: -1, h: CURSOR_HMAC }),
      encodeCursor({ v: 1, o: 20.5, h: CURSOR_HMAC }),
      encodeCursor({ v: 1, o: 1020, h: CURSOR_HMAC }),
      encodeCursor({ v: 1, o: 20, h: 'nothex' }),
      encodeCursor({ v: 1, o: 20, h: CURSOR_HMAC.toUpperCase() }),
      encodeCursor({ v: 1, o: 20, h: CURSOR_HMAC, userId: 'fixture-user' }),
      Buffer.from(JSON.stringify({ v: 1, o: 20, h: CURSOR_HMAC })).toString('base64'),
      encodeCursor({ v: 1, o: 20, h: CURSOR_HMAC }) + '='.repeat(2),
      'x'.repeat(201)
    ];
    for (const cursor of bad) {
      expect(issuesOf(e3Schema, { ...page1(), nextCursor: cursor }).length).toBeGreaterThan(0);
    }
    expect(issuesOf(e3Schema, { ...page1(), nextCursor: null })).toEqual([]);
    expect(
      issuesOf(e3Schema, { ...page1(), nextCursor: encodeCursor({ v: 1, o: 20, h: CURSOR_HMAC }) })
    ).toEqual([]);
  });

  test('Given page 1, when the cursor h is shorter than 128 bits (16 hex digits, the old plain-hash cut), then E3 fails', () => {
    const short = encodeCursor({ v: 1, o: 20, h: CURSOR_HMAC.slice(0, 16) });

    expect(issuesOf(e3Schema, { ...page1(), nextCursor: short }).length).toBeGreaterThan(0);
  });

  test('Given the profile listing, when hint or source is outside its set, then E1 fails', () => {
    const profiles = readFixture('profiles');

    expect(issuesOf(e1Schema, { ...profiles, hint: 'offline' }).length).toBeGreaterThan(0);
    expect(issuesOf(e1Schema, { ...profiles, source: 'cache' }).length).toBeGreaterThan(0);
    expect(issuesOf(e1Schema, { ...profiles, hint: 'no-profiles' })).toEqual([]);
  });

  test('Given a profile config, when a facet kind is unknown, fallbackReason is set without fallback, or frontend.md members are added, then E2 fails', () => {
    const config = readFixture('profile-config');
    const withFacet = facet => ({ ...config, facets: [...config.facets.slice(1), facet] });

    expect(
      issuesOf(e2Schema, withFacet({ id: 'x', label: 'X', kind: 'range' })).length
    ).toBeGreaterThan(0);
    expect(
      issuesOf(e2Schema, withFacet({ id: 'x', label: 'X', kind: 'terms', multi: true })).length
    ).toBeGreaterThan(0);
    expect(issuesOf(e2Schema, { ...config, fallbackReason: 'unavailable' }).length).toBeGreaterThan(
      0
    );
    expect(
      issuesOf(e2Schema, { ...readFixture('profile-config-fallback'), fallbackReason: 'oops' })
        .length
    ).toBeGreaterThan(0);
  });

  test('Given the batch answer, when skipped carries a title or added holds an object, then E5 fails', () => {
    const batch = readFixture('batch-partial');

    expect(
      issuesOf(e5Schema, {
        ...batch,
        skipped: [{ ...batch.skipped[0], title: 'leaked' }]
      }).length
    ).toBeGreaterThan(0);
    expect(
      issuesOf(e5Schema, { ...batch, added: [{ documentId: batch.added[0] }] }).length
    ).toBeGreaterThan(0);
  });

  test('Given a problem fixture, when it has an extra member or a status outside 4xx/5xx, then the problem schema fails', () => {
    const problem = readFixture('errors/rate-limited');

    expect(
      issuesOf(problemSchema, { ...problem, error: 'Too many requests' }).length
    ).toBeGreaterThan(0);
    expect(issuesOf(problemSchema, { ...problem, status: 200 }).length).toBeGreaterThan(0);
    expect(issuesOf(problemSchema, { ...problem, type: 'about:blank' }).length).toBeGreaterThan(0);
  });
});

// The cursor is opaque to the client. The fixtures carry example values in the structure of
// backend.md 1.3; that `h` is an HMAC-SHA-256 with the server's key cannot be checked without
// that key, so only its form (at least 128 bits as lowercase hex) is asserted here.
describe('cursors (plan 4.3, backend.md 1.3)', () => {
  test('Given both cursors, then they decode to { v: 1, o, h } of the same search', () => {
    const first = decodeCursor(readFixture('search-page1').nextCursor);
    const second = decodeCursor(readFixture('search-page2').nextCursor);

    expect(first).toEqual({ v: 1, o: 20, h: expect.any(String) });
    expect(second).toEqual({ v: 1, o: 40, h: first.h });
  });

  test('Given both cursors, then h is the truncated HMAC of backend.md 1.3: at least 32 lowercase hex digits (128 bits)', () => {
    for (const name of ['search-page1', 'search-page2']) {
      expect(decodeCursor(readFixture(name).nextCursor).h).toMatch(/^[0-9a-f]{32,64}$/);
    }
  });

  test('Given each cursor, then it is unpadded base64url and its offset is where the next page starts', () => {
    const page1 = readFixture('search-page1');
    const page2 = readFixture('search-page2');

    for (const cursor of [page1.nextCursor, page2.nextCursor]) {
      expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    }
    expect(decodeCursor(page1.nextCursor).o).toBe(page1.items.length);
    expect(decodeCursor(page2.nextCursor).o).toBe(page1.items.length + page2.items.length);
    expect(decodeCursor(page2.nextCursor).o).toBeLessThan(page1.total);
  });

  test('Given an empty search, then it has no cursor', () => {
    expect(readFixture('search-empty').nextCursor).toBeNull();
  });
});

describe('search pages', () => {
  test('Given every hit, then none carries an access member (E3 searches as the caller)', () => {
    const hits = [...readFixture('search-page1').items, ...readFixture('search-page2').items];

    expect(hits.filter(hit => 'access' in hit)).toEqual([]);
  });

  test('Given page 1 of an unfiltered search, then no facet value is selected and only terms facets carry counts', () => {
    const { facets } = readFixture('search-page1');

    expect(facets.flatMap(block => block.values.filter(value => value.selected))).toEqual([]);
    expect(new Set(facets.map(block => block.kind))).toEqual(new Set(['terms']));
  });

  test('Given a page, then it holds at most the default page size of 20 and total covers both pages', () => {
    const page1 = readFixture('search-page1');
    const page2 = readFixture('search-page2');

    expect(page1.items.length).toBeLessThanOrEqual(20);
    expect(page2.items.length).toBeLessThanOrEqual(20);
    expect(page1.total).toBeGreaterThanOrEqual(page1.items.length + page2.items.length);
    expect(page1.truncated).toBe(false);
    expect(page2.profileId).toBe(page1.profileId);
  });

  test('Given the empty search, then it has no hits, a zero total and an empty facet list', () => {
    expect(readFixture('search-empty')).toMatchObject({
      items: [],
      total: 0,
      truncated: false,
      facets: []
    });
  });
});

const LISTINGS = [
  'profiles',
  'profiles-fixed',
  'profiles-single',
  'profiles-hint-forbidden',
  'profiles-no-tree'
];

describe('profiles and profile configs', () => {
  test.each(LISTINGS)(
    'Given %s.json, then the default profile is listed exactly once and marked isDefault',
    name => {
      const profiles = readFixture(name);
      const defaults = profiles.items.filter(profile => profile.isDefault);

      expect(defaults.map(profile => profile.id)).toEqual([profiles.defaultProfile]);
      expect(new Set(profiles.items.map(profile => profile.id)).size).toBe(profiles.items.length);
    }
  );

  test.each(LISTINGS)(
    'Given %s.json, then a hint comes only with the configured default, whose names are the ids (iFinderScopes.listScopes)',
    name => {
      const profiles = readFixture(name);

      if (profiles.hint !== null) expect(profiles.source).toBe('configured-default');
      if (profiles.source === 'configured-default') {
        for (const profile of profiles.items) expect(profile.name).toBe(profile.id);
      }
    }
  );

  test('Given the variants, then each differs from profiles.json in what its name says', () => {
    const base = readFixture('profiles');

    expect(readFixture('profiles-fixed')).toMatchObject({ fixed: true, hint: null });
    expect(readFixture('profiles-fixed').items).toHaveLength(1);
    expect(readFixture('profiles-single')).toMatchObject({ fixed: false, hint: null });
    expect(readFixture('profiles-single').items).toHaveLength(1);
    expect(readFixture('profiles-hint-forbidden')).toMatchObject({
      hint: 'forbidden',
      source: 'configured-default'
    });
    expect(readFixture('profiles-no-tree')).toEqual({ ...base, capabilities: { tree: false } });
    expect(base).toMatchObject({ fixed: false, hint: null, capabilities: { tree: true } });
  });

  test('Given both configs, then each is a profile the listing names', () => {
    const ids = readFixture('profiles').items.map(profile => profile.id);

    expect(ids).toContain(readFixture('profile-config').id);
    expect(ids).toContain(readFixture('profile-config-fallback').id);
  });

  test('Given the fallback config, then its facets are a subset of backend.md E2 fallback set, in that order', () => {
    const FALLBACK_SET = [
      'sourceName.keyword',
      'application.keyword',
      'creators.keyword',
      'languages.keyword',
      'navigationTree',
      'modificationDate'
    ];
    const ids = readFixture('profile-config-fallback').facets.map(facet => facet.id);

    expect(ids.every(facetId => FALLBACK_SET.includes(facetId))).toBe(true);
    expect(ids).toEqual(FALLBACK_SET.filter(facetId => ids.includes(facetId)));
  });

  test('Given each config, then facet ids are unique and only a date facet has presets', () => {
    for (const name of ['profile-config', 'profile-config-fallback']) {
      const { facets } = readFixture(name);

      expect(new Set(facets.map(facet => facet.id)).size).toBe(facets.length);
      expect(facets.filter(facet => facet.presets && facet.kind !== 'date')).toEqual([]);
    }
  });
});

describe('facet values (E4)', () => {
  test('Given the terms values, then they carry no tree members', () => {
    for (const item of readFixture('facet-values').items) {
      expect(item).not.toHaveProperty('node');
      expect(item).not.toHaveProperty('hasChildren');
    }
  });

  test("Given facet-values.json, then it is the full list of page 1's application.keyword block, which says hasMore", () => {
    const page1 = readFixture('search-page1');
    const block = page1.facets.find(facet => facet.id === 'application.keyword');
    const { items } = readFixture('facet-values');

    expect(block.hasMore).toBe(true);
    expect(items.length).toBeGreaterThan(block.values.length);
    expect(items.slice(0, block.values.length)).toEqual(
      block.values.map(({ value, label, count }) => ({ value, label, count }))
    );
    // One file type per document: the counts add up to the hits of the search.
    expect(items.reduce((sum, item) => sum + item.count, 0)).toBe(page1.total);
    expect(items.map(item => item.count)).toEqual(
      [...items.map(item => item.count)].sort((a, b) => b - a)
    );
  });

  test("Given page 1's blocks without hasMore, then their counts fit the total", () => {
    const page1 = readFixture('search-page1');

    for (const block of page1.facets) {
      for (const value of block.values) expect(value.count).toBeLessThanOrEqual(page1.total);
    }
    const sources = page1.facets.find(facet => facet.id === 'sourceName.keyword');
    expect(sources.hasMore).toBe(false);
    expect(sources.values.reduce((sum, value) => sum + value.count, 0)).toBe(page1.total);
  });

  test('Given tree values, then they carry no node, and each value is a LEVEL of plan 4.2 (1..500 chars, no control character, no U+001F)', () => {
    for (const name of ['tree-root', 'tree-child']) {
      for (const item of readFixture(name).items) {
        expect(item).not.toHaveProperty('node');
        expect(item.value.length).toBeGreaterThan(0);
        expect(item.value.length).toBeLessThanOrEqual(500);
        expect(item.value).not.toMatch(/[\u0000-\u001f\u007f]/);
      }
    }
  });

  test('Given tree values, then label is the value and each value is unique among its siblings', () => {
    for (const name of ['tree-root', 'tree-child']) {
      const { items } = readFixture(name);

      for (const item of items) expect(item.label).toBe(item.value);
      expect(new Set(items.map(item => item.value)).size).toBe(items.length);
    }
  });

  test('Given tree-child.json, then it holds the children of a root folder of tree-root.json', () => {
    const root = readFixture('tree-root').items.find(item => item.value === 'SharePoint');
    const childTotal = readFixture('tree-child').items.reduce((sum, item) => sum + item.count, 0);

    expect(root.hasChildren).toBe(true);
    expect(childTotal).toBeLessThanOrEqual(root.count);
  });
});

describe('batch add (E5/E6)', () => {
  const batch = readFixture('batch-partial');
  const REASON_KEYS = [
    'QUOTA_FILES',
    'QUOTA_COLLECTION_DOCUMENTS',
    'NOT_FOUND',
    'DOCUMENT_NOT_READABLE',
    'IFINDER_FORBIDDEN',
    'INTEGRATION_SCOPE_NOT_ALLOWED',
    'UPSTREAM_ERROR',
    'TIMEOUT',
    'COLLECTION_BUSY',
    'IFINDER_WRITE_FAILED'
  ];

  test('Given the batch answer, then added, alreadyMember and skipped are disjoint and name each asked document once', () => {
    const all = [
      ...batch.added,
      ...batch.alreadyMember,
      ...batch.skipped.map(entry => entry.documentId)
    ];

    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(5);
  });

  test('Given each skipped entry, then its code is one the client maps to a reason (frontend.md 1.11)', () => {
    for (const entry of batch.skipped) expect(REASON_KEYS).toContain(entry.code);
  });

  test('Given the items, then each is a stored project item of the server schema once its view-only fields are removed', () => {
    for (const item of batch.items) {
      // serializeItem (server/services/projects/projectView.js) adds hasOriginal and turns
      // text into its summary; everything else is the stored item.
      const { hasOriginal, text, ...stored } = item;
      const result = projectItemSchema.safeParse(stored);

      expect(typeof hasOriginal).toBe('boolean');
      expect(text).toBeNull();
      expect(result.success ? [] : result.error.issues).toEqual([]);
    }
  });

  test('Given the items, then each is linked, named from iFinder, cached as buildItem sets it, and carries no item text', () => {
    for (const item of batch.items) {
      expect(item.provenance.origin).toBe('linked');
      expect(item.storage).toBe('link');
      expect(item.cache).toEqual({ ttlSeconds: 7200 });
      expect(item.text).toBeNull();
    }
  });

  test('Given the items, then they are the stored items of added and then alreadyMember, as ProjectService.addItems answers (only those of added are new)', () => {
    expect(batch.items.map(item => item.ref.documentId)).toEqual([
      ...batch.added,
      ...batch.alreadyMember
    ]);
    for (const entry of batch.skipped) {
      expect(batch.items.some(item => item.ref.documentId === entry.documentId)).toBe(false);
    }
  });
});

describe('problem fixtures (plan 4.4)', () => {
  test.each(ERROR_FIXTURES)(
    'Given errors/%s.json, then status, type and title agree with the registry and en.json',
    name => {
      const problem = readFixture(`errors/${name}`);

      expect(issuesOf(problemSchema, problem)).toEqual([]);
      expect(problem.type).toBe(`urn:ihub:problem:${problem.code}`);
      if (problem.code === 'IFINDER_FACET_UNAVAILABLE') {
        // The one new code (plan 2.4.6); S4b registers it and its text. Until then it must not
        // collide with an existing one.
        expect(API_ERROR_CODES[problem.code]).toBeUndefined();
        expect(problem.status).toBe(502);
      } else {
        expect(API_ERROR_CODES[problem.code]).toBe(problem.status);
        expect(problem.title).toBe(EN.apiErrors[problem.code]);
      }
    }
  );

  test.each(ERROR_FIXTURES)(
    'Given errors/%s.json, then detail and every errors[].message never carry request input or iFinder markup',
    name => {
      const { detail, errors = [] } = readFixture(`errors/${name}`);

      for (const text of [detail, ...errors.map(error => error.message)]) {
        expect(text.toLowerCase()).not.toContain('rahmenvertrag');
        expect(text).not.toContain('Vertrag (2024');
        expect(text).not.toMatch(/<[a-z/]/i);
        // A quoted value is an echo of a q, a prefix or a filter value.
        expect(text).not.toMatch(/["„“”]/);
        expect(text).not.toMatch(/[a-z]+\.keyword/);
      }
    }
  );

  test('Given an upstream 401, then the fixture answers 403 FORBIDDEN, never 401', () => {
    const problem = readFixture('errors/forbidden-upstream');

    expect(problem).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      details: { reason: 'upstream' }
    });
  });

  test('Given the reasons, then each details.reason is from the set plan 4.4 names', () => {
    expect(['upstream', 'unreachable', 'tls', 'unreadable']).toContain(
      readFixture('errors/upstream-error').details.reason
    );
    expect(['unsupported', 'forbidden', 'unreadable']).toContain(
      readFixture('errors/ifinder-facet-unavailable').details.reason
    );
  });

  test('Given the quota problem, then details are { limit, used } with numbers and nothing more', () => {
    const { details } = readFixture('errors/quota-files');

    expect(Object.keys(details).sort()).toEqual(['limit', 'used']);
    expect(Number.isInteger(details.limit)).toBe(true);
    expect(Number.isInteger(details.used)).toBe(true);
  });

  test('Given the scope problem, then details.available lists profile ids of the listing', () => {
    const { available } = readFixture('errors/integration-scope-not-allowed').details;

    expect(available).toEqual(readFixture('profiles').items.map(profile => profile.id));
  });

  test('Given the validation problems, then each error points into the body and names a validation item code', () => {
    const expected = {
      'validation-failed': 'UNKNOWN_FACET',
      'validation-query-syntax': 'QUERY_SYNTAX',
      'validation-unsupported-characters': 'UNSUPPORTED_CHARACTERS',
      'validation-node-not-tree': 'FACET_NOT_TREE',
      'validation-facet-kind-mismatch': 'FACET_KIND_MISMATCH',
      'validation-invalid-sort': 'INVALID_SORT'
    };
    for (const [name, code] of Object.entries(expected)) {
      const problem = readFixture(`errors/${name}`);

      expect(problem.errors.map(error => error.code)).toEqual([code]);
      expect(problem.errors[0].pointer).toMatch(/^\/(q|filters|node|items|sort)(\/|$)/);
    }
    expect(readFixture('errors/validation-query-syntax').errors[0].pointer).toBe('/q');
    expect(readFixture('errors/validation-node-not-tree').errors[0].pointer).toBe('/node');
    expect(readFixture('errors/validation-facet-kind-mismatch').errors[0].pointer).toMatch(
      /^\/filters\/\d+\/(values|range)$/
    );
    expect(readFixture('errors/validation-invalid-sort').errors[0].pointer).toBe('/sort');
  });
});

describe('sample data (fixture README)', () => {
  const ALL = fs
    .readdirSync(FIXTURE_DIR)
    .filter(file => file.endsWith('.json'))
    .map(file => fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf8'))
    .join('\n');

  test('Given every response fixture, then every URL is on an example.com host', () => {
    const hosts = [...ALL.matchAll(/https?:\/\/([^/"]+)/g)].map(match => match[1]);

    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) expect(host).toMatch(/(^|\.)example\.com$/);
  });

  test('Given every response fixture, then every e-mail address is on an example.com host', () => {
    for (const [address] of ALL.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)) {
      expect(address).toMatch(/@([\w-]+\.)*example\.com$/);
    }
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fields a user can add as a filter of the iFinder browser (plan S14,
 * decision 2.4-17, `addedFields.js`) and how the filter compiler takes them
 * (`resolveSearchFilters` with `addedFacets`): which catalog fields are
 * offered, the denylist, the cap of 300, and the limit of five added fields
 * in one request.
 */
import {
  ADDED_FIELD_DENYLIST,
  MAX_ADDABLE_FIELDS,
  addableFieldsOf,
  facetIdsOf,
  isDeniedField
} from '../services/integrations/ifinder/addedFields.js';
import {
  compileSearchFilters,
  resolveSearchFilters
} from '../services/integrations/ifinder/filterCompiler.js';
import { facetLabel } from '../services/integrations/ifinder/profileConfig.js';
import { IFINDER_MAX_ADDED_FIELDS } from '../validators/ifinderBrowserSchema.js';
import en from '../../shared/i18n/en.json' with { type: 'json' };

/** A catalog field as `profileConfig.js` keeps it. */
const text = (name, { aggregation = `${name}.keyword`, filter = `${name}.keyword` } = {}) => ({
  name,
  type: 'text',
  filter,
  aggregation
});
const typed = (name, type, extra = {}) => ({
  name,
  type,
  filter: name,
  aggregation: name,
  ...extra
});

/** The profile of the acceptance criterion: Source and File type. */
const PROFILE_FACETS = [
  { id: 'sourceName.keyword', kind: 'terms' },
  { id: 'application.keyword', kind: 'terms' }
];

/** A catalog with something of every kind the module comment names. */
function catalog(fields) {
  return { aggregatable: new Set(), sortable: new Set(), fields };
}

const ACCEPTANCE_CATALOG = catalog([
  text('sourceName'),
  text('application'),
  text('creators'),
  typed('modificationDate', 'date'),
  text('content', { aggregation: null, filter: null }),
  text('aclAllows'),
  typed('aclAllowsFolder_3', 'keyword'),
  text('aclDeniesFolder'),
  typed('aclInheritanceBreak', 'keyword'),
  text('permissions'),
  text('security.credentials.username'),
  text('accessInfo.deepLink'),
  text('application_hint'),
  text('idHash'),
  text('contentHash'),
  typed('agentType', 'keyword'),
  typed('_id', 'keyword'),
  typed('OR', 'keyword'),
  typed('navigationTree', 'tree_keyword'),
  typed('contentLength', 'long'),
  typed('enrichment.hasEntities', 'boolean'),
  typed('cust.region', 'keyword')
]);

describe('addableFieldsOf (E8 without labels)', () => {
  test('Given a profile with Source and File type and a catalog with creators and modificationDate, then both come back with their kinds and nothing of the profile, the denylist or a field a filter cannot name does', () => {
    expect(addableFieldsOf(ACCEPTANCE_CATALOG, PROFILE_FACETS)).toEqual([
      { id: 'creators.keyword', kind: 'terms' },
      { id: 'cust.region', kind: 'terms' },
      { id: 'enrichment.hasEntities', kind: 'terms' },
      { id: 'modificationDate', kind: 'date' }
    ]);
  });

  test('A field that serves no aggregation is no value list, and a date takes its filter name', () => {
    const fields = addableFieldsOf(
      catalog([
        text('title', { aggregation: null }),
        typed('creationDate', 'date', { filter: 'creationDate', aggregation: null })
      ]),
      []
    );
    expect(fields).toEqual([{ id: 'creationDate', kind: 'date' }]);
  });

  test('No catalog, or a catalog without its field list, lists nothing', () => {
    expect(addableFieldsOf(null, PROFILE_FACETS)).toEqual([]);
    expect(addableFieldsOf({ aggregatable: new Set(), sortable: new Set() }, [])).toEqual([]);
  });

  test('Two catalog fields with one facet name are listed once', () => {
    const fields = addableFieldsOf(
      catalog([text('creators'), typed('creators.keyword', 'keyword')]),
      []
    );
    expect(fields).toEqual([{ id: 'creators.keyword', kind: 'terms' }]);
  });

  test(`At most ${MAX_ADDABLE_FIELDS} fields, the first by id, whatever the order of the catalog`, () => {
    const many = Array.from({ length: 320 }, (_, index) =>
      typed(`cust.f${String(319 - index).padStart(3, '0')}`, 'keyword')
    );
    const fields = addableFieldsOf(catalog(many), []);
    expect(fields).toHaveLength(MAX_ADDABLE_FIELDS);
    expect(fields[0].id).toBe('cust.f000');
    expect(fields.at(-1).id).toBe('cust.f299');
  });
});

describe('The denylist (security and system fields)', () => {
  test.each([
    'aclAllows',
    'aclAllows.keyword',
    'aclDenies',
    'aclAllowsFolder_12',
    'aclDeniesFolder.keyword',
    'aclInheritanceBreak',
    'ACLALLOWS',
    'permissions.keyword',
    'filePermission',
    'security.credentials.secret',
    'accessInfo.download.itemId',
    'accessInfo',
    'sourceName_hint',
    '_id',
    '_exists_',
    'id',
    'idHash',
    'contentHash.keyword',
    'schemaVersion',
    'context',
    'agentType',
    'agentTags.keyword',
    'agentVersion'
  ])('%s is denied', name => {
    expect(isDeniedField(name)).toBe(true);
  });

  test.each([
    'creators.keyword',
    'sourceName.keyword',
    'modificationDate',
    'cust.region',
    'accessible',
    'identifier',
    'contextual.keyword',
    'agents.keyword'
  ])('%s is not denied', name => {
    expect(isDeniedField(name)).toBe(false);
  });

  test('The denylist is a fixed list of patterns in code', () => {
    expect(Object.isFrozen(ADDED_FIELD_DENYLIST)).toBe(true);
    expect(ADDED_FIELD_DENYLIST.every(pattern => pattern instanceof RegExp)).toBe(true);
  });
});

describe('Labels of an added field (decision 2.4-17)', () => {
  const translations = new Map([['ifs.filter.cust.region', new Map([['label_de_DE', 'Region']])]]);

  test("iFinder's label first, then iHub's, then the field without .keyword", () => {
    const labels = { language: 'de', translations, locale: en };
    expect(facetLabel('cust.region.keyword', labels, { bareFallback: true })).toBe('Region');
    expect(facetLabel('creators.keyword', labels, { bareFallback: true })).toBe('Author');
    expect(facetLabel('cust.other.keyword', labels, { bareFallback: true })).toBe('cust.other');
  });

  test('A profile facet keeps the field id as its last resort', () => {
    expect(facetLabel('cust.other.keyword', { language: 'en', locale: en })).toBe(
      'cust.other.keyword'
    );
  });
});

describe('facetIdsOf', () => {
  test('takes the facet of every filter that names one, and nothing else', () => {
    expect(
      facetIdsOf([{ facet: 'a.keyword', values: ['x'] }, null, 'x', { facet: 3 }, { facet: 'b' }])
    ).toEqual(['a.keyword', 'b']);
    expect(facetIdsOf(undefined)).toEqual([]);
  });
});

describe('The filter compiler with added fields', () => {
  const ADDED = [
    { id: 'creators.keyword', kind: 'terms' },
    { id: 'modificationDate', kind: 'date' }
  ];

  test('A filter on an added field resolves, marked as added, and compiles as a profile facet would', () => {
    const filters = [
      { facet: 'application.keyword', values: ['PDF'] },
      { facet: 'creators.keyword', values: ['Doe, Jane'] },
      { facet: 'modificationDate', range: { from: '2025-01-01' } }
    ];
    const { issues, resolved } = resolveSearchFilters(filters, {
      facets: PROFILE_FACETS,
      addedFacets: ADDED
    });
    expect(issues).toEqual([]);
    expect(resolved.map(entry => [entry.field, entry.kind, entry.added ?? false])).toEqual([
      ['application.keyword', 'terms', false],
      ['creators.keyword', 'terms', true],
      ['modificationDate', 'date', true]
    ]);
    expect(compileSearchFilters(filters, { facets: PROFILE_FACETS, addedFacets: ADDED })).toEqual([
      '(application.keyword:"PDF")',
      '(creators.keyword:"Doe, Jane")',
      '(modificationDate:[2025-01-01 TO *])'
    ]);
  });

  test('A field on neither list stays UNKNOWN_FACET', () => {
    const { issues } = resolveSearchFilters([{ facet: 'aclAllows.keyword', values: ['x'] }], {
      facets: PROFILE_FACETS,
      addedFacets: ADDED
    });
    expect(issues).toEqual([
      expect.objectContaining({ path: ['filters', 0, 'facet'], code: 'UNKNOWN_FACET' })
    ]);
  });

  test('The kind of an added field holds: values on an added date field are FACET_KIND_MISMATCH', () => {
    const { issues } = resolveSearchFilters([{ facet: 'modificationDate', values: ['2025'] }], {
      facets: PROFILE_FACETS,
      addedFacets: ADDED
    });
    expect(issues).toEqual([
      expect.objectContaining({ path: ['filters', 0, 'values'], code: 'FACET_KIND_MISMATCH' })
    ]);
  });

  test('A profile facet of the same id wins over an added field and is not counted as added', () => {
    const { resolved } = resolveSearchFilters([{ facet: 'application.keyword', values: ['PDF'] }], {
      facets: PROFILE_FACETS,
      addedFacets: [{ id: 'application.keyword', kind: 'terms' }]
    });
    expect(resolved[0].added).toBeUndefined();
  });

  const SIX = Array.from({ length: 6 }, (_, index) => ({
    id: `cust.f${index}`,
    kind: 'terms'
  }));

  test(`${IFINDER_MAX_ADDED_FIELDS} added fields are taken, the sixth is TOO_MANY_ADDED_FIELDS at its facet, and nothing is resolved`, () => {
    const filters = SIX.map(field => ({ facet: field.id, values: ['x'] }));
    const five = resolveSearchFilters(filters.slice(0, 5), {
      facets: PROFILE_FACETS,
      addedFacets: SIX
    });
    expect(five.issues).toEqual([]);
    expect(five.resolved).toHaveLength(5);

    const six = resolveSearchFilters(filters, { facets: PROFILE_FACETS, addedFacets: SIX });
    expect(six.resolved).toEqual([]);
    expect(six.issues).toEqual([
      {
        path: ['filters', 5, 'facet'],
        code: 'TOO_MANY_ADDED_FIELDS',
        message: expect.any(String)
      }
    ]);
    expect(six.issues[0].message).not.toMatch(/cust\.f5/);
  });

  test('Two filters on one added field count once, and the profile facets never count', () => {
    const filters = [
      ...SIX.slice(0, 5).map(field => ({ facet: field.id, values: ['x'] })),
      { facet: 'cust.f0', values: ['y'], exclude: true },
      { facet: 'sourceName.keyword', values: ['Intranet'] },
      { facet: 'application.keyword', values: ['PDF'] }
    ];
    const { issues, resolved } = resolveSearchFilters(filters, {
      facets: PROFILE_FACETS,
      addedFacets: SIX
    });
    expect(issues).toEqual([]);
    expect(resolved).toHaveLength(8);
  });

  test('A stored ref is pointed at under its own path', () => {
    const filters = SIX.map(field => ({ facet: field.id, values: ['x'] }));
    const { issues } = resolveSearchFilters(filters, {
      facets: PROFILE_FACETS,
      addedFacets: SIX,
      path: ['ref', 'filters']
    });
    expect(issues[0].path).toEqual(['ref', 'filters', 5, 'facet']);
  });

  test('compileSearchFilters refuses six added fields with VALIDATION_FAILED', () => {
    const filters = SIX.map(field => ({ facet: field.id, values: ['x'] }));
    expect(() =>
      compileSearchFilters(filters, { facets: PROFILE_FACETS, addedFacets: SIX })
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });
});

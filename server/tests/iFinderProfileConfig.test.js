// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser configuration of an iFinder search profile (slice S2):
 *
 * - `parseSearchConfiguration` reads every `getconfiguration` fixture in
 *   `fixtures/ifinder/getconfiguration/` in strict mode, so a key iHub does not
 *   know fails here before it is silently ignored in production;
 * - `profileConfig.js` turns a `facetConfig` into facets (order, kinds, the cap
 *   of ten, dropped names), labels them by the precedence iFinder translation →
 *   iHub i18n → field id, offers the sort orders the field catalog allows, and
 *   falls back with a reason, counted once per answer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSearchConfiguration } from '../services/integrations/iFinderSearchProfiles.js';
import iFinderSearchProfiles from '../services/integrations/iFinderSearchProfiles.js';
import iFinderService from '../services/integrations/iFinderService.js';
import configCache from '../configCache.js';
import {
  facetLabel,
  facetsFromConfig,
  fallbackFacets,
  getFieldCatalog,
  getProfileConfig,
  resetFieldCatalog,
  resolveLanguage,
  sortOptions,
  FALLBACK_FACET_IDS,
  MAX_FACETS
} from '../services/integrations/ifinder/profileConfig.js';
import { IFinderError } from '../services/integrations/ifinder/IFinderError.js';
import { initializeMetrics } from '../telemetry/metrics.js';
import logger from '../utils/logger.js';
import en from '../../shared/i18n/en.json' with { type: 'json' };
import de from '../../shared/i18n/de.json' with { type: 'json' };

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures/ifinder/getconfiguration');

/** A fixture as iFinder sends it: without the `_source` note. */
function wireForm(file) {
  const { _source: note, ...payload } = JSON.parse(
    fs.readFileSync(path.join(FIXTURES, file), 'utf8')
  );
  return { note, payload };
}

/** A `facetConfig` as `parseSearchConfiguration` reads it. */
function readConfig(lists) {
  const config = {
    malformed: false,
    standard: [],
    hierarchical: [],
    dateFilter: [],
    expanded: [],
    ...lists
  };
  config.entryCount =
    config.standard.length + config.hierarchical.length + config.dateFilter.length;
  return config;
}

const EN = { language: 'en', locale: en, translations: new Map() };

describe('the getconfiguration fixtures', () => {
  const files = fs.readdirSync(FIXTURES).filter(file => file.endsWith('.json'));

  test('Given the fixture directory, then it holds the 6.x form and the legacy _facet.* form', () => {
    expect(files.sort()).toEqual(['6.x-current.json', 'legacy-facet-names.json']);
  });

  test.each(files)(
    'Given %s, when it is parsed strictly, then every key is one iHub knows and the note says where it came from',
    file => {
      const { note, payload } = wireForm(file);
      expect(note.join(' ')).toMatch(/derived from source, not recorded/i);
      expect(note.join(' ')).toMatch(/\.java:\d+/);
      const configuration = parseSearchConfiguration(payload, { strict: true });
      expect(configuration.profiles.length).toBeGreaterThan(0);
      for (const profile of configuration.profiles) {
        expect(configuration.facetConfigs.get(profile.id)).toMatchObject({ malformed: false });
      }
    }
  );

  test('Given the 6.x form, then the profiles, their facets and the administrator labels are read', () => {
    const configuration = parseSearchConfiguration(wireForm('6.x-current.json').payload);
    expect(configuration.profiles).toEqual([
      { id: 'searchprofile-standard', name: 'Global', isDefault: true },
      { id: 'searchprofile-confluence', name: 'Confluence', isDefault: false }
    ]);
    expect(configuration.facetConfigs.get('searchprofile-standard')).toMatchObject({
      hierarchical: ['navigationTree'],
      dateFilter: ['modificationDate'],
      expanded: ['sourceName.keyword']
    });
    expect(configuration.translations.get('ifs.filter.creators').get('label_de_DE')).toBe(
      'Verfasser'
    );
  });

  test('Given an answer with a key iHub does not know, when it is parsed strictly, then the parser names it; tolerantly, it is ignored', () => {
    const { payload } = wireForm('6.x-current.json');
    const sources = payload.results.find(block => block.sources).sources;
    sources[0].facetConfig.searchFilter = [];
    expect(() => parseSearchConfiguration(payload, { strict: true })).toThrow(
      /unknown key at \$\.results\[3\]\.sources\[0\]\.facetConfig\.searchFilter/
    );
    expect(parseSearchConfiguration(payload).profiles).toHaveLength(2);
  });

  test('Given a translations key such as ifs.filter.__proto__, then it stays a key of a Map and touches no prototype', () => {
    const configuration = parseSearchConfiguration({
      results: [
        { translations: JSON.parse('{"ifs.filter.__proto__": {"label_en_EN": "x"}}') },
        { sources: [{ value: Buffer.from('p').toString('base64'), name: 'P' }] }
      ]
    });
    expect(configuration.translations.get('ifs.filter.__proto__').get('label_en_EN')).toBe('x');
    expect({}.label_en_EN).toBeUndefined();
  });
});

describe('what the per-user cache keeps of a getconfiguration answer', () => {
  const B64 = id => Buffer.from(id).toString('base64');
  const parse = (translations, name = 'Profile') =>
    parseSearchConfiguration({
      results: [{ translations }, { sources: [{ value: B64('p'), name }] }]
    });

  test('Given translations of every searchbar text, then only ifs.filter.* keys and label_xx_XX entries are kept', () => {
    const { translations } = parse({
      'ifs.filter.creators': { label_de_DE: 'Verfasser', label_de: 'x', tooltip_de_DE: 'y' },
      'ifs.search.placeholder': { label_de_DE: 'Suchen' },
      'ifs.filter.application': { labelDE: 'z' }
    });
    expect([...translations.keys()]).toEqual(['ifs.filter.creators']);
    expect([...translations.get('ifs.filter.creators').entries()]).toEqual([
      ['label_de_DE', 'Verfasser']
    ]);
  });

  test('Given control and bidi override characters in a label and a profile name, then they are stripped', () => {
    const configuration = parse(
      { 'ifs.filter.creators': { label_en_EN: 'Au\u0007th\u202Eor\u2066\u0000' } },
      'Ver\u202Dträ\u0009ge\u2069\u001b'
    );
    expect(configuration.translations.get('ifs.filter.creators').get('label_en_EN')).toBe('Author');
    expect(configuration.profiles[0].name).toBe('Verträge');
  });

  test('Given a profile name of 5000 characters, then it is cut to 200; a name of control characters only becomes the id', () => {
    expect(parse({}, `${'N'.repeat(4999)}😀`).profiles[0].name).toBe('N'.repeat(200));
    expect(parse({}, `${'N'.repeat(199)}😀tail`).profiles[0].name).toBe(`${'N'.repeat(199)}😀`);
    expect(parse({}, '\u0000\u202E').profiles[0].name).toBe('p');
  });

  test('Given a label of 5000 characters, then it is kept whole: labels are not cut', () => {
    const long = 'L'.repeat(5000);
    const { translations } = parse({ 'ifs.filter.application': { label_en_EN: long } });
    expect(translations.get('ifs.filter.application').get('label_en_EN')).toBe(long);
  });

  test('Given expired entries of other users, when a new entry is written, then the expired ones are swept', async () => {
    const original = iFinderSearchProfiles.fetchSearchConfiguration;
    iFinderSearchProfiles.reset();
    iFinderSearchProfiles.fetchSearchConfiguration = async () => ({
      profiles: [],
      facetConfigs: new Map(),
      translations: new Map()
    });
    try {
      const past = Date.now() - 1;
      iFinderSearchProfiles.cache.set('old-list', { value: {}, expiresAt: past });
      iFinderSearchProfiles.failures.set('old-refusal', { error: new Error('x'), expiresAt: past });
      iFinderSearchProfiles.cache.set('live', { value: {}, expiresAt: Date.now() + 60000 });
      await iFinderSearchProfiles.getUserSearchConfiguration({
        user: { id: 'user-new' },
        baseUrl: 'http://ifinder.test'
      });
      expect([...iFinderSearchProfiles.cache.keys()].sort()).toEqual([
        'http://ifinder.test::ifinder::user-new',
        'live'
      ]);
      expect(iFinderSearchProfiles.failures.size).toBe(0);
    } finally {
      iFinderSearchProfiles.fetchSearchConfiguration = original;
      iFinderSearchProfiles.reset();
    }
  });
});

describe('facets from a facetConfig', () => {
  test('Given the 6.x default profile, then the facets come in the order standard, hierarchical, date, with their kinds, cut to ten', () => {
    const configuration = parseSearchConfiguration(wireForm('6.x-current.json').payload);
    const { facets } = facetsFromConfig(configuration.facetConfigs.get('searchprofile-standard'), {
      ...EN,
      translations: configuration.translations
    });
    expect(facets).toHaveLength(MAX_FACETS);
    expect(facets.map(facet => [facet.id, facet.kind, facet.expanded])).toEqual([
      ['sourceName.keyword', 'terms', true],
      ['application.keyword', 'terms', false],
      ['labels.keyword', 'terms', false],
      ['creators.keyword', 'terms', false],
      ['navigationTree', 'tree', false],
      ['languages.keyword', 'terms', false],
      ['message.sender.keyword', 'terms', false],
      ['message.recipients.keyword', 'terms', false],
      ['task.status.keyword', 'terms', false],
      ['modificationDate', 'date', false]
    ]);
    expect(facets.at(-1).presets).toEqual(['7d', '30d', '12m']);
    expect(facets.map(facet => facet.label).slice(0, 5)).toEqual([
      'Source',
      'File type',
      'labels.keyword',
      'Written by',
      'Folder'
    ]);
  });

  test('Given more than ten facets, then the first ten are kept', () => {
    const standard = Array.from({ length: 12 }, (_, n) => `cust.f${n}`);
    const { facets } = facetsFromConfig(readConfig({ standard }), EN);
    expect(facets.map(facet => facet.id)).toEqual(standard.slice(0, 10));
  });

  test('Given names that are not field ids (a $$LANG$$ marker, a # as in sourceName#de.keyword), then they are dropped and the others kept', () => {
    const { facets } = facetsFromConfig(
      readConfig({
        standard: ['sourceName#$$LANG$$.keyword', 'title.$$LANG$$', 'creators.keyword']
      }),
      EN
    );
    expect(facets.map(facet => facet.id)).toEqual(['creators.keyword']);
  });

  test('Given meta fields and operator words, which no filter can name, then they are dropped and the others kept (security L4)', () => {
    const { facets } = facetsFromConfig(
      readConfig({
        standard: ['_index', 'creators.keyword', 'OR', '_exists_', 'NOT', 'application.keyword'],
        hierarchical: ['_id']
      }),
      EN
    );
    expect(facets.map(facet => facet.id)).toEqual(['creators.keyword', 'application.keyword']);
  });

  test('Given only names that are not field ids, then the reason is unreadable', () => {
    expect(facetsFromConfig(readConfig({ standard: ['a#b', '$$LANG$$'] }), EN)).toEqual({
      reason: 'unreadable'
    });
  });

  test('Given a _facet.* name, then the reason is legacy_facets', () => {
    const configuration = parseSearchConfiguration(wireForm('legacy-facet-names.json').payload);
    expect(facetsFromConfig(configuration.facetConfigs.get('ifall'), EN)).toEqual({
      reason: 'legacy_facets'
    });
  });

  test('Given no facetConfig, then the reason is unavailable; a malformed one, unreadable; an empty one, no facets', () => {
    expect(facetsFromConfig(null, EN)).toEqual({ reason: 'unavailable' });
    expect(facetsFromConfig(undefined, EN)).toEqual({ reason: 'unavailable' });
    expect(facetsFromConfig({ malformed: true }, EN)).toEqual({ reason: 'unreadable' });
    expect(facetsFromConfig(readConfig({}), EN)).toEqual({ facets: [] });
  });

  test('Given a facetConfig whose role is not a list, then the parser marks it malformed', () => {
    const configuration = parseSearchConfiguration({
      results: [
        {
          sources: [
            {
              value: Buffer.from('p').toString('base64'),
              facetConfig: { standard: 'creators.keyword' }
            }
          ]
        }
      ]
    });
    expect(configuration.facetConfigs.get('p')).toEqual({ malformed: true });
  });
});

describe('labels', () => {
  const translations = new Map([
    ['ifs.filter.creators.keyword', new Map([['label_de_DE', 'Verfasser (exakt)']])],
    [
      'ifs.filter.creators',
      new Map([
        ['label_de_DE', 'Verfasser'],
        ['label_en_EN', 'Writer']
      ])
    ],
    ['ifs.filter.application', new Map([['label_en_EN', '<b>Kind</b> & "type"']])]
  ]);

  test('Given an iFinder translation for the full field id, then it wins over the one without .keyword', () => {
    expect(facetLabel('creators.keyword', { language: 'de', locale: de, translations })).toBe(
      'Verfasser (exakt)'
    );
  });

  test('Given an iFinder translation for the field without .keyword only, then it is used', () => {
    expect(facetLabel('creators.keyword', { language: 'en', locale: en, translations })).toBe(
      'Writer'
    );
  });

  test('Given no iFinder translation for the language, then iHub i18n ifinder.facets.<field> is used', () => {
    expect(facetLabel('sourceName.keyword', { language: 'de', locale: de, translations })).toBe(
      'Quelle'
    );
    expect(facetLabel('modificationDate', { language: 'en', locale: en, translations })).toBe(
      'Modified'
    );
  });

  test('Given neither, then the label is the field id', () => {
    expect(facetLabel('cust.region', { language: 'de', locale: de, translations })).toBe(
      'cust.region'
    );
  });

  test('Given a translation with markup, then it is returned as plain text, unchanged: the client renders it as text', () => {
    expect(facetLabel('application.keyword', { language: 'en', locale: en, translations })).toBe(
      '<b>Kind</b> & "type"'
    );
  });

  test('Given an administrator override of the locale, then it is used before the bundled text', () => {
    const locale = { ifinder: { facets: { creators: 'Urheber' } } };
    expect(facetLabel('creators.keyword', { language: 'de', locale })).toBe('Urheber');
  });

  test('Given every i18n key the facets and sort orders use, then en and de both carry it', () => {
    for (const table of [en, de]) {
      for (const id of FALLBACK_FACET_IDS) {
        expect(typeof table.ifinder.facets[id.replace(/\.keyword$/, '')]).toBe('string');
      }
      expect(Object.keys(table.ifinder.sort).sort()).toEqual([
        'newestFirst',
        'oldestFirst',
        'relevance'
      ]);
    }
  });

  test('Given a lang, then its base subtag is used; else the platform default; else en', () => {
    const original = configCache.getPlatform;
    try {
      configCache.getPlatform = () => ({ defaultLanguage: 'de' });
      expect(resolveLanguage('de-AT')).toBe('de');
      expect(resolveLanguage('EN')).toBe('en');
      expect(resolveLanguage('../../etc')).toBe('de');
      expect(resolveLanguage(undefined)).toBe('de');
      configCache.getPlatform = () => ({});
      expect(resolveLanguage(undefined)).toBe('en');
    } finally {
      configCache.getPlatform = original;
    }
  });
});

describe('sort orders and the fallback facets', () => {
  test('Given no field catalog, then all three sort orders are offered', () => {
    expect(sortOptions(null, en).map(option => option.id)).toEqual([
      'relevance',
      '-modificationDate',
      'modificationDate'
    ]);
  });

  test('Given a catalog in which the date does not sort, then only relevance is offered', () => {
    const catalog = { aggregatable: new Set(), sortable: new Set(['title']) };
    expect(sortOptions(catalog, de)).toEqual([{ id: 'relevance', label: 'Relevanz' }]);
  });

  test('Given a catalog, then the fallback facets are only those the index aggregates on', () => {
    const catalog = {
      aggregatable: new Set(['sourceName.keyword', 'modificationDate']),
      sortable: new Set()
    };
    expect(fallbackFacets(catalog, EN)).toEqual([
      { id: 'sourceName.keyword', label: 'Source', kind: 'terms', expanded: true },
      {
        id: 'modificationDate',
        label: 'Modified',
        kind: 'date',
        expanded: false,
        presets: ['7d', '30d', '12m']
      }
    ]);
  });
});

describe('getProfileConfig: where the facets come from', () => {
  const USER = { id: 'user-ada', groups: ['authenticated'] };
  const PROFILE = { id: 'contracts', name: 'Verträge' };
  const LISTED = { source: 'ifinder', scopes: [{ id: 'contracts' }] };
  const saved = {};
  let fallbacks;
  let fieldReads;

  beforeAll(() => {
    saved.getConfig = iFinderService.getConfig;
    saved.getFields = iFinderService.getFields;
    saved.getUserSearchConfiguration = iFinderSearchProfiles.getUserSearchConfiguration;
    iFinderService.getConfig = () => ({
      baseUrl: 'http://ifinder.test',
      searchProfileApplication: 'ifinder'
    });
  });

  afterAll(() => {
    Object.assign(iFinderService, { getConfig: saved.getConfig, getFields: saved.getFields });
    iFinderSearchProfiles.getUserSearchConfiguration = saved.getUserSearchConfiguration;
  });

  beforeEach(() => {
    resetFieldCatalog();
    fieldReads = 0;
    iFinderService.getFields = async () => {
      fieldReads += 1;
      return {
        totalFields: 1,
        aggregatable: [...FALLBACK_FACET_IDS],
        sortable: ['modificationDate']
      };
    };
    fallbacks = [];
    initializeMetrics({
      getMeter: () => ({
        createHistogram: () => ({ record: () => {} }),
        createCounter: name => ({
          add: (value, labels) => {
            if (name === 'ihub.ifinder.profile_config.fallbacks') fallbacks.push([value, labels]);
          }
        }),
        createUpDownCounter: () => ({ add: () => {} }),
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
  });

  const configurationWith = facetConfig => ({
    profiles: [{ id: 'contracts', name: 'Verträge', isDefault: true }],
    facetConfigs: new Map([['contracts', facetConfig]]),
    translations: new Map()
  });

  test.each([
    [
      'the listing fell back after a 403',
      { source: 'configured-default', hint: 'forbidden' },
      'forbidden'
    ],
    [
      'the listing fell back otherwise',
      { source: 'configured-default', hint: 'unavailable' },
      'unavailable'
    ]
  ])(
    'Given %s, then the configuration is not read again and the reason is %s',
    async (_l, listing, reason) => {
      iFinderSearchProfiles.getUserSearchConfiguration = async () => {
        throw new Error('must not be read');
      };
      const body = await getProfileConfig({ user: USER, profile: PROFILE, listing, lang: 'en' });
      expect(body).toMatchObject({ source: 'fallback', fallbackReason: reason });
      expect(fallbacks).toEqual([[1, { 'ihub.ifinder.fallback_reason': reason }]]);
    }
  );

  test.each([
    ['refuses it (403)', new IFinderError('x', { kind: 'http', status: 403 }), 'forbidden'],
    ['answers something unreadable', new IFinderError('x', { kind: 'shape' }), 'unreadable'],
    ['cannot be reached', new IFinderError('x', { kind: 'network' }), 'unavailable']
  ])(
    'Given the re-read of the configuration fails because iFinder %s, then the reason is %s',
    async (_l, error, reason) => {
      iFinderSearchProfiles.getUserSearchConfiguration = async () => {
        throw error;
      };
      const body = await getProfileConfig({ user: USER, profile: PROFILE, listing: LISTED });
      expect(body.fallbackReason).toBe(reason);
      expect(fallbacks).toEqual([[1, { 'ihub.ifinder.fallback_reason': reason }]]);
    }
  );

  test('Given the caller went away during the read, then the read error is rethrown, not answered as a fallback', async () => {
    const controller = new AbortController();
    const aborted = new IFinderError('aborted', { kind: 'aborted' });
    iFinderSearchProfiles.getUserSearchConfiguration = async () => {
      controller.abort();
      throw aborted;
    };
    await expect(
      getProfileConfig({ user: USER, profile: PROFILE, listing: LISTED, signal: controller.signal })
    ).rejects.toBe(aborted);
    expect(fallbacks).toEqual([]);
  });

  test('Given the profile own facets, then the source is ifinder and nothing is counted', async () => {
    iFinderSearchProfiles.getUserSearchConfiguration = async () =>
      configurationWith(readConfig({ standard: ['creators.keyword'] }));
    const body = await getProfileConfig({
      user: USER,
      profile: PROFILE,
      listing: LISTED,
      lang: 'de'
    });
    expect(body).toEqual({
      id: 'contracts',
      name: 'Verträge',
      source: 'ifinder',
      facets: [{ id: 'creators.keyword', label: 'Autor', kind: 'terms', expanded: false }],
      sortOptions: [
        { id: 'relevance', label: 'Relevanz' },
        { id: '-modificationDate', label: 'Neueste zuerst' },
        { id: 'modificationDate', label: 'Älteste zuerst' }
      ]
    });
    expect(fallbacks).toEqual([]);
  });

  test('Given two profile reads within ten minutes, then the field catalog is read once; a failed read is not kept', async () => {
    iFinderSearchProfiles.getUserSearchConfiguration = async () => configurationWith(null);
    await getProfileConfig({ user: USER, profile: PROFILE, listing: LISTED });
    await getProfileConfig({ user: USER, profile: PROFILE, listing: LISTED });
    expect(fieldReads).toBe(1);

    resetFieldCatalog();
    iFinderService.getFields = async () => {
      fieldReads += 1;
      throw new IFinderError('down', { kind: 'network' });
    };
    expect(await getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' })).toBeNull();
    expect(await getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' })).toBeNull();
    expect(fieldReads).toBe(3);
  });

  test('Given iFinder answers the field catalog without any field (an empty body), then it is not kept and nothing is assumed missing', async () => {
    resetFieldCatalog();
    const before = fieldReads;
    iFinderService.getFields = async () => {
      fieldReads += 1;
      return { totalFields: 0, aggregatable: [], sortable: [] };
    };
    expect(await getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' })).toBeNull();
    expect(await getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' })).toBeNull();
    expect(fieldReads - before).toBe(2);

    iFinderSearchProfiles.getUserSearchConfiguration = async () => configurationWith(null);
    const body = await getProfileConfig({
      user: USER,
      profile: PROFILE,
      listing: LISTED,
      lang: 'en'
    });
    expect(body.facets.map(facet => facet.id)).toEqual([...FALLBACK_FACET_IDS]);
    expect(body.sortOptions.map(option => option.id)).toEqual([
      'relevance',
      '-modificationDate',
      'modificationDate'
    ]);
  });

  test('Given iFinder refused the user the configuration (listing hint forbidden), when a profile is read, then the field catalog is not asked for at all', async () => {
    const listing = { source: 'configured-default', hint: 'forbidden', scopes: [] };
    const body = await getProfileConfig({ user: USER, profile: PROFILE, listing, lang: 'en' });
    expect(body.fallbackReason).toBe('forbidden');
    expect(body.facets.map(facet => facet.id)).toEqual([...FALLBACK_FACET_IDS]);
    expect(fieldReads).toBe(0);
  });

  describe('one shared catalog read per base URL', () => {
    let pending;
    let signals;

    beforeEach(() => {
      signals = [];
      iFinderService.getFields = ({ signal }) => {
        fieldReads += 1;
        signals.push(signal);
        return new Promise((resolve, reject) => {
          pending = resolve;
          signal.addEventListener('abort', () =>
            reject(new IFinderError('aborted', { kind: 'aborted' }))
          );
        });
      };
    });

    const CATALOG = { totalFields: 1, aggregatable: ['creators.keyword'], sortable: [] };

    test('Given two concurrent callers, when the catalog is read, then iFinder is asked once and both get the answer', async () => {
      const first = getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' });
      const second = getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' });
      pending(CATALOG);
      const [a, b] = await Promise.all([first, second]);
      expect(fieldReads).toBe(1);
      expect([...a.aggregatable]).toEqual(['creators.keyword']);
      expect(b).toBe(a);
    });

    test('Given two callers waiting, when one goes away, then it stops waiting and the shared read runs on for the other', async () => {
      const leaving = new AbortController();
      const first = getFieldCatalog({
        user: USER,
        baseUrl: 'http://ifinder.test',
        signal: leaving.signal
      });
      const second = getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' });
      leaving.abort();
      await expect(first).rejects.toMatchObject({ kind: 'aborted' });
      expect(signals[0].aborted).toBe(false);
      pending(CATALOG);
      expect([...(await second).aggregatable]).toEqual(['creators.keyword']);
      expect(fieldReads).toBe(1);
    });

    test('Given one caller waiting, when it goes away, then the shared read is hung up and the next caller asks again', async () => {
      const leaving = new AbortController();
      const first = getFieldCatalog({
        user: USER,
        baseUrl: 'http://ifinder.test',
        signal: leaving.signal
      });
      leaving.abort();
      await expect(first).rejects.toMatchObject({ kind: 'aborted' });
      expect(signals[0].aborted).toBe(true);

      const next = getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' });
      pending(CATALOG);
      expect(await next).not.toBeNull();
      expect(fieldReads).toBe(2);
    });

    test('Given a cached catalog, when the profile lists are reset (config reload), then the catalog is dropped too and read again', async () => {
      const first = getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' });
      pending(CATALOG);
      await first;
      iFinderSearchProfiles.reset();
      const again = getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' });
      pending(CATALOG);
      await again;
      expect(fieldReads).toBe(2);
    });
  });

  test('Given iFinder answers the field catalog with 500, when it is read, then the failure is logged once, at warn, by its facts, and never at error', async () => {
    const records = [];
    const original = { warn: logger.warn, error: logger.error };
    logger.warn = (...args) => records.push(['warn', ...args]);
    logger.error = (...args) => records.push(['error', ...args]);
    const mocked = {
      _apiRequest: iFinderService._apiRequest,
      getFields: iFinderService.getFields,
      getConfig: iFinderService.getConfig
    };
    // The real getFields, over an _apiRequest that fails as a refused request does.
    iFinderService.getFields = saved.getFields;
    iFinderService.getConfig = () => ({
      baseUrl: 'http://ifinder.test',
      endpoints: { fields: '/fields/{schemaType}' }
    });
    iFinderService._apiRequest = async ({ logFailures = true }) => {
      if (logFailures) logger.error('iFinder API request failed', { status: 500 });
      throw new IFinderError('iFinder answered 500', { kind: 'http', status: 500 });
    };
    try {
      expect(await getFieldCatalog({ user: USER, baseUrl: 'http://ifinder.test' })).toBeNull();
    } finally {
      Object.assign(iFinderService, mocked);
      Object.assign(logger, original);
    }
    expect(records.map(([level]) => level)).toEqual(['warn']);
    expect(records[0][2]).toMatchObject({ component: 'IFinderBrowser', status: 500, kind: 'http' });
  });
});

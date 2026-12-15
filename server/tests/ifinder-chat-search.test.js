// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A search attached to a chat (`integrations/ifinder/chatSearch.js`): the
 * chat's iFinder tools search only inside its query, filters and profile, and
 * the model's own query and filters only rank and narrow inside that set.
 *
 * The tool calls run against the golden iFinder stand-in
 * (`golden/surfaces/ifinderStandIn.js`), which records what iHub sends it: the
 * attached search's filters are the ones the browser's search (E3) and a
 * project's saved search send for the same state.
 */
import crypto from 'node:crypto';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus } = await import('./helpers/ifinderSearchCorpus.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { default: iFinderTool, zeroHitHint } = await import('../tools/iFinder.js');
const {
  queryAsFilter,
  describeChatSearchForModel,
  chatSearchOf,
  withSearchFilters,
  MAX_CHAT_SEARCH_NAME_LENGTH
} = await import('../services/integrations/ifinder/chatSearch.js');
const { default: iFinderScopes } = await import('../services/integrations/scopes/iFinderScopes.js');
const { registerScopeProvider, unregisterScopeProvider, resolveChatSearches } =
  await import('../services/integrations/scopes/index.js');
const { applyIntegrationScopes } = await import('../services/chat/RequestBuilder.js');
const { normalizeChatSettings, chatTurnSettings } =
  await import('../services/chat/ChatRepository.js');
const { stripReservedToolContext } = await import('../utils/toolCallContext.js');
const { chatPostSchema } = await import('../validators/index.js');

const corpus = contractCorpus();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});

/** Two filters the browser offers for `contracts` (E2 of the contract fixtures). */
const TWO_FILTERS = Object.freeze([
  { facet: 'application.keyword', values: ['PDF', 'Word'] },
  { facet: 'modificationDate', range: { from: '2025-01-01' } }
]);
const COMPILED_TWO_FILTERS = [
  '(application.keyword:"PDF" OR application.keyword:"Word")',
  '(modificationDate:[2025-01-01 TO *])'
];
const SEARCH = Object.freeze({
  name: 'iFinder search, 2 filters',
  query: 'rahmenvertrag lieferant',
  searchProfile: 'contracts',
  filters: TWO_FILTERS
});
const APP = Object.freeze({ id: 'chat-app', integrations: { ifinder: {} } });

/** The searches the stand-in answered (configuration reads and document reads left out). */
const searches = () => standIn.requests.filter(request => request.path.endsWith('/_search'));

/** What a search sent that decides its hits: the profile in the path and the filters. */
function searchShape(request) {
  return {
    profile: request.path.match(/search-profiles\/([^/]+)\/_search/)?.[1],
    query: request.body?.query?.query,
    filters: (request.body?.filters ?? []).map(filter => filter.query)
  };
}

/** A tool call of a chat with `SEARCH` attached, as the tool runner makes it. */
function callOf(args, search = SEARCH) {
  return {
    ...args,
    user: ADA,
    chatId: 'chat-search',
    appConfig: APP,
    integrationScopes: { ifinder: search.searchProfile },
    integrationSearches: { ifinder: search }
  };
}

afterAll(async () => {
  await standIn.close();
  await h.close();
});

beforeEach(() => {
  h.reset();
  standIn.reset();
  standIn.useResultSet(corpus);
  h.setPlatform({
    iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
});

describe('The query of an attached search as a filter', () => {
  test('Given one to three plain words, then each must match, as the default profile asks', () => {
    expect(queryAsFilter('rahmenvertrag')).toBe('(rahmenvertrag)');
    expect(queryAsFilter('rahmenvertrag lieferant')).toBe('(rahmenvertrag AND lieferant)');
    expect(queryAsFilter('  a  b c ')).toBe('(a AND b AND c)');
  });

  test('Given four words, syntax or an operator word, then the query goes in as the user wrote it', () => {
    expect(queryAsFilter('a b c d')).toBe('(a b c d)');
    expect(queryAsFilter('title:"Rahmenvertrag"')).toBe('(title:"Rahmenvertrag")');
    expect(queryAsFilter('urlaub OR ferien')).toBe('(urlaub OR ferien)');
    expect(queryAsFilter('miete und pacht')).toBe('(miete und pacht)');
  });

  test('Given a query that matches everything, then there is no query filter', () => {
    expect(queryAsFilter('')).toBeNull();
    expect(queryAsFilter('*')).toBeNull();
    expect(queryAsFilter('*:*')).toBeNull();
    expect(queryAsFilter(undefined)).toBeNull();
  });

  test('Given the model’s own filters, then the search’s come first and none is dropped', () => {
    expect(withSearchFilters(['lang:de', '', 7], ['(a)'])).toEqual(['(a)', 'lang:de']);
    expect(withSearchFilters(undefined, ['(a)'])).toEqual(['(a)']);
    expect(chatSearchOf({ ifinder: { query: 'x' } })).toBeNull();
    expect(chatSearchOf(undefined)).toBeNull();
  });
});

describe('iFinder tools of a chat with an attached search', () => {
  test('Given a search with a query and two filters, when the model searches, then iFinder gets the search’s profile, query filter and compiled filters before the model’s own', async () => {
    await iFinderTool.search(
      callOf({ query: 'kündigungsfrist', searchProfile: 'intranet', filter: ['(language:"de")'] })
    );
    const [asked] = searches();
    expect(searchShape(asked)).toEqual({
      profile: 'contracts',
      query: 'kündigungsfrist',
      filters: ['(rahmenvertrag AND lieferant)', ...COMPILED_TWO_FILTERS, '(language:"de")']
    });
  });

  test('Given a search without a query, then only its filters narrow', async () => {
    await iFinderTool.search(callOf({ query: '*' }, { ...SEARCH, query: '' }));
    expect(searchShape(searches()[0]).filters).toEqual(COMPILED_TWO_FILTERS);
  });

  test('Given a search filter the profile no longer offers, then the call fails as INVALID_REF and nothing is searched', async () => {
    const tampered = { ...SEARCH, filters: [{ facet: 'secret.keyword', values: ['x'] }] };
    await expect(iFinderTool.search(callOf({ query: 'x' }, tampered))).rejects.toMatchObject({
      code: 'INVALID_REF'
    });
    expect(searches()).toEqual([]);
  });

  test('Given facet values and a corpus probe, then both run inside the search too', async () => {
    await iFinderTool.getFacetValues(callOf({ facet: 'application.keyword' }));
    await iFinderTool.discover(callOf({ includeFields: false, sampleSize: 1 }));
    const facetCall = standIn.requests.find(request => /facet/i.test(request.path));
    expect(facetCall).toBeDefined();
    expect((facetCall.body?.filters ?? []).map(filter => filter.query)).toEqual([
      '(rahmenvertrag AND lieferant)',
      ...COMPILED_TWO_FILTERS
    ]);
    const probe = searches().at(-1);
    expect(searchShape(probe).filters).toEqual([
      '(rahmenvertrag AND lieferant)',
      ...COMPILED_TWO_FILTERS
    ]);
  });

  test('Given a search that finds nothing, then the hint says the attached search holds no such document', () => {
    const hint = zeroHitHint({ query: 'x' }, { fixed: true, searched: true });
    expect(hint).toMatch(/attached search holds no such document/);
    expect(hint).not.toMatch(/iFinder_listProfiles/);
  });

  test('Given a model that passes integrationSearches as an argument, then the runner drops it', () => {
    expect(stripReservedToolContext({ query: 'x', integrationSearches: {} })).toEqual({
      query: 'x'
    });
  });
});

describe('Checking an attached search', () => {
  beforeEach(() => registerScopeProvider(iFinderScopes));
  afterEach(() => unregisterScopeProvider(iFinderScopes.id));

  const user = { ...ADA, permissions: { integrations: new Set(['ifinder']) } };

  test('Given a search in one of the user’s profiles, then it is kept and fixes the chat’s profile', async () => {
    const result = await resolveChatSearches({
      requested: { ifinder: SEARCH, other: { query: 'x' } },
      user,
      app: APP
    });
    expect(result).toEqual({
      ok: true,
      searches: { ifinder: { ...SEARCH, filters: [...TWO_FILTERS] } },
      scopes: { ifinder: 'contracts' }
    });
  });

  test('Given an empty entry or none, then there is no search', async () => {
    for (const requested of [undefined, {}, { ifinder: {} }, { ifinder: null }]) {
      expect(await resolveChatSearches({ requested, user, app: APP })).toEqual({
        ok: true,
        searches: {},
        scopes: {}
      });
    }
  });

  test('Given a search of the wrong shape, then the turn is refused as invalid', async () => {
    const result = await resolveChatSearches({
      requested: { ifinder: { query: 'x', searchProfile: 'contracts', extra: 1 } },
      user,
      app: APP
    });
    expect(result).toMatchObject({
      ok: false,
      integrationId: 'ifinder',
      code: 'INVALID_INTEGRATION_SCOPE'
    });
  });

  test('Given a name as long as the browser allows, then it is kept; a longer one is refused', async () => {
    const named = name =>
      resolveChatSearches({
        requested: { ifinder: { ...SEARCH, name } },
        user,
        app: APP
      });
    const longest = 'a'.repeat(MAX_CHAT_SEARCH_NAME_LENGTH);
    expect(await named(longest)).toMatchObject({
      ok: true,
      searches: { ifinder: { name: longest } }
    });
    expect(await named(`${longest}a`)).toMatchObject({
      ok: false,
      code: 'INVALID_INTEGRATION_SCOPE'
    });
  });

  test('Given a profile the app pins to another one, then the search is refused', async () => {
    const pinned = { ...APP, integrations: { ifinder: { pinnedScope: 'offers' } } };
    const result = await resolveChatSearches({
      requested: { ifinder: SEARCH },
      user,
      app: pinned
    });
    expect(result).toMatchObject({ ok: false, code: 'INTEGRATION_SCOPE_NOT_ALLOWED' });
  });
});

describe('What the model is told, and what the chat stores', () => {
  beforeEach(() => registerScopeProvider(iFinderScopes));
  afterEach(() => unregisterScopeProvider(iFinderScopes.id));

  test('Given an attached search, then the model hears its query, filters and profile instead of the bare profile note', () => {
    const messages = [{ role: 'system', content: 'Prompt' }];
    const tools = applyIntegrationScopes(
      messages,
      [{ id: 'iFinder_search' }, { id: 'iFinder_listProfiles' }],
      { ifinder: 'contracts' },
      { ifinder: SEARCH }
    );
    expect(tools.map(tool => tool.id)).toEqual(['iFinder_search']);
    expect(messages[0].content).toContain(describeChatSearchForModel(SEARCH));
    expect(messages[0].content).toMatch(/`rahmenvertrag lieferant`/);
    expect(messages[0].content).toMatch(/application\.keyword in PDF, Word/);
    expect(messages[0].content).not.toMatch(/which is fixed for this chat/);
  });

  test('Given a search map, then it is stored; an empty map is stored too, as the removal', () => {
    expect(normalizeChatSettings({ integrationSearches: { ifinder: SEARCH } })).toEqual({
      integrationSearches: { ifinder: { ...SEARCH, filters: [...TWO_FILTERS] } }
    });
    expect(normalizeChatSettings({ integrationSearches: {} })).toEqual({
      integrationSearches: {}
    });
    expect(
      normalizeChatSettings({
        integrationSearches: { 'bad key!': SEARCH, ifinder: ['x'], other: 'x' }
      })
    ).toEqual({ integrationSearches: {} });
    const huge = { ...SEARCH, name: 'x'.repeat(20_000) };
    expect(normalizeChatSettings({ integrationSearches: { ifinder: huge } })).toEqual({
      integrationSearches: {}
    });
    expect(normalizeChatSettings({ integrationSearches: [SEARCH] })).toBeNull();
  });

  test('Given a turn that names no search, then the chat’s stored one applies', () => {
    const chat = { settings: { integrationSearches: { ifinder: SEARCH } } };
    expect(chatTurnSettings({}, chat).integrationSearches).toEqual({ ifinder: SEARCH });
    expect(chatTurnSettings({ integrationSearches: {} }, chat).integrationSearches).toEqual({});
  });

  test('Given a chat request, then the body keeps integrationSearches', () => {
    const body = chatPostSchema.body.parse({
      messages: [],
      integrationSearches: { ifinder: SEARCH }
    });
    expect(body.integrationSearches).toEqual({ ifinder: SEARCH });
    expect(() =>
      chatPostSchema.body.parse({ messages: [], integrationSearches: { ifinder: 'x' } })
    ).toThrow();
  });
});

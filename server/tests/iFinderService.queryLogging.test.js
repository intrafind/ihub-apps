// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether iFinder writes a search to its query log. The log is there to show
 * what people and the AI search for, so a call that only loads documents by
 * their id (titles, existence and access checks, reading a document's
 * metadata) or probes the connection stays out of it, and a real search stays
 * in it, whatever arguments the AI passes.
 *
 * iFinder's public search API logs a search whose request leaves
 * `query_logging` out, so a call that must stay out of the log sends
 * `query_logging=disable` explicitly.
 */
import { jest } from '@jest/globals';

const throttledFetchMock = jest.fn();

jest.unstable_mockModule('../requestThrottler.js', () => ({
  throttledFetch: throttledFetchMock
}));

// The tool wrapper's search profile lookups are not under test: the call
// keeps the profile it was given and no profile has a display name.
jest.unstable_mockModule('../services/integrations/scopes/iFinderScopes.js', () => ({
  default: { listScopes: async () => ({ scopes: [] }) },
  resolveToolSearchProfile: async ({ searchProfile }) => ({ searchProfile, fixed: false }),
  searchProfileNames: async () => new Map()
}));

const USER = { id: 'u1', name: 'Tester', email: 'tester@example.com' };
const SEARCH_PATH = '/profiles/p1/_search';
const DOCUMENT_PATH = '/profiles/p1/docs/doc-1';

/** A search response with one hit, the document `doc-1`. */
function searchResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      results: [{ document: { id: ['doc-1'], title: ['Quarterly report'] }, metadata: {} }],
      metadata: { total_hits: 1 }
    })
  };
}

/** A document endpoint response with the content of `doc-1`. */
function documentResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ document: { id: ['doc-1'], content: ['The report.'] } })
  };
}

/** The URLs of every request sent to iFinder, in order. */
function requestedUrls() {
  return throttledFetchMock.mock.calls.map(([, url]) => new URL(url));
}

/** The `query_logging` values of the one search request that was sent. */
function queryLoggingOfTheSearch() {
  const searches = requestedUrls().filter(url => url.pathname === SEARCH_PATH);
  expect(searches).toHaveLength(1);
  return searches[0].searchParams.getAll('query_logging');
}

describe('iFinder query logging', () => {
  let iFinderService;
  let iFinderTokenProvider;
  let iFinderTool;
  let IFinderHandler;

  beforeEach(async () => {
    jest.resetAllMocks();
    ({ default: iFinderService } = await import('../services/integrations/iFinderService.js'));
    ({ default: iFinderTokenProvider } =
      await import('../services/integrations/iFinderTokenProvider.js'));
    iFinderTool = await import('../tools/iFinder.js');
    ({ default: IFinderHandler } = await import('../sources/IFinderHandler.js'));
    iFinderService.getConfig = () => ({
      enabled: true,
      baseUrl: 'https://ifinder.example',
      defaultSearchProfile: 'p1',
      timeout: 1000,
      endpoints: {
        search: '/profiles/{profileId}/_search',
        document: '/profiles/{profileId}/docs/{docId}'
      }
    });
    iFinderTokenProvider.getAuthorizationHeader = async () => 'Bearer test';
    throttledFetchMock.mockImplementation(async (_label, url) =>
      new URL(url).pathname === DOCUMENT_PATH ? documentResponse() : searchResponse()
    );
  });

  describe('a call that loads documents by id stays out of the log', () => {
    test('a search with query logging off asks iFinder to disable it', async () => {
      // Given a search with query logging turned off
      // When it is sent to iFinder
      await iFinderService.search({
        query: '_id:"doc-1"',
        chatId: 'c1',
        user: USER,
        queryLogging: false
      });
      // Then the request says disable, since a missing parameter means enable to iFinder
      expect(queryLoggingOfTheSearch()).toEqual(['disable']);
    });

    test('reading the metadata of a document by its id', async () => {
      // Given a document id
      // When iHub reads the document's metadata
      const metadata = await iFinderService.getMetadata({
        documentId: 'doc-1',
        chatId: 'c1',
        user: USER
      });
      // Then the id lookup asks iFinder not to log it
      expect(metadata.title).toBe('Quarterly report');
      expect(queryLoggingOfTheSearch()).toEqual(['disable']);
    });

    test('the AI reading the metadata of a document by its id', async () => {
      // Given the AI asks for a document's metadata by its id
      // When the tool runs
      await iFinderTool.getMetadata({ documentId: 'doc-1', chatId: 'c1', user: USER });
      // Then the id lookup asks iFinder not to log it
      expect(queryLoggingOfTheSearch()).toEqual(['disable']);
    });

    test('resolving the download link of a document by its id', async () => {
      // Given a document whose download link iHub resolves through iFinder's internal API
      // When the lookup is sent (its answer does not matter here)
      await iFinderService
        .resolveDocumentLink({ documentId: 'doc-1', user: USER })
        .catch(() => undefined);
      // Then it asks iFinder not to log the lookup
      const lookup = requestedUrls().find(url => url.pathname.endsWith('/internal-api/v2/search'));
      expect(lookup.searchParams.get('disableQueryLog')).toBe('true');
    });

    test('a source that loads one document by its id', async () => {
      // Given a source that names one iFinder document
      // When its content is loaded
      await new IFinderHandler().loadContent({ documentId: 'doc-1', user: USER, chatId: 'c1' });
      // Then the metadata lookup asks iFinder not to log it, and the content
      // comes from the document endpoint, which has no query log
      expect(queryLoggingOfTheSearch()).toEqual(['disable']);
      const documentRequest = requestedUrls().find(url => url.pathname === DOCUMENT_PATH);
      expect(documentRequest.searchParams.has('query_logging')).toBe(false);
    });
  });

  describe('a real search stays in the log', () => {
    test('a search with the default asks iFinder to log it', async () => {
      // Given a search that does not set query logging
      // When it is sent to iFinder
      await iFinderService.search({ query: 'report', chatId: 'c1', user: USER });
      // Then the request says enable
      expect(queryLoggingOfTheSearch()).toEqual(['enable']);
    });

    test('a person searching for documents to add to a project', async () => {
      // Given a person types a query into the project document picker
      // When the picker searches iFinder
      await new IFinderHandler().searchDocuments({ query: 'report', user: USER, chatId: 'c1' });
      // Then the search is logged
      expect(queryLoggingOfTheSearch()).toEqual(['enable']);
    });

    test('the AI searching iFinder', async () => {
      // Given the AI searches iFinder with its own query
      // When the search tool runs
      await iFinderTool.search({ query: 'report', chatId: 'c1', user: USER });
      // Then the search is logged
      expect(queryLoggingOfTheSearch()).toEqual(['enable']);
    });

    test('the AI cannot switch the log off for its search', async () => {
      // Given the model passes queryLogging: false among its search arguments
      // When the search tool runs
      await iFinderTool.search({
        query: 'report',
        chatId: 'c1',
        user: USER,
        queryLogging: false
      });
      // Then the argument is ignored and the search is logged
      expect(queryLoggingOfTheSearch()).toEqual(['enable']);
    });

    test('the AI cannot switch the log off through the iFinder integration', async () => {
      // Given the model calls the integration's search action with queryLogging: false
      const { default: connector } =
        await import('../services/integrations/protocols/native/connectors/ifinder/index.js');
      // When the action runs
      await connector.actions.search.run(
        { query: 'report', queryLogging: false },
        { user: USER, chatId: 'c1', params: {} }
      );
      // Then the argument is ignored and the search is logged
      expect(queryLoggingOfTheSearch()).toEqual(['enable']);
    });
  });

  describe('the corpus probe stays out of the log', () => {
    test('the discovery probe of a search profile', async () => {
      // Given a probe of what a search profile holds, with its default query *:*
      // When it runs
      await iFinderService.discover({
        searchProfile: 'p1',
        chatId: 'c1',
        user: USER,
        includeFields: false
      });
      // Then its search asks iFinder not to log it: nobody searched for anything
      expect(queryLoggingOfTheSearch()).toEqual(['disable']);
    });

    test('the AI probing a search profile with a scope query', async () => {
      // Given the AI probes a profile, narrowed by a scope query
      // When the discovery tool runs
      await iFinderTool.discover({
        searchProfile: 'p1',
        query: 'sourceName:wiki',
        chatId: 'c1',
        user: USER,
        includeFields: false
      });
      // Then the probe is still not logged: it maps the corpus, it answers no question
      expect(queryLoggingOfTheSearch()).toEqual(['disable']);
    });
  });

  describe('the connection test stays out of the log', () => {
    test('the probe search of the connection test', async () => {
      // Given the iFinder configuration an admin tests
      const { connectionTestSearchUrl, TEST_SEARCH_QUERY } =
        await import('../services/integrations/builtins/iFinderDiagnostics.js');
      // When the connection test builds its search request
      const url = new URL(connectionTestSearchUrl(iFinderService.getConfig()));
      // Then it searches the default profile for the test query and asks iFinder not to log it
      expect(url.pathname).toBe(SEARCH_PATH);
      expect(url.searchParams.get('query')).toBe(TEST_SEARCH_QUERY);
      expect(url.searchParams.getAll('query_logging')).toEqual(['disable']);
    });
  });
});

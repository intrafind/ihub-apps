// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One rule for an iFinder document id (server/utils/ifinderDocumentId.js):
 * 1 to 1024 characters, no control characters or lone surrogates, not `.` or
 * `..`. The same rule holds for the reference of an `ifinder-document` project
 * item, for `getMetadata` / `getContent` / the download link lookup, and for
 * the iFinder `files` connector, and it refuses an id **before any iFinder
 * call**: every outgoing request is recorded here, and a refused id leaves the
 * record empty.
 *
 * Slice S1a of the iFinder project browser (control C10, finding K10) refused
 * whitespace, `"`, `\`, `(`, `)` and `|` as well. The product owner widened the
 * rule so that documents with such ids (custom ids of iFinder's Indexing API,
 * Confluence Data Center) can be added; they are now quoted and escaped where
 * they go into a query. `ifinder-document-id-query.test.js` holds the
 * injection tests for them.
 */
import { jest } from '@jest/globals';

const requests = [];
let answer = () => ({ status: 200, body: { results: [], metadata: { total_hits: 0 } } });

function response({ status, body }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

jest.unstable_mockModule('../requestThrottler.js', () => ({
  throttledFetch: async (id, url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ id, url, body });
    return response(answer({ id, url, body }));
  }
}));

jest.unstable_mockModule('../services/integrations/iFinderTokenProvider.js', () => ({
  default: { getAuthorizationHeader: async () => 'Bearer test' }
}));

const { default: configCache } = await import('../configCache.js');
const { resolveGroupInheritance } = await import('../utils/authorization.js');
const { installationsFor } = await import('./helpers/installedIFinder.js');
const { isIFinderDocumentId, IFINDER_DOCUMENT_ID_MAX_LENGTH } =
  await import('../utils/ifinderDocumentId.js');
const { default: iFinderService, looksLikeDocumentId } =
  await import('../services/integrations/iFinderService.js');
const { ifinderDocumentKind } = await import('../services/projects/kinds/linkKinds.js');
const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');

/**
 * The group that grants iFinder. The files connector checks the grant before
 * the id, so the test sets it up itself instead of relying on whatever
 * `groups.json` the local `contents/` folder holds (CI starts with none).
 */
const IFINDER_GROUP = 'ifinder-readers';
const USER = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: [IFINDER_GROUP] };
const CHAT = 'chat-1';

/** Ids that must never reach iFinder. */
const HOSTILE = [
  ['a tab', 'doc\tid'],
  ['a newline', 'doc\nid'],
  ['a carriage return', 'doc\rid'],
  ['a lone surrogate', 'doc\ud800x'],
  ['a NUL', 'doc\u0000x'],
  ['a unit separator', 'doc\u001fx'],
  ['DEL', 'doc\u007fx'],
  ['a C1 control', 'doc\u0085x'],
  ['a dot segment', '..'],
  ['the empty string', ''],
  ['1025 characters', 'x'.repeat(1025)]
];

/**
 * Ids as iFinder hands them out (fixtures, the stand-in, real sources). S1a
 * refused the last four; the widened rule takes them, quoted and escaped where
 * they go into a query (`ifinder-document-id-query.test.js`).
 */
const REAL = [
  ['a OneDrive id', 'onedrive-d4HF8X5AZOWTbeGW'],
  ['a file share id', 'fileshare_ab12.cd34'],
  ['a stand-in id', 'bmg-st-0003'],
  ['a base64 hash', 'aGVsbG8vd29ybGQ+Zm9vPQ=='],
  ['a prefixed id with a colon and slash', 'sharepoint:sites/legal/doc-42'],
  ['letters outside ASCII', 'dokument-ü-straße-7'],
  ['1000 characters', 'd'.repeat(1000)],
  ['1024 characters', 'e'.repeat(IFINDER_DOCUMENT_ID_MAX_LENGTH)],
  ['a Confluence title with spaces and parentheses', 'Release notes (draft) 6.9'],
  ['a custom id with a quote, a backslash and a pipe', 'legacy"id\\2024|a'],
  ['a non-breaking space', 'doc id'],
  ['the quote-breaking injection, which stays one phrase', 'a"||*:*||"b']
];

beforeAll(() => {
  const groups = configCache.getGroups();
  const current = groups?.data?.groups || groups?.groups || {};
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        ...current,
        [IFINDER_GROUP]: {
          id: IFINDER_GROUP,
          name: 'iFinder readers',
          permissions: { integrations: ['ifinder'] }
        }
      }
    })
  );
  configCache.setCacheEntry(
    'config/integrations.json',
    installationsFor({
      iFinder: { baseUrl: 'https://ifinder.test', defaultSearchProfile: 'standard' }
    })
  );
  iFinderService.resetConfig();
});

beforeEach(() => {
  requests.length = 0;
  answer = () => ({ status: 200, body: { results: [], metadata: { total_hits: 0 } } });
});

describe('Given a 1000-character id or one with query syntax, then it is accepted; given a newline, then it is refused before any iFinder call', () => {
  test.each(HOSTILE)('refuses %s', (_label, id) => {
    expect(isIFinderDocumentId(id)).toBe(false);
    expect(looksLikeDocumentId(id)).toBe(false);
    expect(ifinderDocumentKind.refSchema.safeParse({ documentId: id }).success).toBe(false);
  });

  test.each(REAL)('accepts %s', (_label, id) => {
    expect(isIFinderDocumentId(id)).toBe(true);
    expect(ifinderDocumentKind.refSchema.safeParse({ documentId: id }).success).toBe(true);
  });

  test('refuses non-strings', () => {
    for (const value of [undefined, null, 42, {}, ['a']]) {
      expect(isIFinderDocumentId(value)).toBe(false);
    }
  });

  test.each(HOSTILE.filter(([, id]) => id !== ''))(
    'getMetadata, getContent and the download link refuse %s without calling iFinder',
    async (_label, id) => {
      await expect(
        iFinderService.getMetadata({ documentId: id, user: USER, chatId: CHAT })
      ).rejects.toThrow(/Invalid document ID/);
      await expect(
        iFinderService.getContent({ documentId: id, user: USER, chatId: CHAT })
      ).rejects.toThrow(/Invalid document ID/);
      await expect(
        iFinderService.resolveDocumentLink({ documentId: id, user: USER })
      ).rejects.toThrow(/Invalid document ID/);
      expect(requests).toEqual([]);
    }
  );

  test.each(HOSTILE.filter(([, id]) => id !== ''))(
    'the files connector answers 400 for %s without calling iFinder',
    async (_label, id) => {
      await expect(ifinderFiles.metadata({ ref: { id }, user: USER })).rejects.toMatchObject({
        status: 400
      });
      await expect(ifinderFiles.content({ ref: { id }, user: USER })).rejects.toMatchObject({
        status: 400
      });
      expect(requests).toEqual([]);
    }
  );

  test('a 1000-character id is looked up as one quoted `_id` term', async () => {
    const id = 'd'.repeat(1000);
    answer = () => ({
      status: 200,
      body: {
        results: [{ document: { id: [id], title: ['Long id'] }, metadata: { score: 1 } }],
        metadata: { total_hits: 1, took: 1 }
      }
    });
    const metadata = await iFinderService.getMetadata({
      documentId: id,
      user: USER,
      chatId: CHAT
    });
    expect(metadata.documentId).toBe(id);
    // No profile is named, so the user's profile list is read once for the
    // default (2026-12-05 order), then exactly one search runs.
    expect(requests.map(request => request.id)).toEqual(['iFinderSearchProfiles', 'iFinderSearch']);
    const searches = requests.filter(request => request.id === 'iFinderSearch');
    expect(searches).toHaveLength(1);
    expect(searches[0].body.query.query).toBe(`_id:"${id}"`);
  });
});

describe('the forbidden characters of an id', () => {
  /**
   * S1a first wrote the rule with `[\s"\\()|]` plus every control character.
   * The widened rule keeps the control characters, adds the lone surrogates
   * (an id `encodeURIComponent` cannot encode), the line and paragraph
   * separators and the format characters (bidi controls, zero-width
   * characters, the byte order mark), and lets the other whitespace, `"`, `\`,
   * `(`, `)` and `|` through. `ifinder-document-id-query.test.js` checks the
   * set over every code point.
   */
  test('include every control character (C0, DEL, C1) and the lone surrogates', () => {
    for (const char of ['\u0000', '\t', '\u001f', '\u007f', '\u0080', '\u0085', '\u009f']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(false);
    }
    for (const char of ['\ud800', '\udbff', '\udc00', '\udfff']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(false);
    }
  });

  test('include the line and paragraph separators and the format characters', () => {
    for (const char of ['\u2028', '\u2029', '\u202E', '\u200B', '\u2066', '\uFEFF', '\u00AD']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(false);
    }
  });

  test('do not include the other Unicode spaces or the query-syntax characters', () => {
    for (const char of [' ', ' ', ' ', '　', '"', '\\', '(', ')', '|']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(true);
    }
    for (const char of ['¡', '\u{1f600}']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(true);
    }
  });
});

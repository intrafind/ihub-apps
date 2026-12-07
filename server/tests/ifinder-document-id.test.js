// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One rule for an iFinder document id (server/utils/ifinderDocumentId.js):
 * at most 1024 characters, no whitespace, `"`, `\`, `(`, `)`, `|` or control
 * characters. The same rule holds for the reference of an `ifinder-document`
 * project item, for `getMetadata` / `getContent` / the download link lookup,
 * and for the iFinder `files` connector, and it refuses an id **before any
 * iFinder call**: every outgoing request is recorded here, and a refused id
 * leaves the record empty.
 *
 * Slice S1a of the iFinder project browser (control C10, finding K10).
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
  ['the quote-breaking injection', 'a"||*:*||"b'],
  ['a quoted OR', 'doc" OR *:*'],
  ['a space', 'doc id'],
  ['a tab', 'doc\tid'],
  ['a newline', 'doc\nid'],
  ['a non-breaking space', 'doc id'],
  ['a backslash', 'doc\\"x'],
  ['an opening parenthesis', 'doc(x'],
  ['a closing parenthesis', 'doc)x'],
  ['a pipe', 'doc|x'],
  ['a NUL', 'doc\u0000x'],
  ['a unit separator', 'doc\u001fx'],
  ['DEL', 'doc\u007fx'],
  ['a C1 control', 'doc\u0085x'],
  ['a dot segment', '..'],
  ['the empty string', ''],
  ['1025 characters', 'x'.repeat(1025)]
];

/** Ids as iFinder hands them out (fixtures, the stand-in, real sources). */
const REAL = [
  ['a OneDrive id', 'onedrive-d4HF8X5AZOWTbeGW'],
  ['a file share id', 'fileshare_ab12.cd34'],
  ['a stand-in id', 'bmg-st-0003'],
  ['a base64 hash', 'aGVsbG8vd29ybGQ+Zm9vPQ=='],
  ['a prefixed id with a colon and slash', 'sharepoint:sites/legal/doc-42'],
  ['letters outside ASCII', 'dokument-ü-straße-7'],
  ['1000 characters', 'd'.repeat(1000)],
  ['1024 characters', 'e'.repeat(IFINDER_DOCUMENT_ID_MAX_LENGTH)]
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

describe('Given a 1000-character id, then it is accepted; given `a"||*:*||"b`, then it is refused before any iFinder call', () => {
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
   * The set the rule was first written with, `[\s"\\()|\u0000-\u001f\u007f-\u009f]`,
   * spelled out as the reference (a class that lists characters twice is what
   * the rule no longer uses): whitespace, `"`, `\`, `(`, `)`, `|`, C0, DEL and C1.
   */
  const originalForbidden = char => {
    const codePoint = char.codePointAt(0);
    return (
      /\s/u.test(char) ||
      '"\\()|'.includes(char) ||
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f)
    );
  };

  test('are exactly the original set, over every code point', () => {
    const differing = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
      const char = String.fromCodePoint(codePoint);
      const forbidden = originalForbidden(char);
      if (isIFinderDocumentId(`a${char}b`) === forbidden) differing.push(codePoint.toString(16));
    }
    expect(differing).toEqual([]);
  });

  test('include every control character (C0, DEL, C1) and the Unicode spaces', () => {
    for (const char of ['\u0000', '\t', '\u001f', '\u007f', '\u0080', '\u0085', '\u009f']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(false);
    }
    for (const char of ['\u00a0', '\u2028', '\u3000', '\ufeff']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(false);
    }
    for (const char of ['\u00a1', '\u200b', '\u{1f600}']) {
      expect(isIFinderDocumentId(`a${char}b`)).toBe(true);
    }
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The query term of an iFinder document id (`ifinderDocumentIdQuery` in
 * `server/utils/ifinderDocumentId.js`) and the wide id rule it goes with.
 *
 * iFinder's Indexing API takes custom ids, and Confluence Data Center hands out
 * ids, with spaces, quotes, parentheses and other query syntax. iHub accepts
 * them and puts every id into a query the way iFinder's own server does
 * (`ParameterHelper.escapeSpecialChar`,
 * `ifinder/webapp/service/src/main/java/com/intrafind/ifinder/tools/ParameterHelper.java:1109`):
 * every Lucene special character escaped with a backslash, the whole id
 * quoted. This is an injection boundary, so the tests here:
 *
 *  - pin the exact term for the ids iFinder's own test pins
 *    (`ParameterHelperTest.java:144-165`),
 *  - parse every term with the grammar of iFinder's query parser
 *    (`core/nlp/lucene-search/os/src/main/java/com/intrafind/queryparser/IntraFindQueryParser.jj:144-179`:
 *    a quoted phrase ends at the first `"` that no `\` escapes, and `\` escapes
 *    any one character) and assert that an adversarial id stays one phrase whose
 *    text is the id itself, so it cannot add a clause or match another document,
 *  - drive getMetadata, the download link lookup and getContent, and assert the
 *    exact query string and URL sent.
 *
 * The id rule refuses control characters (a newline among them), lone
 * surrogates, `.` and `..` and ids over 1024 characters, before any iFinder call.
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
const { idsOfQuery, parsePhrase } = await import('./helpers/ifinderIdQuery.js');
const { isIFinderDocumentId, ifinderDocumentIdQuery, IFINDER_DOCUMENT_ID_MAX_LENGTH } =
  await import('../utils/ifinderDocumentId.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { ifinderDocumentKind } = await import('../services/projects/kinds/linkKinds.js');
const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');

const IFINDER_GROUP = 'ifinder-readers';
const USER = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: [IFINDER_GROUP] };
const CHAT = 'chat-1';

/**
 * Ids that carry query syntax, and the exact term each must become. `\` before
 * every character of `\ + - ! ( ) : ^ [ ] " { } ~ * ? | & /`, nothing else
 * changed, quoted.
 */
const ADVERSARIAL = [
  ['a quote', 'a"b', '"a\\"b"'],
  ['the quote-breaking injection', 'a"||*:*||"b', '"a\\"\\|\\|\\*\\:\\*\\|\\|\\"b"'],
  ['a quoted OR', 'doc" OR *:*', '"doc\\" OR \\*\\:\\*"'],
  ['a backslash', 'a\\b', '"a\\\\b"'],
  ['an escaped quote', 'a\\"b', '"a\\\\\\"b"'],
  ['a trailing backslash', 'doc\\', '"doc\\\\"'],
  ['two trailing backslashes', 'doc\\\\', '"doc\\\\\\\\"'],
  ['a star', 'doc*', '"doc\\*"'],
  ['a question mark', 'doc?', '"doc\\?"'],
  ['a colon', 'sharepoint:sites', '"sharepoint\\:sites"'],
  ['parentheses', 'doc (1)', '"doc \\(1\\)"'],
  ['a closing parenthesis and an OR', 'doc) OR (*', '"doc\\) OR \\(\\*"'],
  ['a spaced OR', 'a OR b', '"a OR b"'],
  ['a spaced AND', 'a AND b', '"a AND b"'],
  ['a field clause', '_id:x', '"_id\\:x"'],
  ['a second id clause', 'x" OR _id:"y', '"x\\" OR _id\\:\\"y"'],
  ['a match-all', '*:*', '"\\*\\:\\*"'],
  ['brackets and braces', '[a TO z]{b}', '"\\[a TO z\\]\\{b\\}"'],
  ['the other operators', 'a+b-c!d^e~f&g|h/i', '"a\\+b\\-c\\!d\\^e\\~f\\&g\\|h\\/i"'],
  ['a space', 'Confluence page 42', '"Confluence page 42"'],
  ['a non-breaking space', 'doc id', '"doc id"'],
  ['letters outside ASCII', 'dokument-ü-straße', '"dokument\\-ü\\-straße"'],
  ['an emoji', 'doc-\u{1f600}', '"doc\\-\u{1f600}"'],
  ['double double quotes', '""doc""', '"\\"\\"doc\\"\\""']
];

/** Ids the rule refuses before any iFinder call. */
const REFUSED = [
  ['a newline', 'doc\nid'],
  ['a carriage return', 'doc\rid'],
  ['a tab', 'doc\tid'],
  ['a NUL', 'doc\u0000id'],
  ['a unit separator', 'doc\u001fid'],
  ['DEL', 'doc\u007fid'],
  ['a C1 control (next line)', 'doc\u0085id'],
  ['a lone high surrogate', 'doc\ud800id'],
  ['a lone low surrogate', 'doc\udc00id'],
  ['a dot segment', '.'],
  ['a double-dot segment', '..'],
  ['the empty string', ''],
  ['1025 characters', 'x'.repeat(1025)]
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

describe('Given the ids iFinder pins its own escaping with, when iHub builds the query term, then it is the term iFinder builds', () => {
  // ParameterHelperTest.java:144-165 (`testEscapeSpecialChars`,
  // `testEscapeSpecialCharsQuotesValuesStartingOrEndingWithAQuote`). The ids
  // with a line break are left out: iHub refuses them.
  test.each([
    ['MUC otto', '"MUC otto"'],
    ['MUC [otto]', '"MUC \\[otto\\]"'],
    ['"MUC otto"', '"\\"MUC otto\\""'],
    ['MUC\\otto', '"MUC\\\\otto"'],
    ['{MUC} & a/b', '"\\{MUC\\} \\& a\\/b"'],
    ['"MUC OR otto', '"\\"MUC OR otto"'],
    ['MUC OR otto"', '"MUC OR otto\\""'],
    ['"MUC"', '"\\"MUC\\""'],
    [' ', '" "']
  ])('%j becomes _id:%s', (id, term) => {
    expect(ifinderDocumentIdQuery(id)).toBe(`_id:${term}`);
  });

  test('an id in two pairs of quotes keeps them, unlike a facet value in iFinder', () => {
    // iFinder drops the outer pair of `""MUC otto""` (ParameterHelper.java:1113),
    // a convention for facet values typed by a user. For an id that would look
    // up the document `"MUC otto"` instead of `""MUC otto""`, so iHub keeps it.
    expect(ifinderDocumentIdQuery('""MUC otto""')).toBe('_id:"\\"\\"MUC otto\\"\\""');
  });
});

describe('Given an id with query syntax in it, when it becomes a query term, then the term is one phrase that matches that id only', () => {
  test.each(ADVERSARIAL)('%s', (_label, id, term) => {
    expect(isIFinderDocumentId(id)).toBe(true);
    const query = ifinderDocumentIdQuery(id);
    expect(query).toBe(`_id:${term}`);
    // iFinder's parser reads exactly one phrase, to the end of the query, and
    // its text is the id: nothing is left over to become another clause.
    expect(parsePhrase(term)).toEqual({ text: id, rest: '' });
    expect(idsOfQuery(query)).toEqual([id]);
  });

  test.each(ADVERSARIAL)('%s, joined with other ids, keeps every id its own phrase', (_l, id) => {
    const query = ['doc-1', id, 'doc-2'].map(ifinderDocumentIdQuery).join(' OR ');
    expect(idsOfQuery(query)).toEqual(['doc-1', id, 'doc-2']);
  });

  test('a 1024-character id of backslashes and quotes stays one phrase', () => {
    const id = '\\"'.repeat(IFINDER_DOCUMENT_ID_MAX_LENGTH / 2);
    expect(isIFinderDocumentId(id)).toBe(true);
    const query = ifinderDocumentIdQuery(id);
    expect(query).toHaveLength('_id:""'.length + 2 * IFINDER_DOCUMENT_ID_MAX_LENGTH);
    expect(idsOfQuery(query)).toEqual([id]);
  });

  test('every printable ASCII character, alone and around a quote, stays inside the phrase', () => {
    for (let code = 0x20; code < 0x7f; code++) {
      const char = String.fromCharCode(code);
      for (const id of [char, `${char}"`, `"${char}`, `a${char}\\`, `\\${char}`]) {
        // `.` alone is a dot segment, which the rule refuses (it goes into URL paths).
        if (id === '.') continue;
        expect(idsOfQuery(ifinderDocumentIdQuery(id))).toEqual([id]);
      }
    }
  });

  test.each(REFUSED)('refuses to build a term for %s', (_label, id) => {
    expect(() => ifinderDocumentIdQuery(id)).toThrow(TypeError);
  });

  test('refuses to build a term for a value that is not a string', () => {
    for (const value of [undefined, null, 42, {}, ['a']]) {
      expect(() => ifinderDocumentIdQuery(value)).toThrow(TypeError);
    }
  });
});

describe('Given the wide id rule, when an id is checked, then only control characters, lone surrogates, dot segments and over-long ids are refused', () => {
  test.each(ADVERSARIAL)('accepts %s', (_label, id) => {
    expect(isIFinderDocumentId(id)).toBe(true);
    expect(ifinderDocumentKind.refSchema.safeParse({ documentId: id }).success).toBe(true);
  });

  test.each(REFUSED)('refuses %s', (_label, id) => {
    expect(isIFinderDocumentId(id)).toBe(false);
    expect(ifinderDocumentKind.refSchema.safeParse({ documentId: id }).success).toBe(false);
  });

  test('a reference keeps its id as sent: spaces around it are part of the id', () => {
    const parsed = ifinderDocumentKind.refSchema.safeParse({ documentId: ' doc 1 ' });
    expect(parsed.success).toBe(true);
    expect(parsed.data.documentId).toBe(' doc 1 ');
  });

  test('a surrogate pair (an emoji) is accepted, a lone surrogate is not', () => {
    expect(isIFinderDocumentId('a\u{1f600}b')).toBe(true);
    expect(isIFinderDocumentId('a\ud83db')).toBe(false);
    expect(isIFinderDocumentId('a\ude00b')).toBe(false);
  });

  test('the forbidden characters are exactly C0, DEL, C1 and the surrogates, over every code point', () => {
    const differing = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
      const forbidden =
        codePoint <= 0x1f ||
        (codePoint >= 0x7f && codePoint <= 0x9f) ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff);
      const id = `a${String.fromCodePoint(codePoint)}b`;
      if (isIFinderDocumentId(id) === forbidden) differing.push(codePoint.toString(16));
    }
    expect(differing).toEqual([]);
  });
});

describe('Given an adversarial id, when getMetadata looks it up, then iFinder is sent the escaped phrase and a hit for another document is refused', () => {
  test.each(ADVERSARIAL)('%s', async (_label, id, term) => {
    answer = () => ({
      status: 200,
      body: {
        results: [{ document: { id: [id], title: ['Found'] }, metadata: { score: 1 } }],
        metadata: { total_hits: 1, took: 1 }
      }
    });
    const metadata = await iFinderService.getMetadata({ documentId: id, user: USER, chatId: CHAT });
    expect(metadata.documentId).toBe(id);
    expect(requests).toHaveLength(1);
    expect(requests[0].body.query).toEqual({
      query: `_id:${term}`,
      query_type: 'QueryStringQuery'
    });
    expect(requests[0].body.filters).toBeUndefined();
  });

  test('a hit naming another document (a widened match) is reported as not found', async () => {
    answer = () => ({
      status: 200,
      body: {
        results: [{ document: { id: ['someone-elses-doc'], title: ['Other'] } }],
        metadata: { total_hits: 1, took: 1 }
      }
    });
    await expect(
      iFinderService.getMetadata({ documentId: 'a"||*:*||"b', user: USER, chatId: CHAT })
    ).rejects.toThrow(/^Document not found/);
  });
});

describe('Given an adversarial id, when the download link is looked up, then sSearchTerm is the escaped phrase', () => {
  test.each(ADVERSARIAL)('%s', async (_label, id, term) => {
    answer = () => ({
      status: 200,
      body: { documents: [{ id, links: [{ type: 'ACCESS', url: 'internal-api/v2/docs?id=t' }] }] }
    });
    const link = await iFinderService.resolveDocumentLink({ documentId: id, user: USER });
    expect(link).toBe('internal-api/v2/docs?id=t');
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0].url);
    expect(url.pathname).toBe('/internal-api/v2/search');
    expect(url.searchParams.get('sSearchTerm')).toBe(`_id:${term}`);
    expect(url.searchParams.get('action')).toBe('search');
    expect(url.searchParams.get('limit')).toBe('1');
  });

  test('a hit naming another document is not followed', async () => {
    answer = () => ({
      status: 200,
      body: {
        documents: [{ id: 'other', links: [{ type: 'ACCESS', url: 'internal-api/v2/docs?id=o' }] }]
      }
    });
    await expect(
      iFinderService.resolveDocumentLink({ documentId: 'doc" OR *:*', user: USER })
    ).rejects.toThrow(/^Document not found/);
  });
});

describe('Given an adversarial id, when its content is read, then the id is one encoded path segment', () => {
  test.each(ADVERSARIAL)('%s', async (_label, id) => {
    answer = () => ({ status: 200, body: { document: { id, content: 'text' }, metadata: {} } });
    const result = await iFinderService.getContent({ documentId: id, user: USER, chatId: CHAT });
    expect(result.content).toBe('text');
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0].url);
    const segments = url.pathname.split('/');
    expect(segments.at(-1)).toBe(encodeURIComponent(id));
    expect(decodeURIComponent(segments.at(-1))).toBe(id);
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
  });
});

describe('Given an iFinder whose document API splices the id raw (6.7 to 6.9), when it answers with another document, then getContent reports not found', () => {
  // iFinder's DocumentController builds `_id:<docId>` without escaping up to
  // release-6.9 (`DocumentController.java:56`/`:57` there); only main escapes it
  // (`:58-59`). `Confluence page 42` then reads as `_id:Confluence page 42` and can
  // return any document the user may read. The text of another document must
  // never be served as the one asked for.
  test.each([
    ['another id', 'other-document'],
    ['another id in a list', ['other-document']]
  ])('the answer names %s', async (_label, answeredId) => {
    answer = () => ({
      status: 200,
      body: { document: { id: answeredId, content: 'someone else' }, metadata: {} }
    });
    await expect(
      iFinderService.getContent({ documentId: 'Confluence page 42', user: USER, chatId: CHAT })
    ).rejects.toThrow(/Document not found: Confluence page 42\./);
  });

  test('an answer that names the id asked for, or no id at all, is served', async () => {
    for (const answeredId of ['Confluence page 42', ['Confluence page 42'], undefined]) {
      answer = () => ({
        status: 200,
        body: {
          document: { ...(answeredId === undefined ? {} : { id: answeredId }), content: 'mine' },
          metadata: {}
        }
      });
      const result = await iFinderService.getContent({
        documentId: 'Confluence page 42',
        user: USER,
        chatId: CHAT
      });
      expect(result.content).toBe('mine');
      expect(result.documentId).toBe('Confluence page 42');
    }
  });
});

describe('Given an id the rule refuses, when any iFinder operation is asked for it, then nothing is sent', () => {
  test.each(REFUSED.filter(([, id]) => id !== ''))('%s', async (_label, id) => {
    await expect(
      iFinderService.getMetadata({ documentId: id, user: USER, chatId: CHAT })
    ).rejects.toThrow(/Invalid document ID/);
    await expect(
      iFinderService.getContent({ documentId: id, user: USER, chatId: CHAT })
    ).rejects.toThrow(/Invalid document ID/);
    await expect(
      iFinderService.resolveDocumentLink({ documentId: id, user: USER })
    ).rejects.toThrow(/Invalid document ID/);
    await expect(ifinderFiles.metadata({ ref: { id }, user: USER })).rejects.toMatchObject({
      status: 400
    });
    await expect(ifinderFiles.content({ ref: { id }, user: USER })).rejects.toMatchObject({
      status: 400
    });
    expect(requests).toEqual([]);
  });
});

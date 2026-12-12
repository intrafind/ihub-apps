// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pure parts of the browser's document search (E3, slice S3b): the page
 * cursor (`searchCursor.js`) and the hit view (`hitView.js` `toHitView`,
 * `fileTypeOf`), and the restore rules of the body (`ifinderBrowserSchema.js`
 * `ifinderRestoreIdsSchema`, `restoreConflicts`). The route test
 * (`ifinderBrowserRoutes.search.test.js`) checks them end to end; these pin
 * the edges.
 */
import {
  MAX_SEARCH_OFFSET,
  decodeCursor,
  encodeCursor,
  searchHash
} from '../services/integrations/ifinder/searchCursor.js';
import {
  FILE_TYPES,
  MAX_HIT_LABEL_LENGTH,
  MAX_HIT_TITLE_LENGTH,
  displayTextOf,
  fileTypeOf,
  toHitView
} from '../services/integrations/ifinder/hitView.js';
import {
  IFINDER_MAX_RESTORE_IDS,
  NOT_WITH_DOCUMENT_IDS_MESSAGE,
  ifinderRestoreIdsSchema,
  ifinderSearchBodySchema,
  isRestoreBody,
  restoreConflicts
} from '../validators/ifinderBrowserSchema.js';

const SEARCH = {
  profileId: 'contracts',
  q: 'rahmenvertrag',
  filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }],
  sort: 'relevance',
  userId: 'user-ada'
};
const HASH = searchHash(SEARCH);
const raw = value => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('searchCursor', () => {
  test('Given a cursor of a search, when it comes back with the same search, then its offset is read', () => {
    expect(HASH).toMatch(/^[0-9a-f]{32}$/);
    const cursor = encodeCursor(20, HASH);
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString())).toEqual({
      v: 1,
      o: 20,
      h: HASH
    });
    expect(decodeCursor(cursor, HASH)).toBe(20);
    expect(cursor.length).toBeLessThanOrEqual(120);
  });

  test('Given the same search with its members in another order, then the hash is the same', () => {
    const reordered = {
      userId: 'user-ada',
      sort: 'relevance',
      filters: [{ values: ['SharePoint Einkauf'], facet: 'sourceName.keyword' }],
      q: 'rahmenvertrag',
      profileId: 'contracts'
    };
    expect(searchHash(reordered)).toBe(HASH);
  });

  test.each([
    ['another profile', { profileId: 'offers' }],
    ['another query', { q: 'angebot' }],
    ['other filters', { filters: [] }],
    ['another filter value', { filters: [{ facet: 'sourceName.keyword', values: ['X'] }] }],
    ['an excluding filter', { filters: [{ ...SEARCH.filters[0], exclude: true }] }],
    ['another sort', { sort: '-modificationDate' }],
    ['another user', { userId: 'user-rita' }]
  ])('Given %s, then the hash differs and the cursor is refused', (_label, change) => {
    const other = searchHash({ ...SEARCH, ...change });
    expect(other).not.toBe(HASH);
    expect(() => decodeCursor(encodeCursor(20, HASH), other)).toThrow(
      expect.objectContaining({ code: 'INVALID_CURSOR' })
    );
  });

  test.each([
    ['not base64url', 'a+b/c='],
    ['not JSON', Buffer.from('not json').toString('base64url')],
    ['a list', raw([1, 20, HASH])],
    ['null', raw(null)],
    ['another version', raw({ v: 2, o: 20, h: HASH })],
    ['offset 0', raw({ v: 1, o: 0, h: HASH })],
    ['a negative offset', raw({ v: 1, o: -20, h: HASH })],
    ['offset 1,000', raw({ v: 1, o: MAX_SEARCH_OFFSET, h: HASH })],
    ['a fractional offset', raw({ v: 1, o: 20.5, h: HASH })],
    ['an offset as text', raw({ v: 1, o: '20', h: HASH })],
    ['a short hash', raw({ v: 1, o: 20, h: HASH.slice(0, 16) })],
    // 32 characters but 64 bytes: `timingSafeEqual` would throw a RangeError (a 500).
    ['a hash of 32 × "é"', raw({ v: 1, o: 20, h: 'é'.repeat(32) })],
    ['a hash of 32 upper-case hex digits', raw({ v: 1, o: 20, h: HASH.toUpperCase() })],
    ['a hash of 32 characters that are no hex digits', raw({ v: 1, o: 20, h: 'z'.repeat(32) })],
    ['no hash', raw({ v: 1, o: 20 })],
    ['a number', 42],
    ['empty', '']
  ])('Given a cursor that is %s, then it is refused with INVALID_CURSOR', (_label, cursor) => {
    expect(() => decodeCursor(cursor, HASH)).toThrow(
      expect.objectContaining({ code: 'INVALID_CURSOR', status: 400 })
    );
  });

  test('Given the last offset below the ceiling, then it is read', () => {
    expect(decodeCursor(encodeCursor(MAX_SEARCH_OFFSET - 1, HASH), HASH)).toBe(999);
  });
});

describe('fileTypeOf', () => {
  test.each([
    ['application/pdf', null, 'pdf'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', null, 'word'],
    ['application/msword', null, 'word'],
    ['application/vnd.ms-excel.sheet.macroEnabled.12', null, 'excel'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', null, 'excel'],
    [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      null,
      'powerpoint'
    ],
    ['message/rfc822', null, 'email'],
    ['text/html; charset=utf-8', null, 'web'],
    ['IMAGE/PNG', null, 'image'],
    ['application/zip', 'Archiv.zip', 'other'],
    ['application/octet-stream', 'Preisblatt.XLSX', 'excel'],
    [null, 'Mail.msg', 'email'],
    [undefined, undefined, 'other'],
    [42, 'no-extension', 'other']
  ])('Given %s and %s, then the file type is %s', (mediaType, fileName, expected) => {
    expect(fileTypeOf(mediaType, fileName)).toBe(expected);
    expect(FILE_TYPES).toContain(expected);
  });
});

describe('toHitView', () => {
  const hit = {
    id: 'sp:1',
    title: 'Rahmenvertrag',
    filename: 'Rahmenvertrag.pdf',
    mediaType: 'application/pdf',
    size: '626424',
    modificationDate: 1766908800000,
    creators: ['Mustermann, Erika', 'Mustermann, Erika', '', 7],
    sourceName: 'SharePoint Einkauf',
    navigationTree: ['SharePoint', 'SharePoint\u001FEinkauf', 'SharePoint\u001FEinkauf\u001F2025'],
    deepLink: 'javascript:alert(1)',
    url: 'https://sharepoint.example.com/a.pdf',
    score: 9.5,
    content: 'the whole text',
    teasers: [{ 'hit.teaser.content': ['Der <em>Rahmenvertrag</em> &amp; mehr'] }]
  };

  test('Given a mapped hit, then only the members of the hit view are answered', () => {
    expect(toHitView(hit)).toEqual({
      documentId: 'sp:1',
      title: 'Rahmenvertrag',
      fileName: 'Rahmenvertrag.pdf',
      mediaType: 'application/pdf',
      fileType: 'pdf',
      sizeBytes: 626424,
      modifiedAt: '2025-12-28T08:00:00.000Z',
      creators: ['Mustermann, Erika'],
      source: 'SharePoint Einkauf',
      path: ['SharePoint', 'Einkauf', '2025'],
      // The deep link is no http(s) URL: the URL takes its place.
      deepLink: 'https://sharepoint.example.com/a.pdf',
      snippets: [
        [
          { text: 'Der ', match: false },
          { text: 'Rahmenvertrag', match: true },
          { text: ' & mehr', match: false }
        ]
      ]
    });
  });

  test('Given a hit with no fields but its id, then every member has its empty value', () => {
    expect(toHitView({ id: 'x' })).toEqual({
      documentId: 'x',
      title: '',
      fileName: null,
      mediaType: null,
      fileType: 'other',
      sizeBytes: null,
      modifiedAt: null,
      creators: [],
      source: null,
      path: [],
      deepLink: null,
      snippets: []
    });
  });

  test('Given a hit without navigationTree, then the path is the labels of its source locations', () => {
    const view = toHitView({ id: 'x', sourceLocations: { label: ['bmg', 'Public'] } });
    expect(view.path).toEqual(['bmg', 'Public']);
  });

  test.each([[null], [undefined], ['sp:1'], [{}], [{ id: '' }], [{ id: '   ' }]])(
    'Given %p, then there is no hit view',
    value => {
      expect(toHitView(value)).toBeNull();
    }
  );
});

describe('selectable: false for a document id restore and add refuse', () => {
  test.each([
    ['a control character', 'confluence:Space\u0000Page'],
    ['a bidi control', 'report\u202Efdp.exe'],
    ['the name ".."', '..'],
    ['1025 characters', 'x'.repeat(1025)]
  ])(
    'Given a hit whose id holds %s, then it carries selectable: false and is still shown',
    (_label, id) => {
      const view = toHitView({ id, title: 'Bericht' });
      expect(view).toMatchObject({ documentId: id, title: 'Bericht', selectable: false });
    }
  );

  // Since the wide id rule, spaces, quotes and query syntax are part of an id.
  test.each([
    ['sharepoint:8798f082'],
    ['fs:a/b+c=d'],
    ['onedrive-d4HF8X5AZOWTbeGW'],
    ['confluence:Space Page 12'],
    ['indexing-api:report(2025)'],
    ['a"b']
  ])('Given a hit whose id follows the rule (%s), then it carries no selectable member', id => {
    expect(toHitView({ id, title: 'Bericht' })).not.toHaveProperty('selectable');
  });
});

describe('displayTextOf and the display members of toHitView', () => {
  test.each([
    ['a right-to-left override', 'Rechnung\u202Efdp.exe', 'Rechnungfdp.exe'],
    ['a left-to-right isolate', 'A\u2066B', 'AB'],
    ['a zero-width space', 'Ver\u200Btrag', 'Vertrag'],
    ['a variation selector', '\u2764\uFE0F Liebe', '\u2764 Liebe'],
    ['a line feed and a tab', 'Zeile\neins\tzwei', 'Zeile eins zwei'],
    ['a lone surrogate', 'A\uD800B', 'AB'],
    ['only hidden characters', '\u200B\u202E', null],
    ['no string', 42, null]
  ])('Given a text with %s, then it is shown without it', (_label, raw, expected) => {
    expect(displayTextOf(raw, 1000)).toBe(expected);
  });

  test('Given a text longer than the cap, then it is cut at the cap in code points, never half of a pair', () => {
    expect(displayTextOf('a'.repeat(1001), 1000)).toBe('a'.repeat(1000));
    expect(Array.from(displayTextOf('😀'.repeat(600), 500))).toHaveLength(500);
    expect(displayTextOf('😀'.repeat(600), 500)).not.toMatch(/\p{Cs}/u);
  });

  test('Given a hit whose display members carry hidden characters and are too long, then each is cleaned and capped, and the documentId is left as it is', () => {
    const view = toHitView({
      id: 'sp:\u200B1',
      title: 'T'.repeat(1200),
      filename: 'Rechnung\u202Efdp.exe',
      creators: ['\u200B', 'Ada\u200B', 'Ada', 'B'.repeat(600)],
      sourceName: ['\u202E', 'Share\u202DPoint'],
      navigationTree: ['Ein\u200Bkauf\u001F\u200B\u001F2025']
    });
    expect(view.documentId).toBe('sp:\u200B1');
    expect(view.title).toHaveLength(MAX_HIT_TITLE_LENGTH);
    expect(view.fileName).toBe('Rechnungfdp.exe');
    expect(view.creators).toEqual(['Ada', 'B'.repeat(MAX_HIT_LABEL_LENGTH)]);
    expect(view.source).toBe('SharePoint');
    expect(view.path).toEqual(['Einkauf', '2025']);
  });
});

describe('the restore rules of E3 (documentIds)', () => {
  const ids = count => Array.from({ length: count }, (_, index) => `doc-${index}`);
  const pathsOf = result => (result.success ? [] : result.error.issues.map(issue => issue.path));

  test.each([
    ['one id', ['sharepoint:8798f082']],
    ['200 ids', ids(IFINDER_MAX_RESTORE_IDS)],
    [
      'ids with "/", "%", ":", "+", "=" and umlauts',
      ['share/point:Verträge/2025', '100%-Ziel', 'a+b=']
    ]
  ])('Given %s, when the ids are checked, then they pass', (_label, documentIds) => {
    expect(pathsOf(ifinderRestoreIdsSchema.safeParse(documentIds))).toEqual([]);
  });

  test.each([
    ['no id', [], [[]]],
    ['201 ids', ids(201), [[]]],
    ['no list', 'doc-1', [[]]]
  ])(
    'Given %s, when the ids are checked, then the list itself is refused',
    (_label, value, paths) => {
      expect(pathsOf(ifinderRestoreIdsSchema.safeParse(value))).toEqual(paths);
    }
  );

  // Since the wide id rule, quotes and query syntax are part of an id: they
  // are quoted and escaped where the id goes into a query.
  test.each([
    ['a quote', 'a"b'],
    ['a backslash', 'a\\b'],
    ['a parenthesis', 'a(b'],
    ['"|"', 'a|b'],
    ['"||"', 'a||b'],
    ['a space inside', 'a b'],
    ['spaces around it', ' a ']
  ])(
    'Given an id with %s among good ones, when the ids are checked, then it is taken',
    (_l, id) => {
      expect(ifinderRestoreIdsSchema.safeParse(['good-1', id, 'good-2']).success).toBe(true);
    }
  );

  test.each([
    ['a tab', 'a\tb'],
    ['NUL', 'a\u0000b'],
    // U+001F joins iFinder's folder levels: no id may carry it.
    ['U+001F (the unit separator)', 'a\u001Fb'],
    ['DEL', 'a\u007Fb'],
    ['a C1 control character', 'a\u0085b'],
    ['1025 characters', 'x'.repeat(1025)],
    ['an empty id', ''],
    ['"."', '.'],
    ['".."', '..'],
    ['no string', 42]
  ])(
    'Given an id with %s among good ones, when the ids are checked, then only its index is refused',
    (_label, bad) => {
      const paths = pathsOf(ifinderRestoreIdsSchema.safeParse(['good-1', bad, 'good-2']));
      // An empty or too long id breaks a length limit and the id rule: two issues, one index.
      expect([...new Set(paths.map(path => path.join('/')))]).toEqual(['1']);
    }
  );

  test('Given two bad ids and a repeated one, when the ids are checked, then every one is reported at its index at once, and no message repeats an id', () => {
    const result = ifinderRestoreIdsSchema.safeParse(['ok-1', 'a\u0000b', 'ok-1', 'c\u0085d']);
    expect(pathsOf(result)).toEqual([[1], [3], [2]]);
    expect(JSON.stringify(result.error.issues.map(issue => issue.message))).not.toMatch(
      /ok-1|a\\u0000b|c\\u0085d/
    );
  });

  test('Given an id named twice, when the ids are checked, then the repeat is refused', () => {
    expect(pathsOf(ifinderRestoreIdsSchema.safeParse(['doc-1', 'doc-1']))).toEqual([[1]]);
  });

  test('Given ids that differ only by spaces around them, when the ids are checked, then both are taken: ids are not trimmed', () => {
    expect(ifinderRestoreIdsSchema.safeParse(['doc-1', ' doc-1 ']).success).toBe(true);
  });

  test('Given a body without documentIds, then it is no restore and has no conflicts', () => {
    const body = {
      q: 'x',
      filters: [{ facet: 'a', values: ['b'] }],
      cursor: 'c',
      sort: 'relevance'
    };
    expect(isRestoreBody(body)).toBe(false);
    expect(isRestoreBody({ documentIds: undefined })).toBe(false);
    expect(isRestoreBody(null)).toBe(false);
    expect(isRestoreBody(['documentIds'])).toBe(false);
    expect(restoreConflicts(body)).toEqual([]);
  });

  test.each([
    ['the S6a client body', { q: '', facets: false }],
    ['a blank q', { q: '   ' }],
    ['empty or null filters and a null cursor', { filters: [], cursor: null }],
    ['a null filters list', { filters: null }],
    [
      'limit, facets, profileId, projectId and lang',
      { limit: 80, facets: true, profileId: 'p', projectId: 'q', lang: 'de' }
    ],
    ['a q of the wrong type (the schema reports it)', { q: 5 }]
  ])('Given a restore with %s, then nothing conflicts', (_label, extra) => {
    expect(restoreConflicts({ documentIds: ['d1'], ...extra })).toEqual([]);
  });

  test('Given a restore with q, filters, sort and cursor, then each is one NOT_WITH_DOCUMENT_IDS issue at its member, without its value', () => {
    const issues = restoreConflicts({
      documentIds: ['d1'],
      q: 'secret words',
      filters: [{ facet: 'a', values: ['secret value'] }],
      sort: 'relevance',
      cursor: 'secret-cursor'
    });
    expect(issues.map(issue => [issue.path, issue.code])).toEqual([
      [['q'], 'NOT_WITH_DOCUMENT_IDS'],
      [['filters'], 'NOT_WITH_DOCUMENT_IDS'],
      [['sort'], 'NOT_WITH_DOCUMENT_IDS'],
      [['cursor'], 'NOT_WITH_DOCUMENT_IDS']
    ]);
    expect(issues.every(issue => issue.message === NOT_WITH_DOCUMENT_IDS_MESSAGE)).toBe(true);
    expect(JSON.stringify(issues)).not.toContain('secret');
  });

  test('Given an invalid documentIds next to a q, then it is still a restore, so the conflict is reported with the id issue', () => {
    const body = { documentIds: ['a\u0000b'], q: 'x' };
    expect(isRestoreBody(body)).toBe(true);
    expect(restoreConflicts(body).map(issue => issue.path)).toEqual([['q']]);
    const parsed = ifinderSearchBodySchema.safeParse(body);
    expect(parsed.error.issues.map(issue => issue.path)).toEqual([['documentIds', 0]]);
  });

  test('Given a body with documentIds, then the strict body schema takes it as a member', () => {
    const parsed = ifinderSearchBodySchema.safeParse({
      q: '',
      documentIds: ['d1', 'd2'],
      facets: false
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data.documentIds).toEqual(['d1', 'd2']);
  });
});

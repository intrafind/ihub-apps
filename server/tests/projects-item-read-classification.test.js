// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a failed read of a linked iFinder item is classified
 * (`services/knowledge/ItemTextService.js`, finding K6, control C8): by the
 * facts the error carries (`status`, `kind`, `code` of the `IFinderError`),
 * never by its message. Before S1b a regex over the message decided, so a
 * document titled "Forbidden" read as a refusal, a refused search profile and
 * a saved search with 0 hits read as "gone".
 *
 *  - iFinder 403 → `SOURCE_FORBIDDEN`, 404 → `SOURCE_GONE`, 500 →
 *    `SOURCE_FAILED`, a deadline → `SOURCE_TIMEOUT`;
 *  - a stored search profile the reader may not use →
 *    `INTEGRATION_SCOPE_NOT_ALLOWED`;
 *  - 0 hits is "no matches now": an empty text, not an error;
 *  - every refused or failed read is counted in
 *    `ihub.projects.items.unreadable{kind, reason}`, `not_granted` included.
 *
 * Slice S1b of the iFinder project browser.
 */
import { jest } from '@jest/globals';
import http from 'node:http';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');

const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com', groups: ['noifinder'] };
const h = await createHarness({ users: [ADA, BOB] });

const { getItemText } = await import('../services/knowledge/ItemTextService.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { knowledgeCodeOf } = await import('../services/integrations/ifinder/IFinderError.js');

// --- the stand-in iFinder -------------------------------------------------------

/** How the stand-in answers: a search (`ok`, `empty`, a status) and a document fetch. */
let mode = { search: 'ok', docs: 'ok' };
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';

/** A title that reads like a refusal and a disappearance to a message regex. */
const TRICKY_TITLE = 'Forbidden fruit: 403 access denied, not found';

const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  req.resume();
  req.on('end', () => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      if (mode.search === 'hang') return undefined;
      if (typeof mode.search === 'number') return json(mode.search, { error: TRICKY_TITLE });
      const hits =
        mode.search === 'empty'
          ? []
          : [{ document: { id: ['doc-1'], title: [TRICKY_TITLE] }, metadata: { score: 1 } }];
      return json(200, { results: hits, metadata: { total_hits: hits.length, took: 1 } });
    }
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.includes('/docs/')) {
      if (typeof mode.docs === 'number') return json(mode.docs, { error: TRICKY_TITLE });
      return json(200, {
        document: {
          id: 'doc-1',
          title: TRICKY_TITLE,
          content: mode.text || 'The lease runs a year.'
        },
        metadata: { took: 1 }
      });
    }
    // The profile list cannot be read: the allow-list decides.
    return json(404, {});
  });
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

// --- what is recorded -------------------------------------------------------------

let recorded;
function fakeMeter() {
  const byName = {};
  const instrument = name => {
    byName[name] = [];
    const push = (value, labels) => byName[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
  return byName;
}
const unreadable = () =>
  (recorded['ihub.projects.items.unreadable'] || []).map(([, labels]) => labels);

const createRoute = h.handlersFor('post', '/api/projects');

afterAll(async () => {
  upstream.closeAllConnections?.();
  await new Promise(resolve => upstream.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  h.setPlatform({
    iFinder: {
      baseUrl: UPSTREAM_URL,
      defaultSearchProfile: 'standard',
      allowedSearchProfiles: ['standard'],
      timeout: 300
    }
  });
  mode = { search: 'ok', docs: 'ok' };
  recorded = fakeMeter();
});

/** A project of Ada's holding one item, ready to be read. */
async function projectWith(item) {
  const created = await h.drive(createRoute, {
    user: ADA,
    method: 'POST',
    body: { name: 'Leases' }
  });
  expect(created.statusCode).toBe(201);
  const project = await getProjectRepository().mutate(created.body.id, p => ({
    ...p,
    items: [
      {
        id: 'itm_1',
        storage: 'link',
        pinned: false,
        status: 'ready',
        error: null,
        provenance: { origin: 'linked', by: { id: ADA.id, name: ADA.name }, at: '2026-12-03' },
        ...item
      }
    ]
  }));
  return { project, item: project.items[0] };
}

const linkedDocument = () =>
  projectWith({ kind: 'ifinder-document', name: TRICKY_TITLE, ref: { documentId: 'doc-1' } });
const savedSearch = (ref = {}) =>
  projectWith({
    kind: 'ifinder-query',
    name: TRICKY_TITLE,
    ref: { query: 'forbidden access denied', searchProfile: 'standard', ...ref }
  });

/** Read an item for Ada and return the knowledge error code, or the text. */
async function read({ project, item }, user = ADA) {
  try {
    const { text } = await getItemText(project, item, { user, chatId: 'chat-1', language: 'en' });
    return { text };
  } catch (error) {
    return { code: error.code, message: error.message, unnamed: error.unnamed === true };
  }
}

describe('Given a linked iFinder item that cannot be read, then it is classified by status, not by message', () => {
  test.each([
    [403, 'SOURCE_FORBIDDEN', 'forbidden'],
    [404, 'SOURCE_GONE', 'gone'],
    [500, 'SOURCE_FAILED', 'failed'],
    [502, 'SOURCE_FAILED', 'failed']
  ])(
    'Given iFinder answers a document fetch with %i, when the document is read, then the item reports %s',
    async (status, code, reason) => {
      mode.docs = status;
      const outcome = await read(await linkedDocument());
      expect(outcome.code).toBe(code);
      expect(unreadable()).toEqual([
        { 'ihub.item.kind': 'ifinder-document', 'ihub.item.unreadable_reason': reason }
      ]);
    }
  );

  test('Given a document titled "Forbidden … 403 access denied, not found" that iFinder fails with 500, when it is read, then it is SOURCE_FAILED, not SOURCE_FORBIDDEN or SOURCE_GONE', async () => {
    mode.docs = 500;
    const outcome = await read(await linkedDocument());
    expect(outcome.code).toBe('SOURCE_FAILED');
    expect(outcome.code).not.toBe('SOURCE_FORBIDDEN');
    // The message is ours: neither the title nor iFinder's body.
    expect(outcome.message).not.toContain('Forbidden fruit');
  });

  test('Given a saved search for "forbidden access denied" that iFinder fails with 500, when it is read, then it is SOURCE_FAILED', async () => {
    mode.search = 500;
    const outcome = await read(await savedSearch());
    expect(outcome.code).toBe('SOURCE_FAILED');
  });

  // The search runs with the installation's `timeout` (300 ms here); a
  // document fetch allows 30 s more, too long for a unit test.
  test('Given iFinder does not answer a saved search in time, when it is read, then the item reports SOURCE_TIMEOUT', async () => {
    mode.search = 'hang';
    const outcome = await read(await savedSearch());
    expect(outcome.code).toBe('SOURCE_TIMEOUT');
    expect(unreadable()).toEqual([
      { 'ihub.item.kind': 'ifinder-query', 'ihub.item.unreadable_reason': 'timeout' }
    ]);
  });

  test('a plain error that only says "403 Forbidden" in its message carries no facts and is SOURCE_FAILED', () => {
    expect(knowledgeCodeOf(new Error('403 Forbidden'))).toBe('SOURCE_FAILED');
    expect(knowledgeCodeOf(new Error('Document not found'))).toBe('SOURCE_FAILED');
  });
});

describe('Given a long linked iFinder document, then it is read up to the limit the reader asked for', () => {
  const lengthOf = async ({ project, item }, ctx = {}) =>
    (await getItemText(project, item, { user: ADA, chatId: 'chat-1', ...ctx })).text.length;

  test('a workflow that reads 30,000 characters gets them; without a limit it stays at 10,000', async () => {
    mode.text = 'The lease runs a year. '.repeat(4000);
    const linked = await linkedDocument();
    const byDefault = await lengthOf(linked);
    const asked = await lengthOf(linked, { maxLength: 30_000 });
    expect(byDefault).toBeLessThan(11_000);
    expect(asked).toBeGreaterThanOrEqual(30_000);
    expect(asked).toBeLessThan(31_000);
  });

  test("the item's own limit wins over what the reader asked for", async () => {
    mode.text = 'The lease runs a year. '.repeat(4000);
    const limited = await projectWith({
      kind: 'ifinder-document',
      name: TRICKY_TITLE,
      ref: { documentId: 'doc-1', maxLength: 5_000 }
    });
    expect(await lengthOf(limited, { maxLength: 30_000 })).toBeLessThan(6_000);
  });
});

describe('Given a saved search, then 0 hits is "no matches now" and a refused profile is named', () => {
  test('Given a saved search with 0 hits, when it is read, then its text is empty and it is not SOURCE_GONE', async () => {
    mode.search = 'empty';
    const outcome = await read(await savedSearch());
    expect(outcome.code).toBeUndefined();
    expect(outcome.text).toBe('');
    expect(unreadable()).toEqual([]);
  });

  test('Given a saved search with 0 hits, when it is read again after a document arrives, then the new hit is found (0 hits is not cached)', async () => {
    const saved = await savedSearch();
    mode.search = 'empty';
    expect((await read(saved)).text).toBe('');
    mode.search = 'ok';
    expect((await read(saved)).text).toContain('The lease runs a year.');
  });

  test('Given a saved search whose stored profile the reader may not use, when it is read, then the item reports INTEGRATION_SCOPE_NOT_ALLOWED', async () => {
    const outcome = await read(await savedSearch({ searchProfile: 'secret-board' }));
    expect(outcome.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(outcome.message).not.toContain('secret-board');
    expect(unreadable()).toEqual([
      { 'ihub.item.kind': 'ifinder-query', 'ihub.item.unreadable_reason': 'scope' }
    ]);
  });
});

describe('Given a reader whose groups do not grant iFinder, then the read is refused before any iFinder call and counted', () => {
  test('Given Bob without the iFinder grant, when he reads a linked document, then it is SOURCE_FORBIDDEN, unnamed, and counted as not_granted', async () => {
    const outcome = await read(await linkedDocument(), BOB);
    expect(outcome.code).toBe('SOURCE_FORBIDDEN');
    expect(outcome.unnamed).toBe(true);
    expect(unreadable()).toEqual([
      { 'ihub.item.kind': 'ifinder-document', 'ihub.item.unreadable_reason': 'not_granted' }
    ]);
  });
});

describe('CR4: what ihub.projects.items.unreadable counts', () => {
  /** Read an item the way the size estimate of a project does. */
  async function estimateRead({ project, item }) {
    try {
      await getItemText(project, item, { user: ADA, chatId: 'est', purpose: 'estimate' });
    } catch {
      // The estimate reports the item as unreadable; only the counter matters here.
    }
  }

  test('Given an iFinder document that fails and one Bob may not read, when a size estimate reads them, then nothing is counted', async () => {
    mode.docs = 500;
    await estimateRead(await linkedDocument());
    const bobsRead = await linkedDocument();
    try {
      await getItemText(bobsRead.project, bobsRead.item, { user: BOB, purpose: 'estimate' });
    } catch {
      // refused
    }
    expect(unreadable()).toEqual([]);
  });

  test('Given a page item whose page is gone, when it is read for a chat, then it is counted as gone', async () => {
    const outcome = await read(
      await projectWith({ kind: 'page', name: 'Help', ref: { pageId: 'no-such-page' } })
    );
    expect(outcome.code).toBe('SOURCE_GONE');
    expect(unreadable()).toEqual([
      { 'ihub.item.kind': 'page', 'ihub.item.unreadable_reason': 'gone' }
    ]);
  });

  test('Given a link whose original was removed, when it is read for a chat, then it is counted as gone', async () => {
    const source = await linkedDocument();
    const link = await projectWith({
      kind: 'project-item',
      name: 'Linked lease',
      ref: { projectId: source.project.id, itemId: 'itm_removed' }
    });
    const outcome = await read(link);
    expect(outcome.code).toBe('SOURCE_GONE');
    expect(unreadable()).toEqual([
      { 'ihub.item.kind': 'other', 'ihub.item.unreadable_reason': 'gone' }
    ]);
  });

  test('Given a saved search without a query, when it is read, then it is INVALID_REF and not counted', async () => {
    const outcome = await read(await savedSearch({ query: '' }));
    expect(outcome.code).toBe('INVALID_REF');
    expect(unreadable()).toEqual([]);
  });
});

jest.setTimeout(20000);

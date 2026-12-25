// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The stand-in for iFinder and the result set it answers from. Later tests
 * build on both, so what the stand-in answers is pinned here, apart from the
 * golden that uses it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { byCodeUnit } from '../byCodeUnit.js';
import {
  answer,
  contentOf,
  idsOfLookup,
  readResultSet,
  recordedNames,
  startIFinderStandIn
} from './ifinderStandIn.js';

const SEARCH = '/public-api/retrieval/api/v1/search-profiles/searchprofile-standard/_search';
const DOCS = '/public-api/retrieval/api/v1/search-profiles/searchprofile-standard/docs';

const ask = (resultSet, method, pathname, { query = {}, body = null } = {}) =>
  answer(resultSet, { method, pathname, searchParams: new URLSearchParams(query), body });

const searchFor = (resultSet, text, query = {}) =>
  ask(resultSet, 'POST', SEARCH, { query, body: { query: { query: text } } });

test('the result set is whole: every hit of a query is a document, and every document is found', () => {
  const resultSet = readResultSet();
  const ids = new Set(resultSet.documents.map(document => document.id));
  assert.equal(ids.size, resultSet.documents.length, 'two documents share an id');
  for (const [query, hits] of Object.entries(resultSet.queries)) {
    for (const id of hits)
      assert.ok(ids.has(id), `query "${query}" names the unknown document ${id}`);
  }
  assert.deepEqual([...resultSet.queries['*']].sort(byCodeUnit), [...ids].sort(byCodeUnit));
  // What the golden of the law consultation is about: a long document, one without text, one
  // that cannot be loaded.
  const lengths = resultSet.documents.map(document => contentOf(document).length);
  assert.ok(Math.max(...lengths) > 50_000, 'no document is longer than the workflow reads');
  assert.ok(resultSet.documents.some(document => document.content === ''));
  assert.ok(resultSet.documents.some(document => document.contentStatus === 404));
  assert.ok(resultSet.profiles.some(profile => profile.id === resultSet.searchProfile));
});

test('a search answers with the hits of the query as iFinder writes them, in pages', () => {
  const resultSet = readResultSet();
  const all = searchFor(resultSet, '*', { size: '100' });
  assert.equal(all.status, 200);
  assert.equal(all.body.metadata.total_hits, 6);
  assert.equal(all.body.results.length, 6);
  // Every field of a hit is a list.
  const first = all.body.results[0];
  assert.deepEqual(first.document.id, ['bmg-st-0001']);
  assert.deepEqual(first.document['file.name'], ['verband-der-musterkassen.pdf']);
  assert.deepEqual(first.document['sourceLocations.label'], ['bmg', 'Public']);
  assert.equal(typeof first.metadata.score, 'number');
  // The scan has no title in the index.
  assert.equal('title' in all.body.results[4].document, false);

  const page = searchFor(resultSet, '*', { size: '4', from: '4' });
  assert.equal(page.body.metadata.total_hits, 6);
  assert.deepEqual(
    page.body.results.map(hit => hit.document.id[0]),
    ['bmg-st-0005', 'bmg-st-0006']
  );
  // A query the result set does not know finds nothing; it is not an error.
  const none = searchFor(resultSet, 'Kurzarbeit');
  assert.deepEqual([none.status, none.body.metadata.total_hits, none.body.results], [200, 0, []]);
  // Nor does a word that every object has as a key, or a query that is no text.
  for (const text of ['constructor', 'toString', '__proto__', undefined, 7]) {
    const inherited = searchFor(resultSet, text);
    assert.deepEqual(
      [inherited.status, inherited.body.metadata.total_hits, inherited.body.results],
      [200, 0, []],
      String(text)
    );
  }
});

test('a list of field names is recorded by its length and a hash that does not depend on the order', () => {
  const asked = recordedNames(['id', 'title', 'file.name']);
  assert.equal(asked.count, 3);
  assert.match(asked.names, /^[0-9a-f]{12}$/);
  assert.deepEqual(recordedNames(['file.name', 'id', 'title']), asked);
  // Another field in the place of one: the same number, another hash.
  const substituted = recordedNames(['id', 'title', 'file.size']);
  assert.equal(substituted.count, 3);
  assert.notEqual(substituted.names, asked.names);
});

test('a document answers with its content; one that is gone and an unknown one with 404', () => {
  const resultSet = readResultSet();
  const loaded = ask(resultSet, 'GET', `${DOCS}/bmg-st-0002`);
  assert.equal(loaded.status, 200);
  assert.equal(loaded.body.document.id, 'bmg-st-0002');
  assert.match(loaded.body.document.content, /^Musterkammer Nord/);
  const long = ask(resultSet, 'GET', `${DOCS}/bmg-st-0003`);
  assert.ok(long.body.document.content.length > 50_000);
  assert.match(long.body.document.content, /^Arbeitsgemeinschaft Musterverbände/);
  assert.equal(ask(resultSet, 'GET', `${DOCS}/bmg-st-0005`).body.document.content, '');
  assert.equal(ask(resultSet, 'GET', `${DOCS}/bmg-st-0006`).status, 404);
  assert.equal(ask(resultSet, 'GET', `${DOCS}/no-such-document`).status, 404);
});

test('the search profiles are answered as the searchbar gets them; anything else is refused', () => {
  const resultSet = readResultSet();
  const profiles = ask(resultSet, 'GET', '/internal-api/v2/search', {
    query: { action: 'getconfiguration', 'searchprofile.applications': 'ifinder' }
  });
  assert.equal(profiles.status, 200);
  assert.deepEqual(profiles.body.results[0].sources, [
    {
      value: Buffer.from('searchprofile-standard').toString('base64'),
      name: 'Standard',
      isDefault: true
    },
    {
      value: Buffer.from('searchprofile-archiv').toString('base64'),
      name: 'Archiv',
      isDefault: false
    }
  ]);
  assert.equal(ask(resultSet, 'GET', '/internal-api/v2/search').status, 400);
  // Another search profile than the one of the result set, and a path iFinder does not have.
  const other = SEARCH.replace('searchprofile-standard', 'searchprofile-other');
  assert.equal(ask(resultSet, 'POST', other, { body: { query: { query: '*' } } }).status, 404);
  assert.equal(ask(resultSet, 'GET', '/public-api/v0/assistants').status, 404);
});

/** A token as iHub signs one: RS256 over header and claims. */
function signedToken(privateKey, claims) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}`;
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(signed), privateKey)
    .toString('base64url');
  return `${signed}.${signature}`;
}

function send(baseUrl, { method, path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      new URL(path, baseUrl),
      {
        method,
        headers: { ...headers, ...(payload ? { 'content-type': 'application/json' } : {}) }
      },
      res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => (text += chunk));
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(text) });
          } catch (error) {
            reject(new Error(`${method} ${path}: the answer is not JSON (${error.message})`));
          }
        });
      }
    );
    req.on('error', reject);
    req.end(payload ?? undefined);
  });
}

test('over HTTP the stand-in writes down each request, the claims of its token and whose key signed it', async t => {
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const standIn = await startIFinderStandIn({ publicKey: keys.publicKey });
  t.after(() => standIn.close());
  assert.match(standIn.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);

  const claims = { sub: 'person@example.invalid', scope: 'fa_index_read', iat: 1, exp: 2 };
  const found = await send(standIn.baseUrl, {
    method: 'POST',
    path: `${SEARCH}?size=2&return_fields=id&return_fields=title&query_logging=enable`,
    headers: { authorization: `Bearer ${signedToken(keys.privateKey, claims)}` },
    body: { query: { query: 'Härtefallregelung', query_type: 'QueryStringQuery' } }
  });
  assert.equal(found.status, 200);
  assert.equal(found.body.results.length, 2);
  await send(standIn.baseUrl, {
    method: 'GET',
    path: `${DOCS}/bmg-st-0006`,
    headers: { authorization: `Bearer ${signedToken(stranger.privateKey, claims)}` }
  });
  await send(standIn.baseUrl, { method: 'GET', path: `${DOCS}/bmg-st-0001` });
  // A token whose middle part is JSON but no set of claims is answered like any other request.
  const noClaims = `x.${Buffer.from('null').toString('base64url')}.y`;
  const answered = await send(standIn.baseUrl, {
    method: 'GET',
    path: `${DOCS}/bmg-st-0001`,
    headers: { authorization: `Bearer ${noClaims}` }
  });
  assert.equal(answered.status, 200);
  assert.deepEqual(standIn.requests.pop().bearer, { unreadable: true });

  assert.deepEqual(standIn.requests, [
    {
      method: 'POST',
      path: SEARCH,
      query: {
        size: '2',
        return_fields: recordedNames(['id', 'title']),
        query_logging: 'enable'
      },
      body: { query: { query: 'Härtefallregelung', query_type: 'QueryStringQuery' } },
      // When the token was issued and when it ends is not written down.
      bearer: {
        claims: { sub: 'person@example.invalid', scope: 'fa_index_read' },
        expires: true,
        signedWithInstallationKey: true
      },
      answered: { status: 200, hits: 2, totalHits: 2 }
    },
    {
      method: 'GET',
      path: `${DOCS}/bmg-st-0006`,
      query: {},
      bearer: {
        claims: { sub: 'person@example.invalid', scope: 'fa_index_read' },
        expires: true,
        signedWithInstallationKey: false
      },
      answered: { status: 404 }
    },
    {
      method: 'GET',
      path: `${DOCS}/bmg-st-0001`,
      query: {},
      bearer: null,
      answered: { status: 200, contentLength: 406 }
    }
  ]);
});

/** A small result set that evaluates searches (the project browser, slice S3b). */
function evaluating() {
  const document = (id, fields, extra = {}) => ({
    id,
    title: `Titel ${id}`,
    sourceName: fields.sourceName,
    sourceType: 'fileshare',
    mediaType: 'application/pdf',
    language: 'de',
    modificationDate: fields.date,
    file: { name: `${id}.pdf`, size: 1 },
    url: `https://files.example.com/${id}`,
    score: 1,
    content: fields.content ?? '',
    fields: { creators: fields.creators ?? [], navigationTree: fields.tree ?? [] },
    ...extra
  });
  return {
    documents: [
      document('a', {
        sourceName: 'Recht',
        date: '2025-01-02',
        creators: ['Doe, Jane'],
        tree: ['Recht', 'Recht\u001FVerträge'],
        content: 'Ein Rahmenvertrag'
      }),
      document('b', {
        sourceName: 'Recht',
        date: '2025-03-01',
        creators: ['Doe, John'],
        tree: ['Recht']
      }),
      document(
        'c',
        { sourceName: 'Einkauf', date: '2024-06-01', content: 'rahmenvertrag' },
        {
          readers: ['ada@example.invalid'],
          teasers: [{ 'hit.teaser.content': ['<em>x</em>'] }]
        }
      ),
      document('d', { sourceName: 'Archiv', date: '2023-01-01' })
    ],
    profileDocuments: { main: ['a', 'b', 'c'], archive: ['d'] },
    queries: {},
    facetSize: 1
  };
}

const PROFILE_SEARCH = name => `/public-api/retrieval/api/v1/search-profiles/${name}/_search`;

function evaluate(
  resultSet,
  { profile = 'main', query = '*', filters, params = {}, subject } = {}
) {
  return answer(
    resultSet,
    {
      method: 'POST',
      pathname: PROFILE_SEARCH(profile),
      searchParams: new URLSearchParams(params),
      body: {
        query: { query },
        ...(filters ? { filters: filters.map(filter => ({ query: filter })) } : {})
      }
    },
    { subject }
  );
}

const idsOf = found => found.body.results.map(hit => hit.document.id[0]);
const ADA = 'ada@example.invalid';

test('an evaluating result set searches each profile on its own and only what the token subject may read', () => {
  const resultSet = evaluating();
  assert.deepEqual(idsOf(evaluate(resultSet)), ['a', 'b']);
  assert.deepEqual(idsOf(evaluate(resultSet, { subject: ADA })), ['a', 'b', 'c']);
  assert.deepEqual(idsOf(evaluate(resultSet, { profile: 'archive' })), ['d']);
  assert.equal(evaluate(resultSet, { profile: 'nope' }).status, 404);
  // Words are looked for in title, content and teasers, in any case.
  const found = evaluate(resultSet, { query: 'RAHMENVERTRAG', subject: ADA });
  assert.deepEqual(idsOf(found), ['a', 'c']);
  // The teasers and the raw fields go into the hit.
  const hitC = found.body.results[1];
  assert.deepEqual(hitC.metadata.teasers, [{ 'hit.teaser.content': ['<em>x</em>'] }]);
  assert.deepEqual(found.body.results[0].document.creators, ['Doe, Jane']);
});

test('an evaluating result set applies compiled filters, the date sort and paging', () => {
  const resultSet = evaluating();
  const filtered = evaluate(resultSet, {
    filters: [
      '(creators.keyword:"Doe, Jane" OR creators.keyword:"Doe, John")',
      '(-sourceName.keyword:"Einkauf")'
    ],
    subject: ADA
  });
  assert.deepEqual(idsOf(filtered), ['a', 'b']);
  assert.deepEqual(idsOf(evaluate(resultSet, { filters: ['(navigationTree:"Recht")'] })), [
    'a',
    'b'
  ]);
  const folder = evaluate(resultSet, { filters: ['(navigationTree:"Recht\u001FVerträge")'] });
  assert.deepEqual(idsOf(folder), ['a']);
  const range = evaluate(resultSet, { filters: ['(modificationDate:[2025-02-01 TO *])'] });
  assert.deepEqual(idsOf(range), ['b']);
  const newest = evaluate(resultSet, {
    params: { sort: 'modificationDate:desc', size: '1', from: '1' }
  });
  assert.deepEqual([idsOf(newest), newest.body.metadata.total_hits], [['a'], 2]);
});

test('an evaluating result set counts TERMS facets over every hit, at most facetSize values, has_more beyond', () => {
  const found = evaluate(evaluating(), {
    params: [
      ['return_facets', 'sourceName.keyword'],
      ['size', '1']
    ]
  });
  assert.deepEqual(found.body.facets.results, [
    {
      id: 'sourceName.keyword',
      type: 'TERMS',
      has_more: false,
      values: [{ value: 'Recht', count: 2 }]
    }
  ]);
  const both = evaluate(evaluating(), {
    subject: ADA,
    params: [['return_facets', 'sourceName.keyword']]
  });
  assert.equal(both.body.facets.results[0].has_more, true);
  assert.equal(evaluate(evaluating()).body.facets, null);
});

const FACET_VALUES = (profile, facet) =>
  `/public-api/retrieval/api/v1/search-profiles/${profile}/facets/${facet}/_search`;

/** One call of the facet endpoint (slice S4a), as `iFinderService.getFacetValues` sends it. */
function facetValues(
  resultSet,
  {
    profile = 'main',
    facet = 'sourceName.keyword',
    query = '*',
    filters,
    params = {},
    subject
  } = {}
) {
  return answer(
    resultSet,
    {
      method: 'POST',
      pathname: FACET_VALUES(profile, facet),
      searchParams: new URLSearchParams(params),
      body: {
        query: { query, query_type: 'QueryStringQuery' },
        ...(filters
          ? { filters: filters.map(filter => ({ query: filter, query_type: 'QueryStringQuery' })) }
          : {})
      }
    },
    { subject }
  );
}

test('the facet endpoint counts one field over every document found, size values, most frequent first, has_more beyond, as FacetsController', () => {
  const resultSet = evaluating();
  const one = facetValues(resultSet, { params: { size: '1' }, subject: ADA });
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.results, [
    {
      id: 'sourceName.keyword',
      type: 'TERMS',
      has_more: true,
      values: [{ value: 'Recht', count: 2 }]
    }
  ]);
  // iFinder's default size is 10: every value, nothing more.
  const all = facetValues(resultSet, { subject: ADA });
  assert.deepEqual(all.body.results[0].values, [
    { value: 'Recht', count: 2 },
    { value: 'Einkauf', count: 1 }
  ]);
  assert.equal(all.body.results[0].has_more, false);
  // By value, either way.
  const byValue = facetValues(resultSet, { params: { sort: 'value:asc' }, subject: ADA });
  assert.deepEqual(
    byValue.body.results[0].values.map(entry => entry.value),
    ['Einkauf', 'Recht']
  );
  const descending = facetValues(resultSet, { params: { sort: 'value:desc' }, subject: ADA });
  assert.deepEqual(
    descending.body.results[0].values.map(entry => entry.value),
    ['Recht', 'Einkauf']
  );
});

test('the facet endpoint counts react to the query, the filters, the profile and the token subject; no value is results []', () => {
  const resultSet = evaluating();
  const values = found => found.body.results[0]?.values ?? [];
  // Without Ada's rights, document c (Einkauf) is not counted.
  assert.deepEqual(values(facetValues(resultSet)), [{ value: 'Recht', count: 2 }]);
  const filtered = facetValues(resultSet, {
    facet: 'creators.keyword',
    filters: ['(sourceName.keyword:"Recht")'],
    subject: ADA
  });
  assert.deepEqual(values(filtered), [
    { value: 'Doe, Jane', count: 1 },
    { value: 'Doe, John', count: 1 }
  ]);
  const queried = facetValues(resultSet, { query: 'rahmenvertrag', subject: ADA });
  assert.deepEqual(values(queried), [
    { value: 'Einkauf', count: 1 },
    { value: 'Recht', count: 1 }
  ]);
  assert.deepEqual(values(facetValues(resultSet, { profile: 'archive' })), [
    { value: 'Archiv', count: 1 }
  ]);
  const none = facetValues(resultSet, { facet: 'creators.keyword', profile: 'archive' });
  assert.deepEqual(none.body, { metadata: { took: 2 }, results: [] });
  assert.equal(facetValues(resultSet, { profile: 'nope' }).status, 404);
  assert.equal(facetValues(resultSet, { query: 'Vertrag (2024' }).status, 400);
});

test('an evaluating result set refuses an unbalanced query with 400 and a message that repeats it', () => {
  for (const query of ['Vertrag (2024', 'say "hello', 'a)']) {
    const refused = evaluate(evaluating(), { query });
    assert.equal(refused.status, 400, query);
    assert.ok(refused.body.message.includes(query));
  }
  assert.equal(evaluate(evaluating(), { query: '"a (b"' }).status, 200);
});

test('an _id:(…) or _id:"a" OR _id:"b" lookup names exactly its quoted ids, unescaped; any other query names none', () => {
  assert.deepEqual(
    [...idsOfLookup(String.raw`_id:("a" OR "b:c/d" OR "e\"f")`)],
    ['a', 'b:c/d', 'e"f']
  );
  assert.deepEqual([...idsOfLookup('_id:("only")')], ['only']);
  // The form of the project tier's title and existence checks, and of getMetadata.
  assert.deepEqual([...idsOfLookup('_id:"a" OR _id:"b:c/d"')], ['a', 'b:c/d']);
  assert.deepEqual([...idsOfLookup('_id:"a"')], ['a']);
  for (const query of [
    '_id:("a" OR b)',
    '_id:("a") OR *',
    '_id:"a" OR *',
    '_id:"a" OR b',
    '_id:"a" AND _id:"b"',
    '*',
    'rahmenvertrag'
  ]) {
    assert.equal(idsOfLookup(query), null, query);
  }
});

test('an evaluating result set answers an _id:(…) lookup with those ids in its own order, within the profile and only what the token subject may read', () => {
  const resultSet = evaluating();
  const lookup = '_id:("c" OR "d" OR "a" OR "zz")';
  assert.deepEqual(idsOf(evaluate(resultSet, { query: lookup })), ['a']);
  assert.deepEqual(idsOf(evaluate(resultSet, { query: lookup, subject: ADA })), ['a', 'c']);
  assert.deepEqual(idsOf(evaluate(resultSet, { query: lookup, profile: 'archive' })), ['d']);
  assert.equal(evaluate(resultSet, { query: lookup }).body.metadata.total_hits, 1);
});

test('an evaluating result set finds every document of the profile for * and *:*', () => {
  const resultSet = evaluating();
  const all = idsOf(evaluate(resultSet, { query: '*', subject: ADA }));
  assert.ok(all.length > 1);
  assert.deepEqual(idsOf(evaluate(resultSet, { query: '*:*', subject: ADA })), all);
});

test('an evaluating result set answers the configuration and the field catalog it holds verbatim', () => {
  const resultSet = {
    ...evaluating(),
    configuration: { results: [{ sources: [] }] },
    fieldCatalog: { title: { type: 'text' } }
  };
  const configuration = ask(resultSet, 'GET', '/internal-api/v2/search', {
    query: { action: 'getconfiguration' }
  });
  assert.deepEqual(configuration.body, resultSet.configuration);
  const fields = ask(resultSet, 'GET', '/public-api/retrieval/api/v1/schema-types/document/fields');
  assert.deepEqual(fields.body, resultSet.fieldCatalog);
});

test('over HTTP a fault replaces the next answer of its kind: a status, a hold the caller hangs up, a dropped connection', async t => {
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const standIn = await startIFinderStandIn({ resultSet: evaluating(), publicKey: keys.publicKey });
  t.after(() => standIn.close());
  const path = PROFILE_SEARCH('main');
  const body = { query: { query: '*' } };

  standIn.inject({ status: 503, body: { error: 'busy' }, headers: { 'retry-after': '5' } });
  const refused = await send(standIn.baseUrl, { method: 'POST', path, body });
  assert.deepEqual(refused, { status: 503, body: { error: 'busy' } });
  // Used up: the next search is answered.
  assert.equal((await send(standIn.baseUrl, { method: 'POST', path, body })).status, 200);

  standIn.inject({ hold: true });
  const held = http.request(new URL(path, standIn.baseUrl), { method: 'POST' });
  held.on('error', () => {});
  held.end(JSON.stringify(body));
  // The third search is the held one.
  await standIn.arrived('search', 3);
  held.destroy();
  assert.equal(await standIn.hangUp('search'), 'search');
  assert.deepEqual(standIn.hungUp, ['search']);

  standIn.inject({ destroy: true });
  await assert.rejects(send(standIn.baseUrl, { method: 'POST', path, body }));
  assert.equal(standIn.count('search'), 4);
});

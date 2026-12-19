// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No document id or search profile id on any span (plan 4.8, control C21;
 * slice S1b of the iFinder project browser). The redacting span processor
 * (`server/telemetry/spanRedaction.js`) replaces them in the URL attributes
 * and the span name, for:
 *
 *  - SERVER spans of the files routes: `/api/integrations/<x>/files/<id>`
 *    and `/files/<id>/content/<name>` → `/files/{id}` and
 *    `/files/{id}/content/{name}`;
 *  - SERVER spans of the browser's E2 and E4 (slice S4a), and E8 (S14):
 *    `/api/integrations/ifinder/profiles/<profile>[/fields]` and
 *    `/api/integrations/ifinder/facets/<facet>/_search` → `{profile}`, `{facet}`;
 *  - CLIENT spans of the iFinder calls: `…/search-profiles/<profile>/docs/<id>`,
 *    `…/search-profiles/<profile>/facets/<facet>/_search` and
 *    `…/search-profiles/<profile>/_search` → `{profile}`, `{facet}` and `{id}`;
 *    and the folder call of slice S4b, `/internal-api/v2/search?action=getfacetentries&…`,
 *    whose ids, folder levels, query and filters are all in the dropped query string.
 *
 * Real SDK spans go through the processor into an in-memory exporter, so the
 * test also proves the span name can be rewritten on an ended span.
 */
import { afterAll, beforeEach, describe, expect, test } from '@jest/globals';
import { SpanKind } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';
import { RedactingSpanProcessor, redactIdSegments } from '../telemetry/spanRedaction.js';

const DOC = 'zq-span-doc-4b1e';
const PROFILE = 'zq-span-profile-c90d';
const FILE_NAME = 'zq-span-file-71aa.pdf';
const FACET = 'zq_span_facet_93b2.keyword';
const SENTINELS = [DOC, PROFILE, FILE_NAME, FACET];

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }))]
});
const tracer = provider.getTracer('test');

afterAll(() => provider.shutdown());
beforeEach(() => exporter.reset());

/** End one span with the given kind, name and attributes; return what was exported. */
function exported(kind, name, attributes) {
  tracer.startSpan(name, { kind, attributes }).end();
  const [span] = exporter.getFinishedSpans();
  return span;
}

const sentinelsIn = span =>
  SENTINELS.filter(value =>
    JSON.stringify({ name: span.name, ...span.attributes }).includes(value)
  );

describe('Given a SERVER span of a files route', () => {
  test('when it names a document, then the id is {id} in the target, the path and the name, and the route names the integration', () => {
    const path = `/api/integrations/ifinder/files/${DOC}`;
    const span = exported(SpanKind.SERVER, `GET ${path}`, {
      'http.target': `${path}?format=pdf`,
      'url.path': path,
      'http.route': '/api/integrations/:integrationId/files/:id'
    });
    expect(span.attributes['http.target']).toBe('/api/integrations/{integrationId}/files/{id}');
    expect(span.attributes['url.path']).toBe('/api/integrations/{integrationId}/files/{id}');
    expect(span.name).toBe('GET /api/integrations/ifinder/files/{id}');
    expect(span.attributes['http.route']).toBe('/api/integrations/:integrationId/files/:id');
    expect(sentinelsIn(span)).toEqual([]);
  });

  test('when it fetches the content under a file name, then both id and name are replaced', () => {
    const path = `/ihub/api/integrations/ifinder/files/${DOC}/content/${FILE_NAME}`;
    const span = exported(SpanKind.SERVER, 'GET', {
      'url.full': `https://ihub.example.com${path}?download=1`,
      'url.path': path
    });
    expect(span.attributes['url.full']).toBe(
      'https://ihub.example.com/ihub/api/integrations/ifinder/files/{id}/content/{name}'
    );
    expect(span.attributes['url.path']).toBe(
      '/ihub/api/integrations/ifinder/files/{id}/content/{name}'
    );
    expect(sentinelsIn(span)).toEqual([]);
  });
});

describe('Given a SERVER span of the iFinder browser profile routes', () => {
  test('when E2 reads a profile, then the profile id is {profile} in the target, the path and the name', () => {
    const path = `/ihub/api/integrations/ifinder/profiles/${PROFILE}`;
    const span = exported(SpanKind.SERVER, `GET ${path}`, {
      'http.target': `${path}?lang=de`,
      'url.path': path,
      'url.full': `https://ihub.example.com${path}?lang=de`,
      'http.route': '/api/integrations/ifinder/profiles/:profileId'
    });
    expect(span.attributes['http.target']).toBe(
      '/ihub/api/integrations/ifinder/profiles/{profile}'
    );
    expect(span.attributes['url.path']).toBe('/ihub/api/integrations/ifinder/profiles/{profile}');
    expect(span.attributes['url.full']).toBe(
      'https://ihub.example.com/ihub/api/integrations/ifinder/profiles/{profile}'
    );
    expect(span.name).toBe('GET /ihub/api/integrations/ifinder/profiles/{profile}');
    expect(span.attributes['http.route']).toBe('/api/integrations/ifinder/profiles/:profileId');
    expect(sentinelsIn(span)).toEqual([]);
  });

  test('when E8 lists the fields of "+ Add filter" (S14), then the profile id is {profile} and the route family stays readable', () => {
    const path = `/api/integrations/ifinder/profiles/${PROFILE}/fields`;
    const span = exported(SpanKind.SERVER, `GET ${path}`, {
      'http.target': `${path}?lang=de`,
      'url.path': path,
      'url.full': `https://ihub.example.com${path}?lang=de`,
      'http.route': '/api/integrations/ifinder/profiles/:profileId/fields'
    });
    expect(span.attributes['url.path']).toBe('/api/integrations/ifinder/profiles/{profile}/fields');
    expect(span.attributes['http.target']).toBe(
      '/api/integrations/ifinder/profiles/{profile}/fields'
    );
    expect(span.name).toBe('GET /api/integrations/ifinder/profiles/{profile}/fields');
    expect(sentinelsIn(span)).toEqual([]);
  });

  test('when E1 lists the profiles, then the path names no profile and is left as it is', () => {
    const span = exported(SpanKind.SERVER, 'GET /api/integrations/ifinder/profiles', {
      'http.target': '/api/integrations/ifinder/profiles?lang=de',
      'url.path': '/api/integrations/ifinder/profiles'
    });
    expect(span.attributes['url.path']).toBe('/api/integrations/ifinder/profiles');
    expect(span.name).toBe('GET /api/integrations/ifinder/profiles');
  });

  test('when E3 searches, then the path names no id and is left as it is (query and profile travel in the body)', () => {
    const span = exported(SpanKind.SERVER, 'POST /api/integrations/ifinder/documents/_search', {
      'http.target': '/api/integrations/ifinder/documents/_search',
      'url.path': '/api/integrations/ifinder/documents/_search',
      'http.route': '/api/integrations/ifinder/documents/_search'
    });
    expect(span.attributes['url.path']).toBe('/api/integrations/ifinder/documents/_search');
    expect(span.name).toBe('POST /api/integrations/ifinder/documents/_search');
  });

  test('when E4 lists the values of a facet, then the facet id is {facet} in the target, the path and the name', () => {
    const path = `/ihub/api/integrations/ifinder/facets/${FACET}/_search`;
    const span = exported(SpanKind.SERVER, `POST ${path}`, {
      'http.target': `${path}?x=1`,
      'url.path': path,
      'url.full': `https://ihub.example.com${path}`,
      'http.route': '/api/integrations/ifinder/facets/:facetId/_search'
    });
    const redacted = '/ihub/api/integrations/ifinder/facets/{facet}/_search';
    expect(span.attributes['http.target']).toBe(redacted);
    expect(span.attributes['url.path']).toBe(redacted);
    expect(span.attributes['url.full']).toBe(`https://ihub.example.com${redacted}`);
    expect(span.name).toBe(`POST ${redacted}`);
    expect(span.attributes['http.route']).toBe('/api/integrations/ifinder/facets/:facetId/_search');
    expect(sentinelsIn(span)).toEqual([]);
  });
});

describe('Given a CLIENT span of an iFinder call', () => {
  test('when it fetches a document, then the profile and the id are replaced', () => {
    const url = `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${PROFILE}/docs/${DOC}`;
    const span = exported(SpanKind.CLIENT, 'GET', { 'url.full': url, 'http.url': url });
    const expected =
      'https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/{profile}/docs/{id}';
    expect(span.attributes['url.full']).toBe(expected);
    expect(span.attributes['http.url']).toBe(expected);
    expect(sentinelsIn(span)).toEqual([]);
  });

  test('when it searches, then the profile is replaced and the route family stays readable', () => {
    const span = exported(SpanKind.CLIENT, 'POST', {
      'url.full': `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${PROFILE}/_search`
    });
    expect(span.attributes['url.full']).toBe(
      'https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/{profile}/_search'
    );
  });

  test('when the browser search (E3) pages with facets, then the profile is replaced and the query string is dropped', () => {
    const query =
      'size=20&from=20&return_fields=id&return_facets=sourceName.keyword&sort=modificationDate%3Adesc&query_logging=enable';
    const span = exported(SpanKind.CLIENT, 'POST', {
      'url.full': `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${PROFILE}/_search?${query}`
    });
    expect(span.attributes['url.full']).toBe(
      'https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/{profile}/_search'
    );
    expect(sentinelsIn(span)).toEqual([]);
  });

  test('when it lists the values of a facet (E4), then the profile and the facet are replaced and the query string is dropped', () => {
    const span = exported(SpanKind.CLIENT, 'POST', {
      'url.full': `https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/${PROFILE}/facets/${FACET}/_search?size=100&sort=count%3Adesc`
    });
    expect(span.attributes['url.full']).toBe(
      'https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/{profile}/facets/{facet}/_search'
    );
    expect(sentinelsIn(span)).toEqual([]);
  });

  test('when it lists the children of a folder (E4 getfacetentries, S4b), then the whole query string is dropped: the folder levels, the query, the filters and the Base64 profile id travel there', () => {
    const LEVEL = 'zq-span-level-5d21';
    const QUERY = 'zq-span-query-0b7c';
    const VALUE = 'zq-span-value-e3f8';
    const query = new URLSearchParams({
      action: 'getfacetentries',
      'searchprofile.applications': 'ifinder',
      profileId: Buffer.from(PROFILE).toString('base64'),
      sName: FACET,
      hierarchicalFacets: FACET,
      sPath: `Wiki\u001F${LEVEL}`,
      sSearchTerm: QUERY,
      appLanguage: 'de',
      sFilter0: `++creators.keyword|[${VALUE}]`
    }).toString();
    const url = `https://ifinder.example.com/internal-api/v2/search?${query}`;
    const span = exported(SpanKind.CLIENT, 'GET', {
      'url.full': url,
      'http.url': url,
      'http.target': `/internal-api/v2/search?${query}`,
      'url.query': query
    });
    expect(span.attributes['url.full']).toBe('https://ifinder.example.com/internal-api/v2/search');
    expect(span.attributes['http.url']).toBe('https://ifinder.example.com/internal-api/v2/search');
    expect(span.attributes['http.target']).toBe('/internal-api/v2/search');
    expect(span.attributes).not.toHaveProperty('url.query');
    const text = JSON.stringify({ name: span.name, ...span.attributes });
    for (const sentinel of [LEVEL, QUERY, VALUE, FACET, Buffer.from(PROFILE).toString('base64')]) {
      expect(text).not.toContain(sentinel);
    }
  });
});

// Security L2 (S4a review): express routes paths case-insensitively, so
// `/API/Integrations/IFINDER/Facets/<id>/_search` reaches E4 and must lose its
// id as the lower-case path does.
describe('Given a path in another case than the route', () => {
  test.each([
    [
      'the facets route (E4)',
      `/API/Integrations/IFINDER/Facets/${FACET}/_search`,
      '/API/Integrations/IFINDER/Facets/{facet}/_search'
    ],
    [
      'the profiles route (E2)',
      `/api/INTEGRATIONS/iFinder/Profiles/${PROFILE}`,
      '/api/INTEGRATIONS/iFinder/Profiles/{profile}'
    ],
    [
      'the files route',
      `/Api/Integrations/IFinder/FILES/${DOC}`,
      '/Api/Integrations/IFinder/FILES/{id}'
    ],
    [
      'the files content route',
      `/api/integrations/ifinder/Files/${DOC}/Content/${FILE_NAME}`,
      '/api/integrations/ifinder/Files/{id}/Content/{name}'
    ]
  ])(
    'when a SERVER span of %s carries it, then the id is replaced in the target, the path and the name',
    (_label, path, redacted) => {
      const span = exported(SpanKind.SERVER, `POST ${path}`, {
        'http.target': `${path}?x=1`,
        'url.path': path,
        'url.full': `https://ihub.example.com${path}`
      });
      expect(span.attributes['http.target']).toBe(redacted);
      expect(span.attributes['url.path']).toBe(redacted);
      expect(span.attributes['url.full']).toBe(`https://ihub.example.com${redacted}`);
      expect(span.name).toBe(`POST ${redacted}`);
      expect(sentinelsIn(span)).toEqual([]);
    }
  );

  test.each([
    [
      '/x/Search-Profiles/p/Facets/f.keyword/_search',
      '/x/Search-Profiles/{profile}/Facets/{facet}/_search'
    ],
    ['/x/SEARCH-PROFILES/p/DOCS/d', '/x/SEARCH-PROFILES/{profile}/DOCS/{id}'],
    ['/x/search-PROFILES/p/_search', '/x/search-PROFILES/{profile}/_search']
  ])('when an outbound iFinder path is %s, then it becomes %s', (input, output) => {
    expect(redactIdSegments(input)).toBe(output);
  });
});

describe('redactIdSegments', () => {
  test.each([
    ['/api/integrations/ifinder/files/doc-1', '/api/integrations/ifinder/files/{id}'],
    [
      '/api/integrations/ifinder/files/doc-1/content',
      '/api/integrations/ifinder/files/{id}/content'
    ],
    ['/x/search-profiles/p/docs/a%2Fb', '/x/search-profiles/{profile}/docs/{id}'],
    ['/api/integrations/ifinder/profiles/a%2Fb', '/api/integrations/ifinder/profiles/{profile}'],
    ['/api/integrations/ifinder/profiles', '/api/integrations/ifinder/profiles'],
    ['/api/integrations/ifinder/profiles?lang=de', '/api/integrations/ifinder/profiles?lang=de'],
    [
      '/api/integrations/ifinder/facets/a%2Fb/_search',
      '/api/integrations/ifinder/facets/{facet}/_search'
    ],
    [
      '/x/search-profiles/p/facets/f.keyword/_search',
      '/x/search-profiles/{profile}/facets/{facet}/_search'
    ],
    ['/api/integrations/other/facets/x/_search', '/api/integrations/other/facets/x/_search'],
    ['/api/apps/chat', '/api/apps/chat'],
    ['/api/projects/p1/items', '/api/projects/p1/items']
  ])('%s → %s', (input, output) => {
    expect(redactIdSegments(input)).toBe(output);
  });

  // RV2: the patterns run on every span; a `/docs/` that is not an iFinder
  // document path is not an id.
  test.each([
    '/api/docs/normal/swagger.json',
    'https://ihub.example.com/ihub/api/docs/admin/swagger.json',
    'https://www.example.com/docs/getting-started',
    '/x/docs/a%2Fb'
  ])(
    'Given %s, which is no iFinder document path, when the ids are redacted, then it is unchanged',
    path => {
      expect(redactIdSegments(path)).toBe(path);
    }
  );

  test('Given an iFinder document path, when the ids are redacted, then both the profile and the document id are replaced', () => {
    expect(
      redactIdSegments(
        'https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/board/docs/doc-9'
      )
    ).toBe(
      'https://ifinder.example.com/public-api/retrieval/api/v1/search-profiles/{profile}/docs/{id}'
    );
  });

  test('a value that is not a string is left as it is', () => {
    expect(redactIdSegments(42)).toBe(42);
    expect(redactIdSegments(undefined)).toBeUndefined();
  });
});

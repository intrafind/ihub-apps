// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { compileSearchFilters } from '../../../server/services/integrations/ifinder/filterCompiler.js';
import { teasersToSegments } from '../../../server/services/integrations/ifinder/hitView.js';
import { toErrorResponse } from '../../../server/utils/errorResponse.js';
import { readFilter } from '../../../server/tests/helpers/ifinderQueryReader.js';

/**
 * Injection into iFinder through the project browser's filters and snippets
 * (concept `concepts/ifinder-project-browser/`, security review threats T10,
 * T11 and T15, controls C15 and C16; slice S3a).
 *
 * An attacker controls every filter value, folder level and facet name the
 * browser sends, and an indexed document controls the teaser text iFinder
 * returns. The table below plants each vector and asserts what iFinder would
 * read: every value is exactly one literal phrase on a field of the search
 * profile (read back with the reader written from iFinder's query grammar,
 * `server/tests/helpers/ifinderQueryReader.js`), or the request is refused with
 * `400 VALIDATION_FAILED`, a pointer, and no echo of the planted text. Snippets
 * carry text only.
 *
 * The route that sends these filters to iFinder (E3, `POST
 * /api/integrations/ifinder/documents/_search`) arrives with slice S3b; until
 * then the table runs against the compiler and the snippet builder the route
 * will call. S3b adds the same table against the route and the iFinder stand-in
 * and asserts the request body iFinder receives.
 *
 * Add a vector: append a row to `VALUE_VECTORS`, `FACET_VECTORS` or
 * `TEASER_VECTORS`.
 */

/** The search profile's facets (E2 `facets[]`, kinds only). */
const PROFILE_FACETS = [
  { id: 'application.keyword', kind: 'terms' },
  { id: 'creators.keyword', kind: 'terms' },
  { id: 'navigationTree', kind: 'tree' },
  { id: 'modificationDate', kind: 'date' }
];
const PROFILE_FIELDS = PROFILE_FACETS.map(facet => facet.id);

/** A marker no message, pointer or detail may repeat. */
const CANARY = 'CANARY-7f3a';

/**
 * Values an attacker plants. `literal`: compiles to one phrase that matches
 * exactly this value. `refused`: cannot be a literal phrase.
 */
const VALUE_VECTORS = [
  ['quote break-out to match everything', `${CANARY}" OR *:* OR "x`, 'literal'],
  ['quote break-out with a backslash first', `${CANARY}\\" OR *:* OR \\"`, 'literal'],
  ['escaped quote written out as unicode', `${CANARY}\\u0022) OR (*:*`, 'literal'],
  ['trailing backslash eats the closing quote', `${CANARY}\\`, 'literal'],
  ['field syntax to another field', `${CANARY} OR title:secret`, 'literal'],
  ['group break-out', `${CANARY}") OR ("`, 'literal'],
  ['wildcard widening', `${CANARY}*`, 'literal'],
  ['match-all', '*:*', 'literal'],
  ['negation', `-${CANARY}`, 'literal'],
  ['German operator words', `${CANARY} ODER x UND NICHT y`, 'literal'],
  ['range syntax', `[* TO *] ${CANARY}`, 'literal'],
  ['regular expression', `/.*${CANARY}.*/`, 'literal'],
  ['IntraFind NEAR operator', `NEAR/3(${CANARY} x)`, 'literal'],
  ['serialized structured filter', `#structured-filter:v1#{"t":"${CANARY}"}`, 'literal'],
  ['folder separator adds a tree level', `${CANARY}\u001FSecret`, 'refused'],
  ['NUL truncation', `${CANARY}\u0000`, 'refused'],
  ['line break', `${CANARY}\nOR *:*`, 'refused'],
  ['right-to-left override hides the value', `\u202E${CANARY}`, 'refused'],
  ['zero-width space', `${CANARY}\u200B`, 'refused'],
  ['lone surrogate', `${CANARY}\uD800`, 'refused'],
  ['a Hangul filler hides the value', `${CANARY}\u3164`, 'refused'],
  ['a variation selector', `${CANARY}\uFE0F`, 'refused'],
  ['over-long value', `${CANARY}${'x'.repeat(600)}`, 'refused']
];

/** Facet names an attacker plants; none is in the profile, so each is refused. */
const FACET_VECTORS = [
  ['field syntax', '_id:*'],
  ['a group', 'a)OR(b'],
  ['whitespace', `${CANARY} OR x`],
  ['an operator word', 'OR'],
  ['an index field the profile does not offer', 'acl.allow']
];

/** Teaser HTML an indexed document could carry; the snippet must be text only. */
const TEASER_VECTORS = [
  ['script element', `<script>fetch("//canary.invalid/${CANARY}")</script>`],
  ['img onerror', `<img src=x onerror="fetch('//canary.invalid/${CANARY}')">`],
  ['svg onload', `<svg onload=alert(1)><em>${CANARY}</em></svg>`],
  ['javascript link', `<a href="javascript:alert(1)">${CANARY}</a>`],
  ['unclosed tag at the end', `${CANARY} <img src=x onerror=alert(1)`],
  ['attribute holding >', `<img alt="a>b" onerror=alert(1)>${CANARY}`],
  ['comment hiding markup', `<!--<script>alert(1)</script>-->${CANARY}`],
  ['nested and unclosed em', `<em><em>${CANARY}</em>`],
  ['iframe', `<iframe src="//canary.invalid/${CANARY}"></iframe>`],
  ['style', `<style>body{background:url(//canary.invalid/${CANARY})}</style>`],
  ['hidden characters and half a surrogate pair', `a\uFEFF\u3164\uD800<em>${CANARY}\u200F</em>`]
];

/** The refusal of a compile, as the client would receive it. */
function refusalOf(filters) {
  try {
    compileSearchFilters(filters, { facets: PROFILE_FACETS });
  } catch (error) {
    return toErrorResponse(error);
  }
  return null;
}

for (const [name, value, outcome] of VALUE_VECTORS) {
  test(`filter value: ${name} is ${outcome === 'literal' ? 'one literal phrase' : 'refused'}`, () => {
    for (const filter of [
      { facet: 'creators.keyword', values: ['Doe, Jane', value] },
      { facet: 'creators.keyword', values: [value], exclude: true },
      { facet: 'navigationTree', node: ['SharePoint', value] }
    ]) {
      if (outcome === 'literal') {
        const [compiled] = compileSearchFilters([filter], { facets: PROFILE_FACETS });
        const read = readFilter(compiled);
        const expected = filter.node ? [filter.node.join('\u001F')] : filter.values;
        expect(read.clauses.map(clause => clause.phrase)).toEqual(expected);
        expect(read.clauses.every(clause => PROFILE_FIELDS.includes(clause.field))).toBe(true);
      } else {
        const answer = refusalOf([filter]);
        expect(answer, 'the value was compiled, not refused').not.toBeNull();
        expect(answer.status).toBe(400);
        expect(answer.headers['Content-Type']).toBe('application/problem+json');
        expect(answer.body.code).toBe('VALIDATION_FAILED');
        expect(answer.body.errors[0].pointer).toMatch(/^\/filters\/0\/(values|node)\/\d+$/);
        expect(JSON.stringify(answer.body)).not.toContain(CANARY);
      }
    }
  });
}

for (const [name, facet] of FACET_VECTORS) {
  test(`facet name: ${name} is refused and never reaches the query`, () => {
    const answer = refusalOf([{ facet, values: ['x'] }]);
    expect(answer).not.toBeNull();
    expect(answer.status).toBe(400);
    expect(answer.body.errors[0].pointer).toBe('/filters/0/facet');
    expect(JSON.stringify(answer.body)).not.toContain(CANARY);
  });
}

test('facet name: a meta field the profile itself lists (_exists_) is refused and never reaches the query', () => {
  // `_exists_:"x"` would read the value as a field name (S3a security review L1).
  let answer = null;
  try {
    compileSearchFilters([{ facet: '_exists_', values: [CANARY] }], {
      facets: [...PROFILE_FACETS, { id: '_exists_', kind: 'terms' }]
    });
  } catch (error) {
    answer = toErrorResponse(error);
  }
  expect(answer, 'the meta field was compiled, not refused').not.toBeNull();
  expect(answer.body.errors[0]).toEqual(
    expect.objectContaining({ pointer: '/filters/0/facet', code: 'UNKNOWN_FACET' })
  );
  expect(JSON.stringify(answer.body)).not.toContain(CANARY);
});

for (const [name, html] of TEASER_VECTORS) {
  test(`snippet: ${name} becomes text segments`, () => {
    const snippets = teasersToSegments([{ 'hit.teaser.content': [html] }]);
    for (const segment of snippets.flat()) {
      expect(Object.keys(segment).sort()).toEqual(['match', 'text']);
      expect(segment.text).not.toMatch(/<\s*\/?\s*(script|img|svg|a|iframe|style|em)\b/i);
      expect(segment.text).not.toMatch(/on(error|load)\s*=|javascript:/i);
      expect(segment.text).not.toMatch(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u);
      expect(segment.text.isWellFormed()).toBe(true);
    }
  });
}

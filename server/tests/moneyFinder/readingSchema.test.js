// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One question to the reader, written in three places: the guide in words,
 * the shape of the answer, and the copy of both in the shipped workflow. A
 * change of one that misses another loses facts without an error.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MATCH_GUIDE } from '../../../shared/moneyFinder/match.js';
import { AGREEMENT_GUIDE, BILLING_GUIDE } from '../../../shared/moneyFinder/readingGuide.js';
import * as reading from '../../../shared/moneyFinder/readingSchema.js';
import { structuredCheck } from '../../services/workflow/v2/steps/modelStep.js';
import { shipped } from '../helpers/shippedStepsRun.js';

const { AGREEMENT_SCHEMA, BILLING_SCHEMA, MATCH_SCHEMA } = reading;

/** Every field name of a shape, at any depth. */
function fieldsOf(schema, found = new Set()) {
  for (const [name, inner] of Object.entries(schema.properties ?? {})) {
    found.add(name);
    fieldsOf(inner, found);
  }
  if (schema.items) fieldsOf(schema.items, found);
  return found;
}

describe('the shape of a reading', () => {
  for (const [name, guide, schema] of [
    ['agreements', AGREEMENT_GUIDE, AGREEMENT_SCHEMA],
    ['invoices', BILLING_GUIDE, BILLING_SCHEMA],
    ['matches', MATCH_GUIDE, MATCH_SCHEMA]
  ]) {
    it(`names every field the guide asks for (${name})`, () => {
      const fields = fieldsOf(schema);
      const json = guide.slice(guide.indexOf('Return JSON'));
      // Each `"name":`, and the names a group starts with: `{ "item", "sku", … }`.
      const asked = [
        ...[...json.matchAll(/(?:^|[{,]) ?"(\w+)":/gm)].map(match => match[1]),
        ...[...json.matchAll(/\{ ((?:"\w+",? ?)+)/g)].flatMap(match => match[1].match(/\w+/g))
      ];
      assert.ok(asked.length > 5);
      assert.deepEqual(
        [...new Set(asked)].filter(field => !fields.has(field)),
        []
      );
    });
  }

  it('takes every reading of the sample company', () => {
    const readings = JSON.parse(
      fs.readFileSync(new URL('./sample/readings.json', import.meta.url), 'utf8')
    );
    for (const { doc, title: _title, ...data } of readings) {
      const schema = ['invoice', 'credit_note'].includes(data.kind)
        ? BILLING_SCHEMA
        : AGREEMENT_SCHEMA;
      const verdict = structuredCheck(schema)(JSON.stringify(data));
      assert.ok(verdict.valid, `${doc}: ${JSON.stringify(verdict.errors)}`);
    }
  });
});

describe('the shipped workflow', () => {
  const step = id => shipped('money-finder').steps.find(entry => entry.id === id);

  it('asks what shared/moneyFinder asks', () => {
    for (const [id, name] of [
      ['read_contract', 'AGREEMENT'],
      ['read_invoice', 'BILLING'],
      ['match', 'MATCH']
    ]) {
      assert.equal(step(id).instructions, reading[`${name}_INSTRUCTIONS`], id);
      assert.deepEqual(step(id).schema, reading[`${name}_SCHEMA`], id);
    }
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCorpusIndex,
  collectHits,
  collectPassages,
  selectContent
} from '../sources/documentRetrieval.js';
import { focusesFromMessages, focusFromMessages } from '../services/knowledge/focusQuery.js';
import { createIndexCache, searchIndex } from '../services/knowledge/corpusSearch.js';

const filler = word =>
  Array.from({ length: 60 }, (_, i) => `${word} text number ${i} about nothing.`).join(' ');
const docs = [
  {
    id: 'a',
    name: 'A',
    text: `# Travel\n\n${filler('alpha')}\n\nThe hotel limit in Vienna is 140 euros.\n\n${filler('beta')}`
  },
  { id: 'b', name: 'B', text: `# Haltestellen\n\nDer größte Bahnhof für Personen liegt am Ring.` }
];
const index = buildCorpusIndex(docs);

test('returns the paragraphs around the match, not the whole section', () => {
  const [hit] = collectPassages(index, 'hotel limit Vienna', { limit: 1 });
  const [whole] = collectHits(index, 'hotel limit Vienna', { limit: 1 });
  assert.match(hit.text, /140 euros/);
  assert.equal(hit.sectionId, whole.sectionId);
  assert.ok(hit.chars < whole.chars);
});

test('names sections by the ids the model reads them with, in long sections too', () => {
  const paragraphs = word => Array.from({ length: 8 }, () => filler(word)).join('\n\n');
  const text = `# Travel\n\n${paragraphs('alpha')}\n\nThe hotel limit in Vienna is 140 euros.\n\n${paragraphs('beta')}`;
  const [hit] = collectPassages(
    buildCorpusIndex([{ id: 'long', name: 'L', text }]),
    'hotel limit Vienna',
    { limit: 1 }
  );
  assert.ok(hit.partCount > 1);
  assert.equal(hit.partial, true);
  const read = selectContent(text, { section: hit.sectionId, budgetChars: 8000 });
  assert.equal(read.retrieval.mode, 'section');
  assert.match(read.content, /140 euros/);
});

test('returns the same hits for the same corpus, however often and in whatever order it is asked', () => {
  const fresh = buildCorpusIndex(docs);
  collectPassages(fresh, 'Personenbahnhof');
  const ask = from => collectPassages(from, 'text number nothing', { context: ['Vienna'] });
  assert.deepEqual(ask(fresh), ask(index));
  assert.deepEqual(ask(index), ask(index));
});

test('stays within its limits and its documents', () => {
  const small = collectPassages(index, 'text number', { budgetChars: 100 });
  assert.ok(small.reduce((sum, hit) => sum + hit.chars, 0) <= 100);
  assert.deepEqual(collectPassages(index, 'hotel Vienna', { docIds: ['b'] }), []);
  assert.deepEqual(collectPassages(index, ''), []);
});

test('finds a compound by the words it is made of', () => {
  assert.equal(collectPassages(index, 'Personenbahnhof')[0]?.docId, 'b');
});

test('weighs earlier questions below the latest one, never assistant text', () => {
  const messages = [
    { role: 'user', content: 'hotel limit in Vienna' },
    { role: 'assistant', content: 'never part of the query' },
    { role: 'user', content: 'and how much?' }
  ];
  const focus = focusFromMessages(messages);
  assert.deepEqual(focus, { query: 'and how much?', context: ['hotel limit in Vienna'] });
  assert.match(collectPassages(index, focus.query, focus)[0].text, /140 euros/);
  assert.deepEqual(focusesFromMessages(messages), [
    { query: 'hotel limit in Vienna', context: [] },
    null,
    focus
  ]);
  assert.equal(focusFromMessages([{ role: 'user', content: [] }]), null);
});

test('searchIndex returns passages only when asked to', () => {
  const run = extra =>
    searchIndex(createIndexCache(), {
      key: 'p:1',
      docs,
      query: 'hotel limit Vienna',
      limit: 1,
      limits: { maxEntries: 2, maxChars: 1e6 },
      sections: true,
      ...extra
    }).hits[0];
  assert.ok(run({ passages: true }).sectionTokens < run({}).sectionTokens);
});

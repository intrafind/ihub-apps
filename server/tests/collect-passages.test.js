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

test('counts what joins neighbouring passages against the budget', () => {
  const paragraph = 'vienna '.repeat(108).trim();
  const long = buildCorpusIndex([
    { id: 'n', name: 'N', text: `# T\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}` }
  ]);
  const all = collectPassages(long, 'vienna');
  assert.equal(all.length, 1);
  const { length } = all[0].passages;
  assert.ok(length > 1);
  assert.equal(
    all[0].chars,
    collectPassages(long, 'vienna', { budgetChars: all[0].chars })[0].chars
  );
  const [less] = collectPassages(long, 'vienna', { budgetChars: all[0].chars - 1 });
  assert.equal(less.passages.length, length - 1);
  assert.ok(less.chars < all[0].chars);
});

test('brings a few row groups of a table with its column names', () => {
  const rows = Array.from(
    { length: 900 },
    (_, i) => `| TRA-${1000 + i} | hotel in Vienna | ${i * 7} | Team ${i % 9} | approved |`
  );
  const table = `## Trips\n\n| Trip | Purpose | Amount | Team | Status |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}`;
  const trips = buildCorpusIndex([
    { id: 'trips', name: 'Trips.xlsx', text: table },
    { id: 'policy', name: 'Policy', text: '# Policy\n\nA hotel in Vienna costs 140 euros at most.' }
  ]);
  const hits = collectPassages(trips, 'hotel in Vienna', { limit: 24, minRelativeScore: 0 });
  const ofTable = hits.filter(hit => hit.docId === 'trips');
  assert.equal(
    ofTable.reduce((sum, hit) => sum + hit.passages.length, 0),
    6
  );
  assert.ok(hits.some(hit => hit.docId === 'policy'));
  for (const hit of ofTable) {
    assert.match(hit.text, /^(?:## Trips\n\n)?\| Trip \| Purpose \| Amount/);
    assert.equal(hit.text.match(/\| Trip \|/g).length, 1);
    assert.equal(hit.chars, hit.text.length);
  }
  const [row] = collectPassages(trips, 'What is the amount of TRA-1777?');
  assert.match(row.text, /\| TRA-1777 \| hotel in Vienna \| 5439 \|/);
  const small = collectPassages(trips, 'hotel in Vienna', { budgetChars: 3000 });
  assert.ok(small.reduce((sum, hit) => sum + hit.chars, 0) <= 3000);
});

test('a second table keeps its own column names only', () => {
  const rows = (n, row) => Array.from({ length: n }, (_, i) => row(i)).join('\n');
  const staff = `| Employee | Salary |\n| --- | --- |\n${rows(50, i => `| Person ${i} | ${i * 10} |`)}`;
  const goods = `| Product | Weight |\n| --- | --- |\n${rows(30, i => `| TARGET${i} | ${i} kg |`)}`;
  const index = buildCorpusIndex([
    { id: 'both', name: 'Both', text: `## Lists\n\n${staff}\n\n${goods}` }
  ]);
  const [hit] = collectPassages(index, 'TARGET15', { limit: 1 });
  assert.match(hit.text, /TARGET15/);
  assert.match(hit.text, /\| Product \| Weight \|/);
  assert.doesNotMatch(hit.text, /\| Employee \|/);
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

test('reads every message of a long chat once', () => {
  let reads = 0;
  const messages = Array.from({ length: 400 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    get content() {
      reads += 1;
      return i % 40 ? `question ${i} about hotels` : '';
    }
  }));
  const focuses = focusesFromMessages(messages);
  assert.ok(reads < messages.length * 10, `${reads} reads`);
  assert.equal(focuses[1], null);
  assert.deepEqual(focuses[42], {
    query: 'question 42 about hotels',
    context: [38, 36, 34].map(i => `question ${i} about hotels`)
  });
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

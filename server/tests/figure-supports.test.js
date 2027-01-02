// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Links for an answer that names no source: `services/sources/figureSupports.js`. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { insertSupportMarkers } from '../../shared/sources/citations.js';
import {
  figuresOf,
  figureSupports,
  figureSupportsSeam,
  readPages
} from '../services/sources/figureSupports.js';

const keys = text => figuresOf(text).map(figure => figure.key);
const WAGE = 'https://wage.example/2027';
const OTHER = 'https://other.example/';

test('one date, amount or rate has one form, however it is written', () => {
  for (const date of [
    '2026-11-12',
    '12.11.2026',
    '12. 11. 2026',
    '12. November 2026',
    '12 November 2026',
    'November 12, 2026',
    'Nov 12 2026'
  ]) {
    assert.deepEqual(keys(`until ${date}.`), ['d:2026-11-12'], date);
  }
  assert.deepEqual(keys('8.850 Euro'), keys('8,850 euros'));
  assert.deepEqual(keys('14,60 14.60 1.460,50 1,460.50'), [
    'n:14.60',
    'n:14.60',
    'n:1460.50',
    'n:1460.50'
  ]);
  assert.deepEqual(keys('3.100.200 1.2,3.4'), ['n:3100200', 'v:1.2,3.4']);
  assert.deepEqual(keys('1460 1.460 3.51.6 3.5.16'), ['n:1460', 'n:1460', 'v:3.51.6', 'v:3.5.16']);
  assert.deepEqual(keys('19 %, 19%, 19 Prozent, 2,75 %'), ['p:19', 'p:19', 'p:19', 'p:2.75']);
});

test('years, small numbers and digits inside words are no figures', () => {
  assert.deepEqual(keys('In 2027 there are 3 rules for B2B and H200.'), []);
});

test('a passage is linked to the page that holds its figures near its words', () => {
  const pages = [
    { url: OTHER, text: 'Order number 1460 was shipped.' },
    { url: WAGE, text: 'Der gesetzliche Mindestlohn steigt am 1.1.2027 auf 14,60 Euro.' }
  ];
  const line = '- **Mindestlohn:** 14,60 Euro ab 1. Januar 2027';
  assert.deepEqual(figureSupports(`Die Werte:\n\n${line}\n`, pages), [
    { text: line, urls: [WAGE] }
  ]);
});

test('nothing is linked when a figure is missing, far away or stands among other words', () => {
  const answer = 'The minimum wage is 14.60 euros, the limit 633 euros.';
  const far = `minimum wage 14.60 ${'x '.repeat(600)} limit 633`;
  for (const text of ['minimum wage: 14.60 euros', far, 'Parts 1460 and 633']) {
    assert.deepEqual(figureSupports(answer, [{ url: WAGE, text }]), [], text.slice(0, 40));
  }
});

test('a table row gets its link in the cell of the figure, a repeated figure none', () => {
  const pages = [{ url: WAGE, text: 'Umsatzsteuer: Speisen 7 %, Getränke 19 %' }];
  const answer =
    '| Leistung | Satz | Hinweis |\n|---|---|---|\n| Speisen | **7 %** | ja |\n\nAlso Speisen: 7 %.';
  assert.deepEqual(figureSupports(answer, pages), [{ text: '| Speisen | **7 %**', urls: [WAGE] }]);
});

test('of two rows with the same figure, the one the page backs gets the link', () => {
  const pages = [{ url: WAGE, text: 'Pears cost 14.60 euros' }];
  const answer = '| Apples | 14.60 |\n| Pears | 14.60 |';
  const supports = figureSupports(answer, pages);
  assert.match(
    insertSupportMarkers(answer, supports),
    /Apples \| 14\.60 \|\n\| Pears \| 14\.60\S*\[1\]/
  );
});

test('code is left alone', () => {
  const pages = [{ url: WAGE, text: 'version 3.5.16 released' }];
  assert.deepEqual(figureSupports('```\nversion 3.5.16 released\n```', pages), []);
});

const search = {
  role: 'tool',
  content: JSON.stringify({
    results: [{ url: WAGE, title: 'Mindestlohn', description: '14,60 Euro', content: 'Text' }]
  })
};

test('readPages takes the results of a search and skips what is no structure', () => {
  assert.deepEqual(readPages([search, { role: 'tool', content: 'plain' }, { role: 'user' }]), [
    { url: WAGE, text: 'Mindestlohn\n14,60 Euro\nText' }
  ]);
});

test('the seam only steps in when the answer cites none of its sources', async () => {
  const run = async (content, sources) => {
    const added = [];
    const ctx = {
      iteration: 2,
      messages: [search],
      sources,
      addSources: async (frame, info) => void added.push([frame, info])
    };
    assert.equal(await figureSupportsSeam.onAnswer(ctx, { content }), null);
    return added;
  };
  const sources = { items: [{ id: 's1', url: WAGE }], queries: [], supports: [] };
  const answer = 'Der Mindestlohn ist 14,60 Euro.';
  assert.deepEqual(await run(answer, sources), [
    [{ items: [], supports: [{ text: answer, urls: [WAGE] }] }, { step: 2 }]
  ]);
  assert.deepEqual(await run(`${answer} [1](${WAGE})`, sources), []);
  assert.deepEqual(await run(answer, { ...sources, supports: [{ text: 'x', urls: [OTHER] }] }), []);
  // A page that is none of the answer's sources would be an ordinary link.
  assert.deepEqual(await run(answer, { ...sources, items: [{ id: 's2', url: OTHER }] }), []);
  assert.deepEqual(await run(answer, null), []);
});

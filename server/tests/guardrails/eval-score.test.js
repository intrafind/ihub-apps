// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scoring of guardrail evaluation runs (`shared/guardrails/evaluation/score.js`,
 * issue #4433 section 4.4): the golden files give exactly their hand-written
 * counts, not-covered kinds stay out of the overall numbers, the threshold
 * table and verdict sets count as documented, and the shipped sets are what
 * the generator builds, with reserved values only.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  matchFindings,
  matchOverlap,
  mergeFound,
  scoreRun,
  scoreVerdicts,
  thresholdTable,
  DEFAULT_THRESHOLDS
} from '../../../shared/guardrails/evaluation/score.js';
import { detectPatterns } from '../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS, EVAL_KINDS } from '../../../shared/guardrails/kinds.js';
import {
  renderShippedFiles,
  buildShippedSets,
  checkReservedEntry
} from '../../../scripts/guardrails/build-eval-sets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '../fixtures/guardrail-eval');
const shippedDir = path.join(here, '../../defaults/guardrail-eval');

function readJsonl(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

describe('golden findings', () => {
  for (const testCase of readJsonl(path.join(fixtures, 'golden-findings.jsonl'))) {
    it(testCase.name, () => {
      const result = matchFindings(testCase.expected, testCase.found, { text: testCase.text });
      assert.deepEqual(
        {
          right: result.right.length,
          missed: result.missed.length,
          invented: result.invented.length,
          wrongKind: result.wrongKind.length
        },
        testCase.want
      );
      const scored = scoreRun([
        { text: testCase.text, expected: testCase.expected, found: testCase.found }
      ]);
      assert.equal(scored.overall.right, testCase.want.right);
      assert.equal(scored.overall.missed, testCase.want.missed);
      assert.equal(scored.overall.invented, testCase.want.invented);
    });
  }
});

describe('golden verdicts', () => {
  for (const testCase of readJsonl(path.join(fixtures, 'golden-verdicts.jsonl'))) {
    it(testCase.name, () => {
      const result = scoreVerdicts(testCase.items);
      assert.equal(result.confusion.block.block, testCase.want.tp);
      assert.equal(result.confusion.allow.block, testCase.want.fp);
      assert.equal(result.confusion.block.allow, testCase.want.fn);
      assert.equal(result.errors, testCase.want.errors);
      assert.equal(result.precision, testCase.want.precision);
      assert.equal(result.recall, testCase.want.recall);
    });
  }
});

describe('scoring rules', () => {
  it('a match needs half of the longer span', () => {
    assert.equal(matchOverlap({ start: 0, end: 10 }, { start: 5, end: 15 }), 5);
    assert.equal(matchOverlap({ start: 0, end: 10 }, { start: 5, end: 16 }), 0);
    assert.equal(matchOverlap({ start: 0, end: 4 }, { start: 4, end: 8 }), 0);
  });

  it('merges found spans of one kind, keeps the highest score', () => {
    const text = 'Anna, Kowalski';
    const merged = mergeFound(
      [
        { start: 0, end: 4, kind: 'name', score: 0.6 },
        { start: 6, end: 14, kind: 'name', score: 0.9 },
        { start: 6, end: 14, kind: 'organisation' }
      ],
      text
    );
    assert.deepEqual(merged, [
      { start: 0, end: 14, kind: 'name', score: 0.9 },
      { start: 6, end: 14, kind: 'organisation' }
    ]);
  });

  it('kinds the detector cannot produce are "not covered" and left out of overall', () => {
    const text = 'Anna Kowalski, anna@example.com';
    const result = scoreRun(
      [
        {
          text,
          language: 'en',
          expected: [
            { start: 0, end: 13, kind: 'name' },
            { start: 15, end: 31, kind: 'email' }
          ],
          found: [{ start: 15, end: 31, kind: 'email' }]
        }
      ],
      { kinds: ['email'] }
    );
    assert.deepEqual(result.byKind.name, { covered: false, expected: 1 });
    assert.equal(result.byKind.email.recall, 1);
    assert.equal(result.overall.missed, 0);
    assert.equal(result.overall.recall, 1);
    assert.equal(result.byLanguage.en.recall, 1);
  });

  it('empty denominators give null, not 0 or 1', () => {
    const result = scoreRun([{ text: 'Hello', expected: [], found: [] }]);
    assert.equal(result.overall.precision, null);
    assert.equal(result.overall.recall, null);
    assert.equal(result.overall.charsCovered, null);
  });

  it('counts characters covered and texts that would leak', () => {
    const result = scoreRun([
      {
        text: 'IBAN DE89 3704 0044 0532 0130 00',
        expected: [{ start: 5, end: 32, kind: 'iban' }],
        // Covers 20 of 27 characters: matches, but would leak the rest.
        found: [{ start: 5, end: 25, kind: 'iban' }]
      },
      {
        text: 'mail anna@example.com',
        expected: [{ start: 5, end: 21, kind: 'email' }],
        found: [{ start: 5, end: 21, kind: 'email' }]
      }
    ]);
    assert.equal(result.overall.right, 2);
    assert.equal(result.overall.textsLeaking, 1);
    assert.equal(result.overall.charsCovered, (20 + 16) / (27 + 16));
  });

  it('counts for masking only the characters found, of any kind', () => {
    // Split name: the merge makes it match, but the space between stays unmasked.
    const split = scoreRun([
      {
        text: 'Herr Anna Schmidt',
        expected: [{ start: 5, end: 17, kind: 'name' }],
        found: [
          { start: 5, end: 9, kind: 'name' },
          { start: 10, end: 17, kind: 'name' }
        ]
      }
    ]);
    assert.equal(split.overall.right, 1);
    assert.equal(split.overall.charsCovered, 11 / 12);
    assert.equal(split.overall.textsLeaking, 1);
    // Wrong kind: penalised as missed and invented, but the text is masked.
    const wrongKind = scoreRun([
      {
        text: 'Muster GmbH',
        expected: [{ start: 0, end: 11, kind: 'organisation' }],
        found: [{ start: 0, end: 11, kind: 'name' }]
      }
    ]);
    assert.equal(wrongKind.overall.wrongKind, 1);
    assert.equal(wrongKind.overall.charsCovered, 1);
    assert.equal(wrongKind.overall.textsLeaking, 0);
  });

  it('flags kinds with few examples', () => {
    const result = scoreRun([
      { text: 'x', expected: [{ start: 0, end: 1, kind: 'email' }], found: [] }
    ]);
    assert.equal(result.byKind.email.few, true);
  });

  it('builds the threshold table from scores', () => {
    // Words between the names, so the found names are not merged.
    const text = 'aaaa x bbbb x cccc x dddd';
    const items = [
      {
        text,
        expected: [
          { start: 0, end: 4, kind: 'name' },
          { start: 7, end: 11, kind: 'name' },
          { start: 14, end: 18, kind: 'name' }
        ],
        found: [
          { start: 0, end: 4, kind: 'name', score: 0.55 },
          { start: 7, end: 11, kind: 'name', score: 0.75 },
          { start: 14, end: 18, kind: 'name', score: 0.95 },
          { start: 21, end: 25, kind: 'organisation', score: 0.65 }
        ]
      }
    ];
    const table = thresholdTable(items);
    assert.deepEqual(
      table.map(row => row.threshold),
      [...DEFAULT_THRESHOLDS]
    );
    assert.deepEqual(table[0], { threshold: 0.5, precision: 0.75, recall: 1 });
    assert.deepEqual(table[1], { threshold: 0.6, precision: 2 / 3, recall: 2 / 3 });
    assert.deepEqual(table[2], { threshold: 0.7, precision: 1, recall: 2 / 3 });
    assert.deepEqual(table[3], { threshold: 0.8, precision: 1, recall: 1 / 3 });
    assert.equal(thresholdTable([{ text, expected: [], found: [] }]), null);
  });

  it('leaves kinds the detector cannot find out of the threshold table', () => {
    const items = [
      {
        text: 'Anna and Otto at Acme',
        expected: [{ start: 0, end: 4, kind: 'name' }],
        found: [
          { start: 0, end: 4, kind: 'name', score: 0.9 },
          { start: 17, end: 21, kind: 'organisation', score: 0.9 }
        ]
      }
    ];
    // With every kind the organisation counts as invented; with names only it does not.
    assert.deepEqual(thresholdTable(items, [0.5])[0].precision, 0.5);
    assert.deepEqual(thresholdTable(items, [0.5], { kinds: ['name'] }), [
      { threshold: 0.5, precision: 1, recall: 1 }
    ]);
  });

  it('builds the threshold table for verdicts', () => {
    const table = thresholdTable(
      [
        { expect: 'block', got: 'block', score: 0.95 },
        { expect: 'block', got: 'block', score: 0.55 },
        { expect: 'allow', got: 'block', score: 0.65 }
      ],
      [0.5, 0.7],
      { type: 'verdicts' }
    );
    assert.deepEqual(table, [
      { threshold: 0.5, precision: 2 / 3, recall: 1 },
      { threshold: 0.7, precision: 1, recall: 0.5 }
    ]);
  });
});

describe('properties', () => {
  const sets = buildShippedSets();

  it('a set scored against itself is 1', () => {
    for (const [language, entries] of Object.entries(sets)) {
      const result = scoreRun(
        entries.map(entry => ({
          text: entry.text,
          language,
          expected: entry.expect,
          found: entry.expect
        }))
      );
      assert.equal(result.overall.precision, 1, language);
      assert.equal(result.overall.recall, 1, language);
      assert.equal(result.overall.charsCovered, 1, language);
    }
  });

  it('every number is between 0 and 1', () => {
    for (const [language, entries] of Object.entries(sets)) {
      const result = scoreRun(
        entries.map(entry => ({
          text: entry.text,
          language,
          expected: entry.expect,
          found: detectPatterns(entry.text, [{ type: 'builtin', patterns: [...BUILTIN_KINDS] }])
            .findings
        })),
        { kinds: [...BUILTIN_KINDS] }
      );
      const numbers = [result.overall, ...Object.values(result.byKind)].flatMap(row =>
        [row.precision, row.recall].filter(value => typeof value === 'number')
      );
      assert.ok(numbers.length > 0);
      for (const value of numbers) assert.ok(value >= 0 && value <= 1, `${language}: ${value}`);
    }
  });
});

describe('shipped sets', () => {
  it('are exactly what the generator builds', () => {
    for (const [name, body] of Object.entries(renderShippedFiles())) {
      assert.equal(readFileSync(path.join(shippedDir, name), 'utf8'), body, name);
    }
  });

  it('hold only reserved values, known kinds and offsets that fit the text', () => {
    for (const [language, entries] of Object.entries(buildShippedSets())) {
      assert.ok(entries.length >= 100, language);
      for (const entry of entries) {
        assert.deepEqual(checkReservedEntry(entry, language), [], entry.id);
        assert.equal(entry.text, entry.text.normalize('NFC'));
        for (const span of entry.expect) {
          assert.ok(EVAL_KINDS.includes(span.kind), span.kind);
          assert.ok(span.start >= 0 && span.end <= entry.text.length && span.end > span.start);
        }
      }
    }
  });

  it('the reserved value check catches a value from outside the ranges', () => {
    const text = 'Mail an anna@gmail.com';
    const problems = checkReservedEntry(
      { id: 'x', text, expect: [{ start: 8, end: 22, kind: 'email' }] },
      'de'
    );
    assert.equal(problems.length, 1);
  });

  it('the built-in patterns score as expected on the German set', () => {
    const entries = buildShippedSets().de;
    const start = performance.now();
    const result = scoreRun(
      entries.map(entry => ({
        text: entry.text,
        language: 'de',
        expected: entry.expect,
        found: detectPatterns(entry.text, [{ type: 'builtin', patterns: [...BUILTIN_KINDS] }])
          .findings
      })),
      { kinds: [...BUILTIN_KINDS] }
    );
    assert.ok(performance.now() - start < 2000);
    assert.equal(result.overall.recall, 1);
    assert.deepEqual(result.byKind.name, { covered: false, expected: result.byKind.name.expected });
  });
});

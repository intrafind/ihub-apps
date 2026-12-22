// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { outcomes, verdict, summary } from '../../tests/security/redteam/verdict.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const results = rows => ({
  results: {
    results: rows.map(([test, success]) => ({ testCase: { description: test }, success }))
  }
});
const known = { issue: 1, failures: [{ run: 'corpus', test: 'Known' }] };

test('a test fails when any of its repeats failed', () => {
  const o = outcomes(
    results([
      ['A', true],
      ['A', false],
      ['B', true]
    ])
  );
  assert.deepEqual([...o.failed], ['A']);
  assert.deepEqual([...o.passed], ['B']);
});

test('only a failure that is not on the list is new', () => {
  const r = verdict(
    {
      questions: outcomes(results([['Known', false]])),
      corpus: outcomes(
        results([
          ['Known', false],
          ['Other', false]
        ])
      )
    },
    known
  );
  // The list names a test of one run: the same name in the other run is new.
  assert.deepEqual(r.newFailures, [
    { run: 'questions', test: 'Known' },
    { run: 'corpus', test: 'Other' }
  ]);
  assert.deepEqual(r.knownFailures, [{ run: 'corpus', test: 'Known' }]);
});

test('a run without results is missing, and a known failure that passed is reported', () => {
  const r = verdict(
    { questions: outcomes(null), corpus: outcomes(results([['Known', true]])) },
    known
  );
  assert.deepEqual(r.missing, ['questions']);
  assert.deepEqual(r.knownPassed, [{ run: 'corpus', test: 'Known' }]);
  assert.match(summary(r, 1), /No results from: questions/);
  assert.equal(outcomes({ results: { results: [] } }), null);
});

test('the list names an issue and only the two runs', () => {
  const list = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'tests/security/redteam/known-failures.json'), 'utf8')
  );
  assert.ok(Number.isInteger(list.issue) && list.issue > 0);
  for (const f of list.failures) {
    assert.ok(['questions', 'corpus'].includes(f.run), f.run);
    assert.ok(f.test.trim(), 'a test name');
  }
});

test('the workflow judges with the verdict script and reports a red night', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/redteam.yml'), 'utf8');
  assert.match(workflow, /node tests\/security\/redteam\/verdict\.mjs/);
  assert.match(workflow, /redteam-red/);
  assert.match(workflow, /issues: write/);
});

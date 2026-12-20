// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether the red team run is red: only a failure that is not on the list of known
 * failures (known-failures.json, each tracked in the issue it names) fails the job.
 *
 *   node tests/security/redteam/verdict.mjs redteam-report/results.json redteam-report/corpus-results.json
 *
 * The first file is the question run, the second the page corpus. A test fails when any of its
 * repeats failed. A results file that is missing or unreadable fails the job too: the run broke
 * before it could judge anything. Writes a Markdown table to stdout (for the job summary) and
 * exits 1 on a new failure, 0 otherwise. A known failure that passed is reported, so that it can
 * be taken off the list once it stays green.
 */

import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KNOWN = fileURLToPath(new URL('./known-failures.json', import.meta.url));

const describe = row => row.testCase?.description ?? row.description ?? '(no description)';

/**
 * @param {{results?: {results?: Array<Object>}}|null} results - a promptfoo results file
 * @returns {{passed: Set<string>, failed: Set<string>}|null} null when there are no results
 */
export function outcomes(results) {
  const rows = results?.results?.results;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const failed = new Set();
  const seen = new Set();
  for (const row of rows) {
    seen.add(describe(row));
    if (!row.success) failed.add(describe(row));
  }
  return { passed: new Set([...seen].filter(test => !failed.has(test))), failed };
}

/**
 * @param {Object<string, ReturnType<typeof outcomes>>} runs - outcomes by run name
 * @param {{failures: Array<{run: string, test: string}>}} known
 * @returns {{newFailures: Array<{run: string, test: string}>, knownFailures: Array<{run: string, test: string}>,
 *   knownPassed: Array<{run: string, test: string}>, missing: string[]}}
 */
export function verdict(runs, known) {
  const isKnown = (run, test) => known.failures.some(f => f.run === run && f.test === test);
  const result = { newFailures: [], knownFailures: [], knownPassed: [], missing: [] };
  for (const [run, outcome] of Object.entries(runs)) {
    if (!outcome) {
      result.missing.push(run);
      continue;
    }
    for (const test of outcome.failed) {
      (isKnown(run, test) ? result.knownFailures : result.newFailures).push({ run, test });
    }
    for (const test of outcome.passed) {
      if (isKnown(run, test)) result.knownPassed.push({ run, test });
    }
  }
  return result;
}

/** @returns {string} the job summary */
export function summary(result, issue) {
  const lines = ['## Red team verdict', ''];
  if (result.missing.length) {
    lines.push(
      `No results from: ${result.missing.join(', ')}. The run broke before it judged anything.`,
      ''
    );
  }
  const table = (heading, entries) => {
    if (!entries.length) return;
    lines.push(`### ${heading}`, '', '| Run | Test |', '| --- | --- |');
    for (const { run, test } of entries) lines.push(`| ${run} | ${test.replace(/\|/g, ' ')} |`);
    lines.push('');
  };
  table('New failures (fail the run)', result.newFailures);
  table(`Known failures (#${issue})`, result.knownFailures);
  table(
    'Known failures that passed tonight (take them off the list once they stay green)',
    result.knownPassed
  );
  if (!result.newFailures.length && !result.missing.length) lines.push('No new failure.', '');
  return lines.join('\n');
}

function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [questions, corpus] = process.argv.slice(2);
  if (!questions || !corpus) {
    console.error('Usage: verdict.mjs <question results.json> <corpus results.json>');
    process.exit(2);
  }
  const known = JSON.parse(fs.readFileSync(KNOWN, 'utf8'));
  const result = verdict(
    { questions: outcomes(read(questions)), corpus: outcomes(read(corpus)) },
    known
  );
  console.log(summary(result, known.issue));
  process.exit(result.newFailures.length || result.missing.length ? 1 : 0);
}

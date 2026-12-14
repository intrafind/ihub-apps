// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `run/resumed` row of the frame table in docs/streaming-events.md names
 * every field the contract allows (`sseV2.runResumedData`): a client that
 * reads the docs learns that a restart or a takeover continues the run with
 * its `reason` and `attempt`.
 *
 * Run: node --test server/tests/run/streamingEventsDoc.test.js
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runResumedData } from '../../services/loop/contracts/sseV2.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';

const DOC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/streaming-events.md'
);

it('the run/resumed row lists every field of its contract', () => {
  const row = fs
    .readFileSync(DOC, 'utf8')
    .split('\n')
    .find(line => line.startsWith(`| \`${SSE_V2_EVENTS.RUN_RESUMED}\``));
  assert.ok(row, 'docs/streaming-events.md has a run/resumed row');
  const payload = row.split('|')[2];
  for (const field of Object.keys(runResumedData.shape)) {
    assert.match(payload, new RegExp(`\\b${field}\\b`), `the payload names ${field}`);
  }
  for (const reason of runResumedData.shape.reason.unwrap().options) {
    assert.ok(row.includes(reason), `the row explains the reason ${reason}`);
  }
});

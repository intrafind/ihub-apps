// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V298: the reviewer of "Checked task" and "Planned research" asks
 * for its verdict as text, not "with `verdict`" (which Qwen3.6 called as a
 * tool). An admin's own wording stays; the defaults carry the new sentence.
 *
 * Run: node --test server/tests/migration-v298.test.js
 */
import fs from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { up, OLD_SENTENCE, NEW_SENTENCE } from '../migrations/V298__reviewer_verdict_not_a_tool.js';

function memoryCtx(files) {
  return {
    files,
    fileExists: async rel => rel in files,
    readJson: async rel => structuredClone(files[rel]),
    writeJson: async (rel, data) => {
      files[rel] = data;
    },
    log() {}
  };
}

const review = system => ({ steps: [{ id: 'work' }, { id: 'review', system }] });

describe('V298 reviewer verdict sentence', () => {
  it('rewords the shipped sentence and leaves an edited one alone', async () => {
    const ctx = memoryCtx({
      'workflows/checked-task.json': review(`Try to break it. ${OLD_SENTENCE} one instruction.`),
      'workflows/claude-style-agent-phased.json': review('My own reviewer text.')
    });
    await up(ctx);
    assert.equal(
      ctx.files['workflows/checked-task.json'].steps[1].system,
      `Try to break it. ${NEW_SENTENCE} one instruction.`
    );
    assert.equal(
      ctx.files['workflows/claude-style-agent-phased.json'].steps[1].system,
      'My own reviewer text.'
    );
    await up(ctx);
    assert.match(ctx.files['workflows/checked-task.json'].steps[1].system, /written as text/);
  });

  it('runs without the workflows', async () => {
    await up(memoryCtx({}));
  });

  it('the defaults already carry the new sentence', () => {
    for (const id of ['claude-style-agent', 'claude-style-agent-phased']) {
      const text = fs.readFileSync(
        new URL(`../defaults/workflows/${id}.json`, import.meta.url),
        'utf8'
      );
      assert.ok(!text.includes('Answer with `verdict`'), id);
      assert.ok(text.includes('written as text'), id);
    }
  });
});

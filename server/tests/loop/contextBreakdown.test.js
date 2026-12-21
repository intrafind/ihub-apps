// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What fills the context window (#4486): the server splits the figure it
 * reports into instructions, tool definitions, conversation and this turn's
 * tool results; the parts always add up to the figure, and the figure stored
 * with an answer leaves the tool results out (the next turn does not resend them).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contextBreakdown,
  createContextTracker,
  scaleBreakdown
} from '../../services/loop/contextTracker.js';
import { contextUsageData } from '../../services/loop/contracts/sseV2.js';

const TOOLS = [
  {
    id: 'webSearch',
    description: 'Search the web for current information about a topic',
    parameters: { type: 'object', properties: { query: { type: 'string' } } }
  }
];
const MESSAGES = [
  { role: 'system', content: 'You are a careful research assistant. '.repeat(40) },
  { role: 'user', content: 'What changed in the last release?' },
  {
    role: 'assistant',
    content: '',
    tool_calls: [{ id: 'c1', function: { name: 'webSearch', arguments: '{"query":"release"}' } }]
  },
  { role: 'tool', tool_call_id: 'c1', content: 'Result text '.repeat(200) }
];
const sum = parts => Object.values(parts).reduce((a, b) => a + b, 0);

test('the parts add up to the reported figure, each where it belongs', () => {
  const parts = contextBreakdown({ messages: MESSAGES, tools: TOOLS, inputTokens: 1000 });
  assert.equal(sum(parts), 1000);
  assert.ok(parts.instructions > 0);
  assert.ok(parts.tools > 0);
  assert.ok(parts.conversation > 0);
  // The page the search returned is the largest part here.
  assert.ok(parts.toolResults > parts.conversation);
  assert.equal(
    contextUsageData.safeParse({ contextWindow: 8000, inputTokens: 1000, breakdown: parts })
      .success,
    true
  );
});

test('scaling keeps whole numbers and settles rounding on the largest part', () => {
  const parts = scaleBreakdown({ instructions: 1, tools: 1, conversation: 1, toolResults: 0 }, 100);
  assert.equal(sum(parts), 100);
  assert.ok(Object.values(parts).every(Number.isInteger));
  assert.equal(
    scaleBreakdown({ instructions: 0, tools: 0, conversation: 0, toolResults: 0 }, 10),
    null
  );
  assert.equal(
    scaleBreakdown({ instructions: 5, tools: 0, conversation: 0, toolResults: 0 }, 0),
    null
  );
});

test('the live figure carries the split; the stored one drops this turn’s tool results', () => {
  const tracker = createContextTracker({ id: 'm', contextWindow: 32000, maxOutputTokens: 2000 });
  const live = tracker.withBreakdown(tracker.estimate(MESSAGES), MESSAGES, TOOLS);
  assert.equal(sum(live.breakdown), live.inputTokens);
  assert.ok(live.breakdown.toolResults > 0);

  const stored = tracker.replay('The release added a review step.');
  assert.equal(sum(stored.breakdown), stored.inputTokens);
  assert.equal(stored.breakdown.toolResults, 0);
  assert.ok(stored.breakdown.tools > 0, 'the tools are offered again next turn');
});

test('no figure, no split', () => {
  const tracker = createContextTracker({ id: 'm', contextWindow: 0 });
  assert.equal(tracker.withBreakdown(null, MESSAGES, TOOLS), null);
});

test('a very long history is weighed by length, not tokenized in full', () => {
  const big = 'word '.repeat(80_000); // 400 KB, past the full-count bound
  const messages = [
    { role: 'system', content: 'You help.' },
    { role: 'user', content: big },
    { role: 'assistant', content: big },
    { role: 'user', content: 'and now?' }
  ];
  const started = Date.now();
  const split = contextBreakdown({ messages, tools: [], inputTokens: 200_000 });
  assert.equal(sum(split), 200_000);
  assert.ok(split.conversation > split.instructions);
  assert.ok(Date.now() - started < 2000);
});

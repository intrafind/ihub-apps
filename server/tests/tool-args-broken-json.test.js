// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool arguments a model writes as broken JSON (k3s01, Qwen3.6 on vLLM with
 * thinking on: `plan_set`'s steps as a string with the last `]` left out),
 * and the duplicated answers a planned step read.
 *
 * Run: node --test server/tests/tool-args-broken-json.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { convertGenericToolsToVLLM, isGrammarSafe } from '../adapters/toolCalling/VLLMConverter.js';
import { brokenJsonArguments } from '../services/loop/toolArgs.js';
import { withoutTranscribed } from '../services/workflow/v2/steps/AgentStep.js';

const withProp = a => ({ type: 'object', properties: { a }, $defs: { x: { type: 'string' } } });

describe('vLLM strict tools', () => {
  it('leave out schemas the grammar engine cannot compile', () => {
    // Each of these made vLLM 0.34 answer 400 "Invalid structural tag specification".
    for (const a of [
      { type: 'string', pattern: '^(?!foo).*$' },
      { type: 'string', pattern: '\\bab' },
      { type: 'string', pattern: '^\\p{L}+$' },
      { type: 'string', pattern: '^(a)\\1$' },
      { type: 'object', patternProperties: { '(?=x)': {} } },
      { $ref: '#/$defs/nope' }
    ]) {
      assert.equal(isGrammarSafe(withProp(a)), false, JSON.stringify(a));
    }
    for (const a of [
      { type: 'string', pattern: '^(?:ab)+$' },
      { $ref: '#/$defs/x' },
      { type: 'object' },
      { type: ['string', 'boolean'] }
    ]) {
      assert.equal(isGrammarSafe(withProp(a)), true, JSON.stringify(a));
    }
  });

  it('send strict for a safe schema, and let a tool decide for itself', () => {
    const tool = (extra = {}, a = { type: 'array', items: { type: 'object' } }) => ({
      id: 't',
      description: 'x',
      parameters: withProp(a),
      ...extra
    });
    const strictOf = t => convertGenericToolsToVLLM([t])[0].function.strict;
    assert.equal(strictOf(tool()), true);
    assert.equal(strictOf(tool({}, { type: 'string', pattern: '\\bx' })), undefined);
    assert.equal(strictOf(tool({ strict: false })), undefined);
    assert.equal(strictOf(tool({ strict: true }, { type: 'string', pattern: '\\bx' })), true);
  });
});

describe('brokenJsonArguments', () => {
  const toolDef = {
    parameters: {
      type: 'object',
      properties: {
        steps: { type: 'array' },
        with: { type: 'object' },
        either: { type: ['array', 'string'] },
        title: { type: 'string' }
      }
    }
  };

  it('names a list or object sent as broken text, with the JSON error', () => {
    const steps = JSON.stringify([{ id: 'one' }]).slice(0, -1);
    const errors = brokenJsonArguments({ steps, with: '{"a":1}}', title: '[' }, toolDef);
    assert.deepEqual(
      errors.map(e => e.pointer),
      ['/steps', '/with']
    );
    assert.match(errors[0].message, /^Expected a list, but it came as text with broken JSON: /);
    assert.match(errors[1].message, /^Expected an object/);
  });

  it('leave valid JSON in a string, real values and text a schema allows alone', () => {
    assert.deepEqual(
      brokenJsonArguments({ steps: '[1]', with: { a: 1 }, either: '[', title: '[' }, toolDef),
      []
    );
    assert.deepEqual(brokenJsonArguments({ steps: '[' }, null), []);
  });
});

describe('withoutTranscribed', () => {
  // s1 ran on its own; step_3 is part of the run's conversation, so s2 has its
  // answer in the transcript already.
  const definition = {
    steps: [
      { id: 'start', kind: 'start' },
      { id: 's1', kind: 'agent-step', freshContext: true },
      { id: 'step_3', kind: 'agent-step' },
      { id: 's2', kind: 'agent-step' }
    ]
  };
  const scope = {
    steps: { s1: { output: { text: 'who' } }, step_3: { output: { text: 'more' } } }
  };

  it('drop the answer of an earlier step of the conversation, keep the others', () => {
    const values = { s1: 'who', step_3: 'more', currentPlan: {} };
    assert.deepEqual(withoutTranscribed(values, definition, scope, definition.steps[3]), {
      s1: 'who',
      currentPlan: {}
    });
  });
});

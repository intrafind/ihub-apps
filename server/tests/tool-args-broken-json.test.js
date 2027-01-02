// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool arguments a model writes as broken JSON (k3s01, Qwen3.6 on vLLM with
 * thinking on: `plan_set`'s steps as a string with the last `]` left out),
 * and the duplicated answers a planned step read.
 *
 * Run: node --test server/tests/tool-args-broken-json.test.js
 */
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  convertGenericToolsToVLLM,
  isGrammarSafe,
  losesParameters
} from '../adapters/toolCalling/VLLMConverter.js';
import { brokenJsonArguments } from '../services/loop/toolArgs.js';
import { transcriptOf } from '../services/workflow/v2/steps/AgentStep.js';
import { stepMessageText } from '../services/run/assemble/fromStep.js';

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

describe('vLLM strict tools and optional parameters', () => {
  const object = (properties, required = []) => ({ type: 'object', properties, required });
  const text = { type: 'string' };

  it('is not strict where the order of the grammar can lose a parameter', () => {
    assert.equal(losesParameters(object({ sql: text, fileIds: text })), true);
    assert.equal(losesParameters(object({ focus: text, url: text }, ['url'])), true);
    // Also deeper: the entries of a list.
    const items = object({ title: text, tools: text, uses: text }, ['title']);
    assert.equal(losesParameters(object({ steps: { type: 'array', items } }, ['steps'])), true);
    const [tool] = convertGenericToolsToVLLM([
      { id: 'query', description: 'x', parameters: object({ sql: text, fileIds: text }) }
    ]);
    assert.equal(tool.function.strict, undefined);
  });

  it('plan_set stays strict: its nested steps break without it', () => {
    const file = new URL('../defaults/tools/plan_set.json', import.meta.url);
    const [tool] = convertGenericToolsToVLLM([JSON.parse(readFileSync(file, 'utf8'))]);
    assert.equal(tool.function.strict, true);
  });

  it('stays strict where nothing can be lost', () => {
    assert.equal(losesParameters(object({ url: text, focus: text }, ['url'])), false);
    assert.equal(losesParameters(object({ a: text, b: text }, ['a', 'b'])), false);
    assert.equal(losesParameters(object({})), false);
    // A parameter that is called `properties` or `required`.
    const described = { type: 'string', description: 'What it is' };
    assert.equal(
      losesParameters(object({ required: text, properties: described }, ['required'])),
      false
    );
    // Further down it still counts.
    const list = { type: 'array', items: object({ a: text, b: text }) };
    assert.equal(losesParameters(object({ list }, ['list'])), true);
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

describe('an answer a planned step reads as a value', () => {
  const definition = {
    steps: [
      { id: 'start', kind: 'start' },
      { id: 'research', kind: 'agent-step', instructions: 'Research.' },
      { id: 'other', kind: 'agent-step', instructions: 'Other.' },
      { id: 'report', kind: 'agent-step' }
    ]
  };
  const long = `${'x'.repeat(3000)} MARKER`;
  const scope = {
    steps: { research: { output: { text: long } }, other: { output: { text: 'o' } } }
  };

  it('is sent once, as the value; the transcript points to it', () => {
    const transcript = transcriptOf(definition, scope, definition.steps[3], {
      given: ['research']
    });
    assert.match(transcript[0].text, /given in full below as «research»/);
    assert.equal(transcript[1].text, 'o');
    // without `given` (a workflow that is not a plan) the transcript is unchanged
    assert.equal(transcriptOf(definition, scope, definition.steps[3])[0].text, long);
  });

  it('keeps its template binding and its full text', () => {
    const text = stepMessageText(
      {
        instructions: '{{#if research}}Write a report from {{research}}.{{/if}}',
        values: { research: long }
      },
      'D'
    );
    assert.match(text, /Write a report from «research»\./);
    assert.match(text, /MARKER/);
  });
});

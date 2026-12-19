// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Cross-converter tool-schema sanitization tests.
 *
 * Each tool-calling converter owns its own `sanitizeSchema()`, all built on the
 * shared `cloneAndWalkSchema()` helper. These tests lock in the two things that
 * must hold for every converter:
 *
 * 1. The `properties`-container guard: a tool parameter literally NAMED after a
 *    schema keyword (`title`, `format`, `additionalProperties`, ...) must never
 *    be deleted, or `required` ends up pointing at a property that no longer
 *    exists and the provider rejects the whole request.
 * 2. The input schema is never mutated in place — callers reuse tool definitions
 *    across requests and providers.
 *
 * Provider-specific keyword stripping is asserted per converter below.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import * as OpenAIConverter from '../adapters/toolCalling/OpenAIConverter.js';
import * as OpenAIResponsesConverter from '../adapters/toolCalling/OpenAIResponsesConverter.js';
import * as AnthropicConverter from '../adapters/toolCalling/AnthropicConverter.js';
import * as MistralConverter from '../adapters/toolCalling/MistralConverter.js';
import * as GoogleConverter from '../adapters/toolCalling/GoogleConverter.js';
import * as VLLMConverter from '../adapters/toolCalling/VLLMConverter.js';
import { convertGenericToolsToBedrock } from '../adapters/toolCalling/BedrockConverter.js';

/** Every converter that exports its own `sanitizeSchema`. */
const CONVERTERS = [
  ['openai', OpenAIConverter],
  ['openai-responses', OpenAIResponsesConverter],
  ['anthropic', AnthropicConverter],
  ['mistral', MistralConverter],
  ['google', GoogleConverter],
  ['vllm', VLLMConverter]
];

/**
 * A schema whose property names collide with schema keywords the converters
 * strip. A fixture with plain `{ type: 'string' }` properties passes with or
 * without the guard, so it would not discriminate.
 */
function keywordNamedPropertiesSchema() {
  return {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'The document title' },
      format: { type: 'string', description: 'Export format' },
      additionalProperties: { type: 'boolean' },
      minLength: { type: 'integer' }
    },
    required: ['title', 'format', 'additionalProperties', 'minLength']
  };
}

describe('tool schema sanitization — shared invariants', () => {
  for (const [name, converter] of CONVERTERS) {
    it(`${name}: keeps properties literally named after schema keywords`, () => {
      const sanitized = converter.sanitizeSchema(keywordNamedPropertiesSchema());

      assert.deepEqual(
        Object.keys(sanitized.properties).sort(),
        ['additionalProperties', 'format', 'minLength', 'title'],
        `${name} dropped a property whose name collides with a schema keyword`
      );
    });

    it(`${name}: leaves no 'required' entry pointing at a missing property`, () => {
      const sanitized = converter.sanitizeSchema(keywordNamedPropertiesSchema());

      for (const key of sanitized.required ?? []) {
        assert.ok(
          Object.hasOwn(sanitized.properties, key),
          `${name}: required lists '${key}' but it is not in properties`
        );
      }
    });

    it(`${name}: does not mutate the input schema`, () => {
      const input = keywordNamedPropertiesSchema();
      converter.sanitizeSchema(input);

      assert.deepEqual(input, keywordNamedPropertiesSchema());
    });

    it(`${name}: returns an empty object schema for a missing/invalid schema`, () => {
      assert.deepEqual(converter.sanitizeSchema(undefined), { type: 'object', properties: {} });
      assert.deepEqual(converter.sanitizeSchema(null), { type: 'object', properties: {} });
      assert.deepEqual(converter.sanitizeSchema('nope'), { type: 'object', properties: {} });
    });
  }

  it('bedrock: reuses Anthropic sanitization and keeps keyword-named properties', () => {
    const [tool] = convertGenericToolsToBedrock([
      {
        id: 'exporter',
        name: 'exporter',
        description: 'd',
        parameters: keywordNamedPropertiesSchema()
      }
    ]);

    assert.deepEqual(
      tool.toolSpec.inputSchema.json,
      AnthropicConverter.sanitizeSchema(keywordNamedPropertiesSchema())
    );
    assert.deepEqual(Object.keys(tool.toolSpec.inputSchema.json.properties).sort(), [
      'additionalProperties',
      'format',
      'minLength',
      'title'
    ]);
  });
});

describe('tool schema sanitization — provider-specific stripping', () => {
  it('google: strips the keywords Gemini rejects, on schema nodes only', () => {
    const sanitized = GoogleConverter.sanitizeSchema({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      title: 'Search',
      additionalProperties: false,
      properties: {
        q: { type: 'string', title: 'Query', format: 'uri', minLength: 2, maxLength: 9 }
      }
    });

    assert.equal(sanitized.$schema, undefined);
    assert.equal(sanitized.title, undefined);
    assert.equal(sanitized.additionalProperties, undefined);
    assert.deepEqual(sanitized.properties.q, { type: 'string' });
  });

  it('google: flattens a multilingual description to a plain string', () => {
    const sanitized = GoogleConverter.sanitizeSchema({
      type: 'object',
      properties: { q: { type: 'string', description: { en: 'Query', de: 'Suche' } } }
    });

    assert.equal(sanitized.properties.q.description, 'Query');
  });

  it('vllm: strips format/title/exclusive bounds but keeps minLength/maxLength', () => {
    const sanitized = VLLMConverter.sanitizeSchema({
      type: 'object',
      properties: {
        q: {
          type: 'string',
          title: 'Query',
          format: 'uri',
          minLength: 2,
          maxLength: 9
        },
        n: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10 }
      }
    });

    assert.deepEqual(sanitized.properties.q, { type: 'string', minLength: 2, maxLength: 9 });
    assert.deepEqual(sanitized.properties.n, { type: 'number' });
  });

  for (const name of ['openai', 'openai-responses', 'anthropic', 'mistral']) {
    const converter = CONVERTERS.find(([n]) => n === name)[1];

    it(`${name}: passes a schema through unchanged`, () => {
      const input = {
        type: 'object',
        title: 'Search',
        additionalProperties: false,
        properties: { q: { type: 'string', format: 'uri', minLength: 2 } },
        required: ['q']
      };

      assert.deepEqual(converter.sanitizeSchema(input), input);
    });
  }
});

describe('tool schema sanitization — localized texts (#3975)', () => {
  for (const [name, converter] of CONVERTERS) {
    it(`${name}: resolves a { en, de } description or title to a string`, () => {
      const sanitized = converter.sanitizeSchema({
        type: 'object',
        properties: {
          id: { type: 'string', description: { en: 'The id', de: 'Die ID' } },
          // A property named `description` is a schema, not a localized text.
          description: { type: 'string', description: 'Plain' }
        }
      });

      assert.equal(sanitized.properties.id.description, 'The id');
      assert.equal(sanitized.properties.description.type, 'string');
      assert.equal(sanitized.properties.description.description, 'Plain');
    });
  }
});

describe('openai-responses — strict mode only where the schema allows it (#3973)', () => {
  const toolWith = parameters => [{ id: 't', name: 't', description: 'T', parameters }];
  const convert = parameters =>
    OpenAIResponsesConverter.convertGenericToolsToOpenaiResponses(toolWith(parameters))[0];

  it('sends a fully required schema strict, closing every object', () => {
    const tool = convert({
      type: 'object',
      properties: {
        q: { type: 'string' },
        opts: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] }
      },
      required: ['q', 'opts']
    });

    assert.equal(tool.strict, true);
    assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(tool.parameters.properties.opts.additionalProperties, false);
  });

  it('sends a free-form object parameter non-strict and unchanged (edit_docx `set`)', () => {
    const parameters = {
      type: 'object',
      properties: {
        path: { type: 'string' },
        set: { type: 'object', description: 'Settings to change' }
      },
      required: ['path', 'set']
    };
    const tool = convert(parameters);

    assert.equal(tool.strict, false);
    assert.deepEqual(tool.parameters, parameters);
  });

  it('sends a map-style object non-strict', () => {
    const tool = convert({
      type: 'object',
      properties: { labels: { type: 'object', additionalProperties: { type: 'string' } } },
      required: ['labels']
    });

    assert.equal(tool.strict, false);
    assert.deepEqual(tool.parameters.properties.labels.additionalProperties, { type: 'string' });
  });

  it('sends a schema with optional parameters non-strict and keeps them optional', () => {
    const tool = convert({
      type: 'object',
      properties: { q: { type: 'string' }, limit: { type: 'integer' } },
      required: ['q']
    });

    assert.equal(tool.strict, false);
    assert.deepEqual(tool.parameters.required, ['q']);
  });

  it('sends a schema with a keyword strict mode lacks, or a reference, non-strict', () => {
    const allOf = convert({
      type: 'object',
      properties: { q: { type: 'string', allOf: [{ minLength: 1 }] } },
      required: ['q']
    });
    assert.equal(allOf.strict, false);

    const ref = convert({
      type: 'object',
      properties: { opts: { $ref: '#/$defs/Opts' } },
      required: ['opts'],
      $defs: { Opts: { type: 'object', properties: { limit: { type: 'integer' } } } }
    });
    assert.equal(ref.strict, false);
    assert.equal(ref.parameters.$defs.Opts.additionalProperties, undefined);
  });

  it('keeps literal values in enum and const as written', () => {
    const literal = { type: 'object', description: { en: 'Keep', de: 'Behalten' } };
    const tool = convert({
      type: 'object',
      properties: {
        mode: {
          type: 'object',
          enum: [literal],
          properties: { x: { type: 'string' } },
          required: ['x']
        }
      },
      required: ['mode']
    });
    assert.deepEqual(tool.parameters.properties.mode.enum, [literal]);
  });

  it('walks a definition named after a literal keyword ($defs.default)', () => {
    const parameters = {
      type: 'object',
      properties: { link: { $ref: '#/$defs/default' } },
      $defs: { default: { type: 'string', format: 'uri' } }
    };
    const [tool] = VLLMConverter.convertGenericToolsToVLLM([
      { id: 'linker', name: 'linker', description: 'Links', parameters }
    ]);
    assert.equal(tool.function.parameters.$defs.default.format, undefined);
  });

  it('reads texts in every language a language code names (zh-Hans)', () => {
    const [tool] = MistralConverter.convertGenericToolsToMistral([
      {
        id: 'search',
        name: 'search',
        description: 'Search',
        parameters: {
          type: 'object',
          properties: { q: { type: 'string', description: { en: 'Query', 'zh-Hans': '查询' } } }
        }
      }
    ]);
    assert.equal(typeof tool.function.parameters.properties.q.description, 'string');
  });

  it('reads texts whose language code is written in capitals (EN)', () => {
    const [tool] = MistralConverter.convertGenericToolsToMistral([
      {
        id: 'search',
        name: 'search',
        description: 'Search',
        parameters: {
          type: 'object',
          properties: { q: { type: 'string', description: { EN: 'Query', DE: 'Suche' } } }
        }
      }
    ]);
    assert.equal(tool.function.parameters.properties.q.description, 'Query');
  });

  it('treats a parameter named $defs as a schema, not as a map of definitions', () => {
    const [tool] = MistralConverter.convertGenericToolsToMistral([
      {
        id: 'store',
        name: 'store',
        description: 'Store',
        parameters: {
          type: 'object',
          properties: {
            $defs: {
              type: ['object', 'null'],
              description: { en: 'Definitions', de: 'Definitionen' },
              properties: { title: { type: 'string' } }
            }
          }
        }
      }
    ]);
    const param = tool.function.parameters.properties.$defs;
    assert.equal(param.description, 'Definitions');
    assert.deepEqual(param.properties.title, { type: 'string' });
  });
});

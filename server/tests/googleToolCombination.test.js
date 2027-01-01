// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Google Search next to function tools on Gemini 3 and later: what is sent,
 * and that a turn in which Google searched goes back unchanged.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import GoogleAdapter from '../adapters/google.js';
import { googleSearchTakesTools } from '../adapters/toolCalling/googleToolCombination.js';
import { convertGoogleResponseToGeneric } from '../adapters/toolCalling/GoogleConverter.js';
import { pausedTurnTranscript, withCallArguments } from '../services/chat/chatToolApproval.js';
import { microcompactMessages, shrinkFailedToolCalls } from '../services/loop/contextCompaction.js';
import { ResultAccumulator, normalizeChunk } from '../services/loop/LLMClient.js';
import { isNativeWebSearchRejection } from '../services/loop/nativeWebSearchFallback.js';
import { nativeSearchTakesTools } from '../services/tools/webSearchResolver.js';

const model = {
  id: 'gemini-4-neon',
  modelId: 'gemini-4-neon',
  provider: 'google',
  url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent'
};
const tools = [
  {
    id: 'create_file',
    name: 'create_file',
    description: 'Create a file',
    parameters: { type: 'object', properties: { name: { type: 'string' } } }
  }
];
const nativeWebSearch = { provider: 'google' };
const question = { role: 'user', content: 'Search, then create a file' };
const bodyOf = async (messages, options, on = model) =>
  (await GoogleAdapter.createCompletionRequest(on, messages, 'key', options)).body;

const FLAG = { includeServerSideToolInvocations: true };

/** The model's turn: a search Google ran, text in two pieces, one function call. */
const CHUNKS = [
  [
    {
      toolCall: { toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['x'] }, id: 's1' },
      thoughtSignature: 'sig-a'
    }
  ],
  [
    {
      toolResponse: { toolType: 'GOOGLE_SEARCH_WEB', response: { a: 1 }, id: 's1' },
      thoughtSignature: 'sig-b'
    }
  ],
  [{ text: 'I will ' }],
  [{ text: 'do it.' }],
  [
    {
      functionCall: { name: 'create_file', args: { name: 'a.xlsx' }, id: 'f1' },
      thoughtSignature: 'sig-c'
    }
  ]
];

async function turnOf(chunks, streamId) {
  const accumulator = new ResultAccumulator();
  for (const [index, parts] of chunks.entries()) {
    const candidate = { content: { role: 'model', parts } };
    if (index === chunks.length - 1) candidate.finishReason = 'STOP';
    const data = JSON.stringify({ candidates: [candidate] });
    accumulator.push(normalizeChunk(await convertGoogleResponseToGeneric(data, streamId)));
  }
  const result = accumulator.snapshot();
  const message = { role: 'assistant', content: result.content || null };
  if (result.toolCalls.length) message.tool_calls = result.toolCalls;
  if (result.providerContent) message.providerContent = result.providerContent;
  const answers = result.toolCalls.map(call => ({
    role: 'tool',
    tool_call_id: call.id,
    name: call.function.name,
    content: '{"ok":true}'
  }));
  return { message, answers };
}

describe('Google Search next to function tools', () => {
  it('knows the models that take both', () => {
    const takes = (modelId, nativeWebSearch) =>
      googleSearchTakesTools({ modelId, nativeWebSearch });
    for (const id of [
      'gemini-4-neon',
      'gemini-3-flash-preview',
      'gemini-3.6-flash',
      'gemini-helium'
    ])
      assert.equal(takes(id), true, id);
    for (const id of [
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-pro',
      'gemma-4-26b-a4b-it'
    ])
      assert.equal(takes(id), false, id);
    assert.equal(takes('gemini-4-neon', { withTools: false }), false);
    assert.equal(takes('my-alias', { withTools: true }), true);
    assert.equal(nativeSearchTakesTools(nativeWebSearch, model), true);
    assert.equal(nativeSearchTakesTools(nativeWebSearch, { modelId: 'gemini-2.5-pro' }), false);
    assert.equal(nativeSearchTakesTools(null, { modelId: 'gemini-2.5-pro' }), true);
  });

  it('sends the search and the tools', async () => {
    const body = await bodyOf([question], { nativeWebSearch, tools });
    assert.deepEqual(body.tools[0], { google_search: {} });
    assert.equal(body.tools[1].functionDeclarations[0].name, 'create_file');
    assert.deepEqual(body.toolConfig, FLAG);
  });

  it('sends the tools alone for a forced call, and the search alone when no call is allowed', async () => {
    const forced = await bodyOf([question], { nativeWebSearch, tools, toolChoice: 'required' });
    assert.equal(forced.tools.length, 1);
    assert.ok(forced.tools[0].functionDeclarations);
    assert.deepEqual(forced.toolConfig, { functionCallingConfig: { mode: 'ANY' } });

    const none = await bodyOf([question], { nativeWebSearch, tools, toolChoice: 'none' });
    assert.deepEqual(none.tools, [{ google_search: {} }]);
    assert.equal(none.toolConfig, undefined);
  });

  it('sends a turn with a search back part by part, with the ids', async () => {
    const { message, answers } = await turnOf(CHUNKS, 'combi-1');
    const body = await bodyOf([question, message, ...answers], { nativeWebSearch, tools });
    assert.deepEqual(body.contents[1], {
      role: 'model',
      parts: [CHUNKS[0][0], CHUNKS[1][0], { text: 'I will do it.' }, CHUNKS[4][0]]
    });
    assert.equal(body.contents[2].parts[0].functionResponse.id, 'f1');

    // The wrap-up offers no tools; the history still needs the flag.
    const wrapUp = await bodyOf([question, message, ...answers], {});
    assert.equal(wrapUp.tools, undefined);
    assert.deepEqual(wrapUp.toolConfig, FLAG);
  });

  it('keeps nothing extra for a turn without a search, but the call id', async () => {
    const { message, answers } = await turnOf([CHUNKS[4]], 'combi-2');
    assert.equal(message.providerContent, undefined);
    const body = await bodyOf([question, message, ...answers], { tools });
    assert.deepEqual(body.contents[1].parts, [CHUNKS[4][0]]);
    assert.equal(body.contents[2].parts[0].functionResponse.id, 'f1');
    assert.equal(body.toolConfig, undefined);
  });

  it('rebuilds the turn when its calls no longer match', async () => {
    const { message } = await turnOf(CHUNKS, 'combi-3');
    message.tool_calls = [...message.tool_calls, { ...message.tool_calls[0], id: 'other' }];
    const body = await bodyOf([question, message], { tools });
    assert.equal(body.contents[1].parts.filter(part => part.functionCall).length, 2);
    assert.ok(!body.contents[1].parts.some(part => part.toolCall));
  });

  it('recognises a rejected combination, so the loop can go on with the search engine', () => {
    const reject = message =>
      isNativeWebSearchRejection(Object.assign(new Error(message), { status: 400 }));
    assert.ok(reject('Built-in tools ({google_search}) and Function Calling cannot be combined'));
    assert.ok(reject('Unknown name "includeServerSideToolInvocations" at tool_config'));
    assert.ok(!reject('Invalid argument'));
  });
});

describe('a searched turn that is shortened or kept for later', () => {
  const long = 'x'.repeat(20_000);
  /** A searched turn with long text and a long call that failed, then a second try. */
  const turns = () => {
    const blocks = [
      { toolCall: { id: 's1' }, thoughtSignature: 'sig-a' },
      { toolResponse: { id: 's1' }, thoughtSignature: 'sig-b' },
      { text: long },
      {
        functionCall: { name: 'create_file', args: { name: long }, id: 'f1' },
        thoughtSignature: 'c'
      }
    ];
    const call = (id, name) => ({
      id,
      type: 'function',
      function: { name: 'create_file', arguments: JSON.stringify({ name }) }
    });
    return [
      question,
      {
        role: 'assistant',
        content: long,
        tool_calls: [call('f1', long)],
        providerContent: { provider: 'google', blocks }
      },
      { role: 'tool', tool_call_id: 'f1', name: 'create_file', content: '{"success":false}' },
      { role: 'assistant', content: null, tool_calls: [call('f2', `${long}y`)] },
      { role: 'tool', tool_call_id: 'f2', name: 'create_file', content: '{"success":false}' }
    ];
  };

  it('frees the context in the parts that are sent, and keeps ids and signatures', async () => {
    const before = JSON.stringify(await bodyOf(turns(), { tools, nativeWebSearch })).length;
    const calls = shrinkFailedToolCalls(turns());
    assert.equal(calls.shortened, 1);
    const all = microcompactMessages(calls.messages, { keepRecent: 2 });
    assert.equal(all.collapsed, 1);
    const body = await bodyOf(all.messages, { tools, nativeWebSearch });
    assert.ok(before - JSON.stringify(body).length > 38_000);
    const { parts } = body.contents[1];
    assert.deepEqual(
      parts.map(part => part.thoughtSignature),
      ['sig-a', 'sig-b', undefined, 'c']
    );
    assert.equal(parts[3].functionCall.id, 'f1');
    assert.ok(parts[3].functionCall.args.omitted);
  });

  it("leaves another provider's blocks alone and reports nothing as freed", () => {
    const messages = turns();
    messages[1].providerContent = { provider: 'anthropic', blocks: [{ type: 'text', text: long }] };
    const result = microcompactMessages(messages, { keepRecent: 2 });
    assert.equal(result.freedChars, 0);
    assert.equal(result.messages[1], messages[1]);
  });

  it('sends the arguments the person approved, not the ones they replaced', async () => {
    const edited = withCallArguments(turns(), 'f1', { name: 'new.xlsx' });
    const { parts } = (await bodyOf(edited, { tools, nativeWebSearch })).contents[1];
    assert.deepEqual(parts[3].functionCall.args, { name: 'new.xlsx' });
    assert.equal(parts[3].thoughtSignature, 'c');
    assert.equal(parts[2].text, long);
  });

  it('waits for an approval with every part, or not at all', () => {
    const kept = pausedTurnTranscript(turns(), { toolCallId: 'f1' });
    assert.equal(kept[0].providerContent.blocks.length, 4);
    const huge = turns();
    huge[1].providerContent.blocks[2].text = 'x'.repeat(200_000);
    assert.equal(pausedTurnTranscript(huge, { toolCallId: 'f1' }), null);
  });
});

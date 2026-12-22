// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The earlier chats an agent found or read are sources of its answer: each
 * opens its chat, counts as the origin `chats`, and stays out of a share.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractToolOutcome, extractToolSources } from '../../services/sources/index.js';
import { readShippedToolDefinitions } from '../../services/tools/shippedToolDefinitions.js';
import { snapshotMessage } from '../../services/chat/ChatShareRepository.js';
import { classifyToolKnowledgeSource } from '../../services/loop/seams/knowledgeSourceSeam.js';
import { sourcesAddedData } from '../../services/loop/contracts/runLogEvents.js';
import {
  agentChatLink,
  agentChatOfLink,
  resolveCitations,
  shareableSourceSet
} from '../../../shared/sources/index.js';

const AGENT = `agt_${'a'.repeat(32)}`;
const DEFS = readShippedToolDefinitions(['search_chats', 'read_chat']);
const link = agentChatLink(AGENT, 'chat-1');
const HIT = { chatId: 'chat-1', link, title: 'Budget 2027', kind: 'conversation' };

const call = (toolId, result, extra = {}) => ({
  toolId,
  toolDef: DEFS.get(toolId),
  args: { query: 'budget' },
  result,
  ...extra
});

test('a search reports each chat it found, private, with the link to it', () => {
  const found = call('search_chats', {
    results: [{ ...HIT, activityAt: '2026-12-01T10:00:00.000Z', excerpt: 'the budget code' }]
  });
  const frame = extractToolSources(found);
  assert.deepEqual(frame.queries, ['budget']);
  assert.deepEqual(frame.items, [
    {
      id: 'agent-chat:chat-1',
      provider: 'agent-chat',
      kind: 'item',
      title: 'Budget 2027',
      snippet: 'the budget code',
      publishedDate: '2026-12-01T10:00:00.000Z',
      origin: { kind: 'chats' },
      chat: { agentId: AGENT, chatId: 'chat-1' },
      private: true
    }
  ]);
  // The event contract keeps the link.
  assert.deepEqual(sourcesAddedData.parse(frame).items, frame.items);
  assert.equal(shareableSourceSet(frame), null);
  assert.deepEqual(extractToolOutcome(found), { resultCount: 1 });
  assert.equal(classifyToolKnowledgeSource(DEFS.get('search_chats')), 'chats');
});

test('a chat that was read is a read source; a refused read is none', () => {
  const read = call('read_chat', { ...HIT, messages: [{ role: 'user', content: 'Hello' }] });
  assert.deepEqual(extractToolSources(read).items[0].read, { ok: true });
  assert.deepEqual(extractToolOutcome(read), { readOutcome: 'opened' });
  const refused = { error: true, code: 'NOT_FOUND', message: 'No earlier chat' };
  assert.equal(extractToolSources(call('read_chat', refused)), null);
});

test('another tool cannot claim that its result is a chat', () => {
  const frame = extractToolSources({
    toolId: 'mcp_x',
    toolDef: { id: 'mcp_x', _mcp: { serverId: 'x' } },
    result: { sources: [{ id: '1', title: 'T', chat: { agentId: AGENT, chatId: 'chat-1' } }] }
  });
  assert.equal(frame.items[0].chat, undefined);
});

test('a link to the chat in the answer cites it; a link to another chat does not', () => {
  const set = extractToolSources(call('search_chats', { results: [HIT] }));
  const cited = resolveCitations(`The code is ZEBRA-42 [1](${link}).`, set);
  assert.deepEqual(
    cited.cited.map(source => [source.n, source.title]),
    [[1, 'Budget 2027']]
  );
  assert.equal(cited.numberOfUrl(link), 1);
  const other = resolveCitations(`See [1](${agentChatLink(AGENT, 'chat-2')}).`, set);
  assert.equal(other.cited.length, 0);
});

test('only the plain path of an agent chat is a link to a chat', () => {
  assert.deepEqual(agentChatOfLink(link), { agentId: AGENT, chatId: 'chat-1' });
  assert.deepEqual(agentChatOfLink(agentChatLink(AGENT, 'a b/c')), {
    agentId: AGENT,
    chatId: 'a b/c'
  });
  for (const href of [
    `https://evil.example${link}`,
    `${link}?prefill=x&send=true`,
    '/agents/agt_x/chats/1',
    `/agents/${AGENT}/chats/%E0`,
    null
  ]) {
    assert.equal(agentChatOfLink(href), null, String(href));
  }
});

test('a share drops the links to earlier chats from the answer, and no other link', () => {
  const share = content => snapshotMessage({ role: 'assistant', content }).content;
  assert.equal(share(`The budget is 40,000 euros [1](${link}).`), 'The budget is 40,000 euros.');
  assert.equal(share(`See [the budget chat](${link}).`), 'See the budget chat.');
  const other = 'See [1](https://example.com/a) and [2](/agents/other).';
  assert.equal(share(other), other);
});

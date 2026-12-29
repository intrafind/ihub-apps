// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a sub-agent's model reads as its system prompt, on the real chat
 * preparation and run service; only the model is scripted
 * (`helpers/appRunEnv.js`):
 *
 * - the sub-agent prompt in place of the app's prompt;
 * - the skill tools, where its parent may use them;
 * - around it what the platform adds to every app: the date and the platform
 *   context, the skills the child may activate, the web search notes;
 * - no answer format of the app: the child answers with its report.
 *
 * Run: node --test server/tests/delegation/childPrompt.test.js
 */
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { app as appOf, startAppRunEnv } from '../helpers/appRunEnv.js';
import { turn } from '../helpers/scriptedModel.js';
import { RunService } from '../../services/run/RunService.js';
import { createRunContext, withToolGrant } from '../../services/run/RunContext.js';
import { _resetDelegationState, delegate } from '../../services/delegation/childRun.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';

const REPORT = [
  '## Findings',
  'Done.',
  '## Evidence',
  'None.',
  '## Open questions',
  'None.',
  '## Not done',
  'Nothing.'
].join('\n\n');

const PLATFORM_CONTEXT = 'Platform rule: the current date is {{date}}.';
const SKILL = {
  name: 'contract-check',
  description: 'Check a supplier contract for its end date',
  enabled: true
};

let env;
let service;
let user;
let researcher;
let chatNumber = 0;

before(async () => {
  env = await startAppRunEnv({
    features: { subAgents: true, skills: true },
    platform: { globalPromptVariables: { context: PLATFORM_CONTEXT } },
    apps: [
      appOf('researcher', {
        delegation: 'normal',
        system: { en: 'You are the researcher app. Answer in JSON.' },
        outputSchema: { type: 'object', properties: { answer: { type: 'string' } } },
        websearch: { enabled: true, enabledByDefault: true },
        skillSettings: { enabled: true },
        skills: [SKILL.name],
        integrations: { lookup: {} }
      })
    ]
  });
  service = new RunService({ chatService: env.chatService });
  user = env.user('u1', ['everything']);
  user.permissions.skills = new Set(['*']);
  researcher = env.configCache.getApps().data.find(entry => entry.id === 'researcher');
});

after(async () => {
  await env?.stop();
});

beforeEach(() => {
  env.reset();
  _resetDelegationState();
  mock.method(env.configCache, 'getSkills', () => ({ data: [SKILL], etag: 'skills-1' }));
});

async function parentTurn() {
  chatNumber += 1;
  const chatId = `prompt-parent-chat-${chatNumber}`;
  const owner = await resolveChatOwner(user);
  await getChatRepository().ensureChat({ chatId, ownerId: owner.id, appId: researcher.id });
  const runId = `prompt-chat-run-${chatNumber}`;
  const run = withToolGrant(
    createRunContext({ principal: user }),
    ['lookup', 'activate_skill', 'delegate'],
    {
      runId
    }
  );
  return { chatId, run, runId };
}

describe('the system prompt of a sub-agent', () => {
  it('holds the platform context, the skills and the web search notes, not the app prompt', async t => {
    const model = env.script(t, [turn.text(REPORT)]);
    const parent = await parentTurn();
    await delegate(
      {
        task: 'Find the supplier contracts that end this year.',
        appConfig: researcher,
        chatId: parent.chatId,
        language: 'en',
        user
      },
      { run: parent.run, idempotencyKey: `${parent.runId}:call-1` },
      { runService: service }
    );

    const request = model.requests[0].body;
    const [system, first] = request.messages;
    assert.equal(system.role, 'system');
    assert.match(system.content, /You are a sub-agent/);
    assert.doesNotMatch(system.content, /researcher app/, 'not the app prompt');
    assert.match(system.content, /Platform rule: the current date is \w+day, /, 'the date');
    assert.doesNotMatch(system.content, /\{\{date\}\}/);
    assert.match(system.content, /contract-check/, 'the skills it may activate');
    assert.match(system.content, /search/i, 'the web search notes');
    assert.match(first.content, /Find the supplier contracts/);
    assert.equal(request.response_format, undefined, 'no answer format of the app');
    const offered = (request.tools || []).map(tool => tool.function.name);
    assert.ok(offered.includes('activate_skill'), offered.join(', '));
  });
});

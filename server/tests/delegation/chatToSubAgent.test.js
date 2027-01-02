// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A normal chat hands work to a sub-agent, through the chat's own route, as the
 * browser drives it (`POST /api/apps/{appId}/chat/{chatId}`); only the model is
 * scripted. The chat is in no project: the person attaches one, uploads a table
 * and switches web search on, and an earlier answer found a source.
 *
 * - the sub-agent can use all of it: the attached project, the table of this
 *   very turn, web search and the earlier source;
 * - what it reads stays in its own context: the chat's model gets the report only.
 *
 * Run: node --test server/tests/delegation/chatToSubAgent.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { MODEL, app as appOf, startAppRunEnv } from '../helpers/appRunEnv.js';
import { fixtureTool } from '../helpers/integrationToolFixture.js';
import { turn } from '../helpers/scriptedModel.js';
import { openRequest, startRouteServer } from '../golden/surfaces/http.js';
import registerSessionRoutes from '../../routes/chat/sessionRoutes.js';
import { getLocalizedError } from '../../serverHelpers.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';
import { getProjectRepository } from '../../services/projects/ProjectRepository.js';

const CHAT_ID = '0c0ffee0-0000-4000-8000-0000000de1e6';
const REPORT = [
  '## Findings',
  'The revenue is 42.',
  '## Evidence',
  'sales.csv',
  '## Open questions',
  'None.',
  '## Not done',
  'Nothing.'
].join('\n\n');

let env;
let server;
let user;
let project;

before(async () => {
  env = await startAppRunEnv({
    features: { subAgents: true, projects: true, userProjects: true },
    platform: { aiAcknowledgement: { enabled: false } },
    tools: [
      fixtureTool('engine', {
        action: 'search',
        type: 'web-search',
        description: 'Search the web',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
        run: () => ({
          results: [{ title: 'Long page', url: 'https://example.com/a', text: 'PAGE TEXT' }]
        })
      })
    ],
    apps: [
      appOf('desk', {
        delegation: 'normal',
        features: { projects: true, userProjects: true },
        websearch: { enabled: true, enabledByDefault: false },
        upload: { enabled: true },
        integrations: { lookup: {} }
      })
    ]
  });
  user = env.user('u1', ['everything']);
  user.permissions.projects = true;
  const owner = await resolveChatOwner(user);
  project = await getProjectRepository().createUser({
    owner: { id: owner.id, name: 'u1' },
    content: { name: 'Sales handbook', knowledgeMode: 'tools' }
  });
  server = await startRouteServer({
    user: () => user,
    register: app => registerSessionRoutes(app, { getLocalizedError, DEFAULT_TIMEOUT: 60_000 })
  });
});

after(async () => {
  await server?.close();
  await env?.stop();
});

async function send(message, body = {}) {
  const response = await openRequest({
    port: server.port,
    method: 'POST',
    path: `/api/apps/desk/chat/${CHAT_ID}`,
    headers: { accept: 'text/event-stream' },
    body: {
      messages: [{ role: 'user', ...message }],
      modelId: MODEL.id,
      language: 'en',
      toolApprovalCapable: true,
      ...body
    }
  }).done;
  assert.equal(response.status, 200, response.text || JSON.stringify(response.body));
  await env.settle();
  return response;
}

const namesOf = request => (request.body.tools || []).map(tool => tool.function.name);

describe('a sub-agent of a normal chat', () => {
  it('uses the project, the file, web search and the sources of the chat, and gives back a report', async t => {
    env.script(t, [
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }]),
      turn.text('Record A-1 is open.')
    ]);
    await send({ messageId: 'm1', content: 'Look up record A-1.' });

    const model = env.script(t, [
      turn.toolCalls([
        {
          name: 'delegate',
          args: { task: 'Add up the revenue in the table sales.csv and report the total.' }
        }
      ]),
      turn.toolCalls([{ name: 'chat_sources_list', args: {} }]),
      turn.toolCalls([{ name: 'engine', args: { query: 'revenue north' } }]),
      turn.toolCalls([
        { name: 'chat_files_query', args: { sql: 'SELECT SUM(revenue) AS grand_total FROM sales' } }
      ]),
      turn.text(REPORT),
      turn.text('The revenue is 42.')
    ]);
    await send(
      {
        messageId: 'm2',
        content: 'What is the revenue?',
        fileData: [
          {
            type: 'document',
            fileName: 'sales.csv',
            fileType: 'text/csv',
            content: 'region,revenue\nnorth,40\nsouth,2',
            base64: Buffer.from('region,revenue\nnorth,40\nsouth,2').toString('base64')
          }
        ]
      },
      { projects: [project.id], websearchEnabled: true }
    );

    const [, child, , , lastOfChild, answer] = model.requests;
    assert.match(child.body.messages[0].content, /You are a sub-agent/);
    const offered = namesOf(child);
    for (const name of [
      'lookup',
      'knowledge_search',
      'knowledge_read',
      'engine',
      'read_url',
      'chat_files_query',
      'chat_files_read',
      'chat_sources_read'
    ]) {
      assert.ok(offered.includes(name), `${name} is offered: ${offered.join(', ')}`);
    }
    assert.match(JSON.stringify(child.body.tools), /Sales handbook/, 'the attached project');
    const results = lastOfChild.body.messages.filter(message => message.role === 'tool');
    assert.match(results[0].content, /Record A-1/);
    assert.match(results[1].content, /PAGE TEXT/);
    assert.match(results[2].content, /grand_total/);
    assert.match(results[2].content, /42/);

    // The chat's model gets the report, and nothing the sub-agent read on the way.
    const inChat = JSON.stringify(answer.body.messages);
    assert.match(inChat, /The revenue is 42/);
    assert.doesNotMatch(inChat, /grand_total|PAGE TEXT|chat_sources_list/);
  });
});

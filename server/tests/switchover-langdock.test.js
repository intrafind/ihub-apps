// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { assertFindableIn } from './support/switchoverFindable.js';
import { openExport } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { langdock } from '../../shared/switchover/readers/langdock.js';
import { toIhub } from '../../shared/switchover/toIhub.js';
import { appConfigSchema } from '../validators/appConfigSchema.js';

/** Made by hand from Langdock's published API description; no real export was available. */

const AGENT = '11111111-1111-4111-8111-111111111111';
const HELPER = '22222222-2222-4222-8222-222222222222';
const FOLDER = '33333333-3333-4333-8333-333333333333';
const FILE_A = '44444444-4444-4444-8444-444444444441';
const FILE_B = '44444444-4444-4444-8444-444444444442';
const MCP_ACTION = '55555555-5555-4555-8555-555555555551';
const API_ACTION = '55555555-5555-4555-8555-555555555552';
const A2A_ACTION = '55555555-5555-4555-8555-555555555553';
const UNKNOWN_ACTION = '55555555-5555-4555-8555-555555555559';
const SKILL = '66666666-6666-4666-8666-666666666666';
const WORKFLOW = '77777777-7777-4777-8777-777777777777';
const EVAL = '88888888-8888-4888-8888-888888888888';
const ATTACHMENT = '99999999-9999-4999-8999-999999999999';
const DATE = '2026-05-01T10:00:00.000Z';

const INSTRUCTIONS =
  'You sort requests.\n\n  - Keep  the  spacing.\n- You work for {{CUSTOMER}}.\n';

const agent = (more = {}) => ({
  id: AGENT,
  name: 'Support intake',
  description: 'Sorts new requests',
  instruction: INSTRUCTIONS,
  emojiIcon: null,
  model: 'gpt-5-mini',
  temperature: 0.3,
  conversationStarters: ['What is new?', 'Sort this request'],
  inputType: 'PROMPT',
  webSearchEnabled: true,
  imageGenerationEnabled: false,
  canvasEnabled: true,
  extendedThinking: false,
  actions: [],
  inputFields: [],
  attachments: [],
  knowledgeFolderIds: [],
  skillIds: [],
  subAgents: [],
  workflowIds: [],
  owner: null,
  createdAt: DATE,
  updatedAt: DATE,
  ...more
});

const got = more => ({ status: 'success', agent: agent(more) });

const field = (type, label, order, more = {}) => ({
  type,
  label,
  description: null,
  required: false,
  order,
  slug: label.toLowerCase().replace(/\W+/g, '_'),
  options: [],
  fileTypes: null,
  emailDomain: null,
  ...more
});

const knowledgeFile = (id, name, more = {}) => ({
  id,
  name,
  mimeType: 'text/plain',
  createdAt: DATE,
  updatedAt: DATE,
  url: null,
  path: `/attachments/${id}/${name}`,
  syncStatus: 'SYNCED',
  pageCount: null,
  summary: null,
  externalId: null,
  syncParams: null,
  ...more
});

const encode = value =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

const uploadsOf = files =>
  Object.entries(files).map(([name, value]) => ({ name, bytes: encode(value) }));

/** The pipeline of `convertExport`, with this reader. */
async function convert(uploads) {
  const files = await openExport(uploads, { JSZip, yaml });
  assert.equal(langdock.detect(files), true, 'known as a Langdock export');
  const ledger = new Ledger();
  const read = langdock.read(files, ledger);
  const options = {
    language: 'en',
    parse: text => files.parseYaml(text),
    appIds: new Set(),
    integrationIds: new Set()
  };
  const results = read.map(assistant => toIhub(assistant, ledger, options));
  for (const { app } of results) {
    const checked = appConfigSchema.safeParse(app);
    assert.ok(checked.success, JSON.stringify(checked.error?.issues));
  }
  assertFindableIn(files, { ledger, read, assistants: results });
  const totals = ledger.totals();
  assert.equal(totals.entered, totals.accounted, 'every value is accounted for');
  const rows = ledger.rows();
  assert.deepEqual(
    rows.filter(row => row.why === 'This part was read, but nothing in iHub took it.'),
    [],
    'every claimed slot was resolved'
  );
  const find = what => {
    const row = rows.find(candidate => candidate.what.includes(what));
    assert.ok(row, `the report names ${what}`);
    return row;
  };
  return { results, rows, totals, find, first: results[0] };
}

const convertFiles = files => convert(uploadsOf(files));

async function detects(files) {
  return langdock.detect(await openExport(uploadsOf(files), { JSZip, yaml }));
}

describe('Langdock: an agent of the API', () => {
  it('moves the texts word for word and leaves nothing unrecognised', async () => {
    const { first, totals, rows } = await convertFiles({ 'agent.json': got() });
    assert.equal(first.app.system.en, INSTRUCTIONS);
    assert.equal(first.app.name.en, 'Support intake');
    assert.deepEqual(
      first.app.starterPrompts.map(({ message }) => message.en),
      ['What is new?', 'Sort this request']
    );
    assert.equal(first.app.websearch.enabled, true);
    assert.equal(totals.unknown, 0, JSON.stringify(rows.filter(row => row.unknown)));
    assert.equal(rows.find(row => row.what === 'Instructions').outcome, 'moved');
  });

  it('shows a field it does not know', async () => {
    const { rows, totals } = await convertFiles({
      'agent.json': got({ zodiacSign: 'Leo', inputFields: [] })
    });
    assert.equal(totals.unknown, 1);
    const row = rows.find(candidate => candidate.unknown);
    assert.equal(row.path, '/agent/zodiacSign');
    assert.equal(row.outcome, 'lost');
  });

  it('keeps placeholders in the text and names those iHub does not fill in', async () => {
    const instruction = 'It is {{date}}. You work for {{CUSTOMER}}.';
    const { first, rows, find } = await convertFiles({ 'agent.json': got({ instruction }) });
    assert.equal(first.app.system.en, instruction);
    assert.match(find('{{CUSTOMER}}').why, /leaves this one as it is/);
    const row = rows.find(candidate => candidate.what === 'Instructions');
    assert.equal(row.outcome, 'changed');
    assert.match(row.why, /\{\{date\}\}/);
  });

  it('always lists what Langdock does not return', async () => {
    const { rows } = await convertFiles({ 'agent.json': got() });
    const unseen = rows.filter(row => row.what.startsWith('Not visible to us'));
    assert.ok(unseen.length >= 6);
    assert.ok(unseen.every(row => row.outcome === 'manual'));
    const text = unseen.map(row => row.why).join(' ');
    for (const topic of [
      'synced folders',
      'Library Folders',
      'file templates',
      'search meetings',
      'image model',
      'edit documents',
      'reasoning level',
      'context size',
      'source files',
      'limit is reached',
      'budgets',
      'Only as a subagent',
      'schedules',
      'labels',
      'tracing',
      'older versions',
      'verification'
    ]) {
      assert.ok(text.includes(topic), topic);
    }
  });

  it('reports settings that are on, and calls the others switched off', async () => {
    const { find } = await convertFiles({
      'agent.json': got({ extendedThinking: true, model: 'auto', emojiIcon: 'x' })
    });
    assert.equal(find('Extended thinking').outcome, 'manual');
    assert.equal(find('Model').outcome, 'changed');
    assert.equal(find('Picture').outcome, 'lost');
    assert.equal(find('Image generation').outcome, 'info');
    assert.equal(find('Creativity').outcome, 'lost');
  });

  it('says so when an agent is started by something else', async () => {
    const scheduled = await convertFiles({ 'agent.json': got({ inputType: 'SCHEDULED' }) });
    assert.equal(scheduled.find('Runs on a schedule').outcome, 'manual');
    const webhook = await convertFiles({ 'agent.json': got({ inputType: 'WEBHOOK' }) });
    assert.equal(webhook.find('Started by a web address').outcome, 'lost');
  });

  it('compares a draft with the published version', async () => {
    const { results, find } = await convertFiles({
      'agent-draft.json': got({ instruction: 'New text' }),
      'agent-published.json': got()
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].app.system.en, INSTRUCTIONS);
    assert.equal(find('Draft: instruction').outcome, 'lost');
    assert.equal(find('Draft: name').outcome, 'info');
  });

  it('warns when two versions differ and nothing says which is published', async () => {
    const { find } = await convertFiles({
      'one.json': got(),
      'two.json': got({ description: 'Other' })
    });
    assert.equal(find('Two different versions').outcome, 'manual');
  });
});

describe('Langdock: forms', () => {
  it('starts the app with the same form', async () => {
    const { first, find } = await convertFiles({
      'agent.json': got({
        inputType: 'STRUCTURED',
        inputFields: [
          field('MULTI_SELECT', 'Teams', 1, { options: ['Sales', 'IT'] }),
          field('SELECT', 'Issue category', 0, {
            required: true,
            options: ['Billing', 'Technical'],
            description: 'Pick one'
          }),
          field('EMAIL', 'Contact', 2, { emailDomain: 'example.com' }),
          field('DATE', 'Due', 3),
          field('CHECKBOX', 'Urgent', 4),
          field('NUMBER', 'Amount', 5),
          field('MULTI_LINE_TEXT', 'Details', 6),
          field('FILE', 'Screenshot', 7, { required: true, fileTypes: 'image/png' })
        ]
      })
    });
    const { app } = first;
    assert.equal(app.startForm.enabled, true);
    assert.equal(app.upload.enabled, true);
    assert.deepEqual(
      app.variables.map(({ name, type }) => [name, type]),
      [
        ['issue_category', 'select'],
        ['teams', 'text'],
        ['contact', 'string'],
        ['due', 'date'],
        ['urgent', 'boolean'],
        ['amount', 'number'],
        ['details', 'text']
      ]
    );
    assert.equal(app.variables[0].required, true);
    assert.equal(app.variables[1].description.en, 'Choices: Sales, IT');
    assert.match(app.prompt.en, /^Issue category: \{\{issue_category\}\}\nTeams:/);
    assert.equal(find('Form field "Teams"').outcome, 'changed');
    assert.equal(find('allowed email domains').outcome, 'lost');
    assert.match(find('Form field "Screenshot"').why, /without a file/);
    assert.equal(find('allowed file types').outcome, 'lost');
    assert.match(find('Conversation starter').why, /Not in use/);
    assert.equal(app.starterPrompts, undefined);
  });

  it('does not claim a form when the only field is a file', async () => {
    const { first, find } = await convertFiles({
      'agent.json': got({ inputType: 'STRUCTURED', inputFields: [field('FILE', 'Paper', 0)] })
    });
    assert.equal(first.app.startForm, undefined);
    assert.match(find('Starts with a form').why, /normal chat/);
  });

  it('leaves a field type it does not know unrecognised', async () => {
    const { rows } = await convertFiles({
      'agent.json': got({ inputType: 'STRUCTURED', inputFields: [field('SIGNATURE', 'Sign', 0)] })
    });
    assert.ok(rows.some(row => row.unknown && row.preview === 'SIGNATURE'));
  });
});

describe('Langdock: files', () => {
  const list = {
    status: 'success',
    result: [
      knowledgeFile(FILE_A, 'prices.txt', { url: 'https://example.com/prices' }),
      knowledgeFile(FILE_B, 'rules.txt', { syncParams: { source: 'drive' } })
    ]
  };
  const folders = {
    status: 'success',
    result: {
      folders: [
        {
          id: FOLDER,
          name: 'Price lists',
          description: null,
          createdAt: DATE,
          updatedAt: DATE,
          fileCount: 3,
          role: 'USER'
        }
      ]
    }
  };

  it('finds downloaded knowledge files by name and names the missing ones', async () => {
    const { first, rows, find, totals } = await convertFiles({
      'agent.json': got({ knowledgeFolderIds: [FOLDER] }),
      'folders.json': folders,
      [`knowledge-${FOLDER}.json`]: list,
      'downloads/prices.txt': 'A costs 1'
    });
    assert.deepEqual(
      first.project.files.map(({ name }) => name),
      ['prices.txt']
    );
    assert.equal(rows.find(row => row.file === 'downloads/prices.txt').outcome, 'moved');
    assert.equal(find('File rules.txt').outcome, 'lost');
    const base = rows.find(row => row.path === '/agent/knowledgeFolderIds/0');
    assert.equal(base.outcome, 'lost');
    assert.match(base.why, /Missing in the upload: rules\.txt\. .*: 2\./);
    assert.equal(find('Original address').outcome, 'lost');
    assert.equal(find('Automatic update').outcome, 'lost');
    assert.ok(rows.some(row => /counts 3 files/.test(row.why)));
    assert.equal(totals.unknown, 0);
  });

  it('gives a shared knowledge base to each agent', async () => {
    const { results } = await convertFiles({
      'one.json': got({ knowledgeFolderIds: [FOLDER] }),
      'two.json': got({ id: HELPER, name: 'Second', knowledgeFolderIds: [FOLDER] }),
      'list.json': list,
      'prices.txt': 'A costs 1',
      'rules.txt': 'Be fair'
    });
    assert.deepEqual(
      results.map(({ project }) => project.files.length),
      [2, 2]
    );
  });

  it('keeps files of the same name in two knowledge bases apart', async () => {
    const other = '33333333-3333-4333-8333-333333333334';
    const { results } = await convertFiles({
      'one.json': got({ knowledgeFolderIds: [FOLDER] }),
      'two.json': got({ id: HELPER, name: 'Second', knowledgeFolderIds: [other] }),
      [`${FOLDER}.json`]: { status: 'success', result: [knowledgeFile(FILE_A, 'a.txt')] },
      [`${other}.json`]: { status: 'success', result: [knowledgeFile(FILE_B, 'a.txt')] },
      [`${other}/a.txt`]: 'second',
      [`${FOLDER}/a.txt`]: 'first'
    });
    const text = ({ project }) => new TextDecoder().decode(project.files[0].bytes);
    assert.deepEqual(results.map(text), ['first', 'second']);
  });

  it('reports attached files, which the API only numbers', async () => {
    const { find } = await convertFiles({ 'agent.json': got({ attachments: [ATTACHMENT] }) });
    assert.equal(find('Attached files (1)').outcome, 'lost');
  });

  it('takes attached files from a folder named like the agent', async () => {
    const { results, find } = await convertFiles({
      'one.json': got({ attachments: [ATTACHMENT] }),
      'two.json': got({ id: HELPER, name: 'Second', attachments: [FILE_A] }),
      'Support intake/handbook.txt': 'Hello',
      'elsewhere/who.txt': 'Whose?'
    });
    assert.deepEqual(
      results[0].project.files.map(({ name }) => name),
      ['handbook.txt']
    );
    assert.equal(results[1].project, null);
    assert.match(find('File who.txt').why, /which agent/);
  });

  it('says that it guessed when there is only one agent', async () => {
    const { rows } = await convertFiles({
      'agent.json': got({ attachments: [ATTACHMENT] }),
      'handbook.txt': 'Hello'
    });
    const row = rows.find(candidate => candidate.file === 'handbook.txt');
    assert.equal(row.outcome, 'changed');
    assert.match(row.why, /only agent/);
  });

  it('does not take a file nobody asked for', async () => {
    const { first, rows } = await convertFiles({ 'agent.json': got(), 'notes.txt': 'Hello' });
    assert.equal(first.project, null);
    assert.equal(rows.find(row => row.file === 'notes.txt').unknown, true);
  });
});

describe('Langdock: tools', () => {
  const integration = (integrationType, more) => ({
    id: `integration-${integrationType}`,
    name: `${integrationType} system`,
    description: 'Text',
    iconUrl: null,
    authType: 'API_KEY',
    integrationType,
    serverUrl: null,
    agentCardUrl: null,
    ...more
  });
  const action = (id, name) => ({
    id,
    name,
    description: 'Does it',
    kind: 'VIEW',
    requiresConfirmation: false
  });
  const all = {
    integrations: [
      integration('MCP', {
        buildByLangdock: false,
        serverUrl: 'https://mcp.example.com/mcp',
        actions: [action(MCP_ACTION, 'Look up')]
      }),
      integration('API', { buildByLangdock: false, actions: [action(API_ACTION, 'Create')] }),
      integration('A2A', {
        buildByLangdock: false,
        agentCardUrl: 'https://a2a.example.com/card',
        actions: [action(A2A_ACTION, 'Ask')]
      })
    ]
  };
  const withActions = got({
    actions: [MCP_ACTION, API_ACTION, A2A_ACTION, UNKNOWN_ACTION].map(actionId => ({
      actionId,
      requiresConfirmation: true
    }))
  });

  it('moves the address of an MCP server and reports the other actions', async () => {
    const { first, find, totals } = await convertFiles({
      'agent.json': withActions,
      'integrations.json': all
    });
    assert.deepEqual(
      first.integrations.map(({ mcp }) => mcp.url),
      ['https://mcp.example.com/mcp']
    );
    assert.equal(find('Action Look up (MCP system)').outcome, 'manual');
    assert.match(find('Look up (MCP system): ask').why, /asked first/);
    assert.equal(find('Action Create (API system)').outcome, 'lost');
    assert.equal(find('Action Ask (A2A system)').outcome, 'manual');
    assert.match(find(`Action ${UNKNOWN_ACTION}`).why, /only has the number/);
    assert.equal(totals.unknown, 0);
  });

  it('keeps code and sign-in values out of the report', async () => {
    const detail = {
      integration: integration('API', {
        authTestCode: 'SECRET-1',
        authFields: [],
        oauthClient: { scopes: null, authFieldValues: { client: 'SECRET-2' } },
        actions: [{ ...action(API_ACTION, 'Create'), code: 'SECRET-3', inputFields: [] }],
        triggers: [{ name: 'New', webhookConfig: { token: 'SECRET-4' } }]
      })
    };
    const { rows } = await convertFiles({
      'agent.json': withActions,
      'integration.json': detail
    });
    assert.ok(!JSON.stringify(rows).includes('SECRET'));
  });

  it('names skills, workflows and subagents', async () => {
    const { rows, find, totals, first } = await convertFiles({
      'agent.json': got({
        skillIds: [SKILL],
        workflowIds: [WORKFLOW],
        subAgents: [{ agentId: HELPER, requiresConfirmation: false }]
      }),
      'helper.json': got({ id: HELPER, name: 'Writer' }),
      'skill.json': {
        skill: {
          id: SKILL,
          name: 'Tone of voice',
          slug: 'tone',
          description: 'How to write',
          instructions: 'Be kind',
          integrationIds: [],
          createdAt: DATE,
          updatedAt: DATE
        },
        files: [
          { path: 'a/ref.md', sizeBytes: 3, extension: '.md', hasScript: false, sha256: 'ab' },
          { path: 'b.bin', sizeBytes: 3, extension: '.bin', hasScript: false, sha256: 'cd' }
        ]
      },
      'a/ref.md': 'abc',
      'workflow.json': {
        workflow: {
          id: WORKFLOW,
          name: 'Nightly',
          accessRole: 'user',
          createdBy: 'x',
          hasPublishedVersion: true
        }
      }
    });
    const skill = rows.find(row => row.path === '/agent/skillIds/0');
    assert.equal(skill.what, 'Skill Tone of voice');
    assert.equal(skill.outcome, 'manual');
    assert.equal(find('Workflow Nightly').outcome, 'lost');
    assert.match(find('Subagent Writer').why, /imported as an app of its own/);
    assert.equal(find('Skill file a/ref.md').outcome, 'manual');
    assert.equal(find('Skill file b.bin').outcome, 'lost');
    assert.equal(totals.unknown, 0);
    assert.equal(first.app.system.en, INSTRUCTIONS);
  });
});

describe('Langdock: lists and tests', () => {
  const listed = (id, name, more = {}) => ({
    id,
    name,
    description: 'Sorts new requests',
    emojiIcon: null,
    model: 'gpt-5-mini',
    inputType: 'PROMPT',
    owner: null,
    sharedInWorkspace: true,
    disabled: false,
    createdAt: DATE,
    updatedAt: DATE,
    ...more
  });

  it('reports agents that are only in the list, and further pages', async () => {
    const { results, find, totals } = await convertFiles({
      'list.json': {
        agents: [listed(AGENT, 'Support intake', { disabled: true }), listed(HELPER, 'Forgotten')],
        nextCursor: HELPER
      },
      'agent.json': got()
    });
    assert.equal(results.length, 1);
    assert.equal(find('Agent Forgotten').outcome, 'lost');
    assert.equal(find('More pages').outcome, 'manual');
    assert.equal(find('Disabled').outcome, 'manual');
    assert.match(find('Sharing').why, /everyone in the workspace/);
    assert.equal(totals.unknown, 0);
  });

  it('gives a list alone a report without apps', async () => {
    const { results, find } = await convertFiles({
      'list.json': { agents: [listed(AGENT, 'Support intake')] }
    });
    assert.equal(results.length, 0);
    assert.equal(find('Agent Support intake').outcome, 'lost');
  });

  it('describes who could use an agent without counting it as moved', async () => {
    const { find } = await convertFiles({
      'agent.json': got({
        access: {
          users: [{ id: 'u', role: 'user' }],
          groups: [
            { id: 'g', role: 'user' },
            { id: 'h', role: 'editor' }
          ],
          workspace: null,
          sharingManagedByAdmin: false
        }
      })
    });
    assert.equal(find('Sharing').outcome, 'manual');
    assert.match(
      find('Sharing').why,
      /1 person \(u as user\), 2 groups \(g as user, h as editor\)/
    );
  });

  it('keeps old answers of a test run for the comparison', async () => {
    const result = (input, output, status = 'COMPLETED') => ({
      id: 'r',
      testCaseId: 'c',
      status,
      passed: true,
      input,
      output,
      grades: null,
      trajectory: null,
      usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      durationMs: 5,
      errorMessage: null,
      startedAt: DATE,
      completedAt: DATE,
      createdAt: DATE,
      updatedAt: DATE
    });
    const { first, totals } = await convertFiles({
      'agent.json': got({
        inputType: 'STRUCTURED',
        inputFields: [field('TEXT', 'City name', 0)]
      }),
      'evals.json': {
        evals: [
          {
            id: EVAL,
            agentId: AGENT,
            name: 'Basics',
            description: null,
            graders: { keywordEnabled: true, judgeEnabled: false, toolCallEnabled: false },
            defaultRunMode: 'SAFE',
            gradingModelId: null,
            testCaseCount: 3,
            createdAt: DATE,
            updatedAt: DATE
          }
        ]
      },
      'run.json': {
        run: {
          id: 'run',
          evalId: EVAL,
          status: 'COMPLETED',
          target: { type: 'DRAFT', versionId: null, draftBaseVersionId: null },
          runMode: 'SAFE',
          gradingModelId: null,
          summary: { totalCases: 3 },
          createdAt: DATE,
          updatedAt: DATE,
          results: [
            result({ promptText: 'Hi?', fieldInputs: null }, 'Hello'),
            result({ promptText: null, fieldInputs: { city_name: 'Ulm' } }, 'A city'),
            result({ promptText: 'Hm?', fieldInputs: null }, null, 'ERRORED')
          ]
        }
      }
    });
    assert.deepEqual(
      first.pastAnswers.map(({ question, answer, variables }) => [question, answer, variables]),
      [
        ['Hi?', 'Hello', undefined],
        ['City name: Ulm', 'A city', { city_name: 'Ulm' }]
      ]
    );
    assert.equal(totals.unknown, 0);
  });
});

describe('Langdock: the undocumented ZIP and other products', () => {
  it('reads an agent in a ZIP and shows the rest as not recognised', async () => {
    const zip = new JSZip();
    zip.file(
      'bundle/agent.yaml',
      yaml.dump({
        version: 1,
        agent: {
          name: 'Support intake',
          instruction: INSTRUCTIONS,
          creativity: 0.7,
          inputType: 'PROMPT',
          conversationStarters: ['Hi'],
          webSearchEnabled: false
        }
      })
    );
    zip.file('bundle/manifest.json', JSON.stringify({ formatVersion: 3 }));
    zip.file('bundle/files/handbook.pdf', 'x');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const { first, rows } = await convert([{ name: 'agent.zip', bytes }]);
    assert.equal(first.app.system.en, INSTRUCTIONS);
    assert.deepEqual(
      rows
        .filter(row => row.unknown)
        .map(({ file, path }) => file + path)
        .sort(),
      [
        'bundle/agent.yaml/version',
        'bundle/files/handbook.pdf',
        'bundle/manifest.json/formatVersion'
      ]
    );
  });

  it('leaves other files alone and never throws', async () => {
    assert.equal(await detects({ 'a.json': 'not json', 'b.yaml': ': : :', 'c.txt': 'x' }), false);
    assert.equal(await detects({ 'a.json': [null, 1, { name: 'x', instructions: 'y' }] }), false);
    assert.equal(
      await detects({
        'librechat.json': {
          name: 'x',
          instructions: 'y',
          conversation_starters: [],
          tools: [],
          model: 'm'
        }
      }),
      false
    );
    assert.equal(
      await detects({ 'gpt.json': { gizmo: { id: 'g-1', display: { name: 'x' } }, tools: [] } }),
      false
    );
  });
});

describe('Langdock: lines an admin can use', () => {
  const OTHER = '33333333-3333-4333-8333-333333333334';
  const folder = (id, name) => ({ id, name, fileCount: 1, role: 'USER' });
  const listOfFiles = (...files) => ({ status: 'success', result: files });
  const two = {
    'one.json': got({ knowledgeFolderIds: [FOLDER] }),
    'two.json': got({ id: HELPER, name: 'Second', knowledgeFolderIds: [OTHER] }),
    'folders.json': { result: { folders: [folder(FOLDER, 'HR'), folder(OTHER, 'HR rates')] } }
  };
  const textOf = ({ project }) => project && new TextDecoder().decode(project.files[0].bytes);

  it('says whose an unknown field is', async () => {
    const { rows } = await convertFiles({
      'agent.json': got({ actions: [{ actionId: MCP_ACTION, retries: 3 }], zodiacSign: 'Leo' })
    });
    const unknown = rows.filter(row => row.unknown);
    assert.deepEqual(
      unknown.map(({ assistant, what }) => [assistant, what]),
      [
        [AGENT, 'actions › no. 1 › retries'],
        [AGENT, 'zodiacSign']
      ]
    );
  });

  it('names people it knows and says where to find the others', async () => {
    const access = {
      users: [
        { id: 'u-1', role: 'editor' },
        { id: 'u-2', role: 'user' }
      ],
      groups: [],
      workspace: null,
      sharingManagedByAdmin: true
    };
    const owner = { id: 'u-1', name: 'A', email: 'a@example.com' };
    const { rows } = await convertFiles({ 'agent.json': got({ access, owner }) });
    const { why } = rows.find(row => row.what === 'Sharing' && row.why);
    assert.match(why, /a@example\.com as editor, u-2 as user/);
    assert.match(why, /numbers only/);
    assert.match(why, /administrator managed/);
  });

  it('joins a list of files by the longest name of a knowledge base', async () => {
    const { results } = await convertFiles({
      ...two,
      'HR_rates files.json': listOfFiles(knowledgeFile(FILE_B, 'b.txt')),
      'hr.json': listOfFiles(knowledgeFile(FILE_A, 'a.txt')),
      'a.txt': 'first',
      'b.txt': 'second'
    });
    assert.deepEqual(results.map(textOf), ['first', 'second']);
  });

  it('says that a list is there when it cannot tell whose it is', async () => {
    const { rows } = await convertFiles({
      ...two,
      'chris.json': listOfFiles(knowledgeFile(FILE_A, 'a.txt'))
    });
    const line = rows.find(row => row.path === '/agent/knowledgeFolderIds/0');
    assert.match(line.why, /chris\.json/);
    assert.doesNotMatch(line.why, /only has the number/);
  });

  it('takes no file of another knowledge base and none of two different ones', async () => {
    const lists = {
      [`${FOLDER}.json`]: listOfFiles(knowledgeFile(FILE_A, 'a.txt')),
      [`${OTHER}.json`]: listOfFiles(knowledgeFile(FILE_B, 'a.txt'))
    };
    const one = await convertFiles({ ...two, ...lists, 'HR rates/a.txt': 'second' });
    assert.deepEqual(one.results.map(textOf), [null, 'second']);
    assert.match(one.find('File a.txt').why, /another knowledge base/);
    const unclear = await convertFiles({ ...two, ...lists, 'x/a.txt': '1', 'y/a.txt': '2' });
    assert.deepEqual(unclear.results.map(textOf), [null, null]);
    assert.match(unclear.find('File a.txt').why, /different files/);
  });

  it('finds a renamed copy and says so', async () => {
    const { first, rows } = await convertFiles({
      'agent.json': got({ knowledgeFolderIds: [FOLDER] }),
      [`${FOLDER}.json`]: listOfFiles(knowledgeFile(FILE_A, 'Price list.txt')),
      'Price_list (1).txt': 'A costs 1'
    });
    assert.equal(first.project.files.length, 1);
    const line = rows.find(row => row.file === 'Price_list (1).txt');
    assert.equal(line.outcome, 'changed');
    assert.match(line.why, /Check that it is the right file/);
  });

  it('keeps a disabled agent off', async () => {
    const disabled = {
      id: AGENT,
      name: 'Support intake',
      inputType: 'PROMPT',
      sharedInWorkspace: false,
      disabled: true
    };
    const { first, find } = await convertFiles({
      'agent.json': got(),
      'list.json': { agents: [disabled] }
    });
    assert.equal(first.app.enabled, false);
    assert.match(find('Disabled').why, /starts switched off/);
  });

  it('lists the OAuth settings of an integration without its keys', async () => {
    const { rows, find } = await convertFiles({
      'agent.json': got(),
      'integration.json': {
        integration: {
          id: 'i-1',
          name: 'Rooms',
          authType: 'OAUTH',
          integrationType: 'API',
          oauthClient: {
            scopes: ['rooms.read'],
            authorizationUrl: 'https://login.example.com/authorize',
            clientId: 'SECRET-1',
            authFieldValues: { url: 'SECRET-2' }
          }
        }
      }
    });
    const { why } = find('Integration Rooms: OAuth settings');
    assert.match(why, /rooms\.read/);
    assert.match(why, /login\.example\.com/);
    assert.doesNotMatch(JSON.stringify(rows), /SECRET/);
  });

  it('calls a cut-off file damaged', async () => {
    const { find } = await convertFiles({ 'agent.json': got(), 'more.json': '{"agent": {' });
    assert.match(find('File more.json').why, /damaged or cut off/);
  });
});

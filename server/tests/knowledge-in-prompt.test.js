// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat turn whose prompt holds every project's documents in full is offered
 * no knowledge tools: they would only return the text the model already has.
 * As soon as something is left to look up — a project searched, cut, with an
 * unreadable document or unavailable — and for every caller without a plan,
 * the tools are offered. The internal document ids the tools take are in the
 * prompt only together with them. Runs through `ChatService.prepareChatRequest`, the way
 * a chat turn is prepared.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import { bootstrapStorage, getStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { resolveGroupInheritance } from '../utils/authorization.js';
import { locateConfigFile } from '../utils/configFileLocation.js';
import { ProjectRepository } from '../services/projects/ProjectRepository.js';
import { setTextReader, evictItemText } from '../services/knowledge/ItemTextService.js';
import { evictProjectIndex } from '../services/knowledge/LocalKnowledgeProvider.js';
import { KNOWLEDGE_TOOL_IDS, isKnowledgeTool } from '../services/knowledge/knowledgeTools.js';
import {
  isKnowledgeInPrompt,
  renderProjectsBlock
} from '../services/knowledge/KnowledgeScopePlanner.js';
import { getToolsForApp } from '../services/tools/appTools.js';
import PromptService from '../services/PromptService.js';
import RequestBuilder, { UNTRUSTED_CONTENT_GUIDANCE } from '../services/chat/RequestBuilder.js';
import ChatService from '../services/chat/ChatService.js';

const ADA = { id: 'user-ada', name: 'Ada', groups: ['authenticated'] };
const ALL_TOOLS = [...KNOWLEDGE_TOOL_IDS].sort();
const TEXTS = {};
let scratch;
let small;
let large;
let broken;

function textItem(id, name, text, extra = {}) {
  TEXTS[id] = text;
  return {
    id,
    kind: 'upload',
    name,
    ref: { contentType: 'text/markdown' },
    storage: 'text',
    pinned: false,
    status: 'ready',
    error: null,
    text: {
      blobKey: `${id}__v1`,
      bytes: text.length,
      chars: text.length,
      tokens: Math.ceil(text.length / 4),
      sha256: id,
      format: 'test',
      key: { provider: 'test', keyId: 'k', wrapped: 'x' },
      extractedAt: '2026-10-20T10:00:00Z',
      original: { contentType: 'text/markdown', bytes: text.length }
    },
    provenance: {
      origin: 'uploaded',
      by: { id: ADA.id, name: ADA.name },
      at: '2026-10-20T10:00:00Z'
    },
    snapshotAt: null,
    createdAt: '2026-10-20T10:00:00Z',
    updatedAt: '2026-10-20T10:00:00Z',
    ...extra
  };
}

const LONG = `# Handbook\n\n${Array.from(
  { length: 40 },
  (_, index) =>
    `## Chapter ${index + 1}\n${'The handbook describes many routine office matters in detail. '.repeat(12)}\n`
).join('\n')}`;

before(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-knowledge-in-prompt-'));
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(scratch, 'data'), flushIntervalMs: 25 }
    }
  });
  const users = { [ADA.id]: { ...ADA, username: 'ada', active: true } };
  const usersFile = path.join(scratch, 'users.json');
  await fs.writeFile(usersFile, JSON.stringify({ users }), 'utf8');
  configCache.setCacheEntry(locateConfigFile(usersFile).cacheKey, { users, metadata: {} });
  configCache.setCacheEntry('config/platform.json', {
    defaultLanguage: 'en',
    localAuth: { usersFile },
    anonymousAuth: { enabled: false }
  });
  configCache.setCacheEntry('config/features.json', { projects: true, userProjects: true });
  configCache.setCacheEntry(
    'config/groups.json',
    resolveGroupInheritance({
      groups: {
        authenticated: {
          id: 'authenticated',
          name: 'Authenticated',
          permissions: { apps: ['*'], models: ['*'], projects: true }
        },
        anonymous: { id: 'anonymous', name: 'Anonymous', permissions: { apps: [] } }
      }
    })
  );
  configCache.setCacheEntry('config/workflows.json', []);
  configCache.setCacheEntry('config/agents.json', []);
  configCache.setCacheEntry('config/projects.json', []);
  configCache.setCacheEntry('config/integrations.json', { integrations: {} });
  configCache.setCacheEntry('config/models.json', [
    {
      id: 'm',
      name: 'M',
      provider: 'openai',
      enabled: true,
      default: true,
      contextWindow: 8000,
      supportsTools: 'auto'
    }
  ]);
  setTextReader(async (_project, item) => {
    if (TEXTS[item.id] === undefined) throw new Error('no text');
    return TEXTS[item.id];
  });

  const provider = getStorage();
  const repo = new ProjectRepository({
    documents: provider.documents,
    blobs: provider.blobs,
    locks: provider.locks
  });
  const make = async (name, items) => {
    const project = await repo.createUser({ owner: ADA, content: { name } });
    return repo.mutate(project.id, stored => ({ ...stored, items }));
  };
  small = await make('Policies', [
    textItem('itm_policy', 'Policy.md', '# Policy\n\nPasswords have at least 14 characters.\n', {
      pinned: true
    }),
    textItem('itm_travel', 'Travel.md', '# Travel\n\nBook trains in second class.\n')
  ]);
  large = await make('Handbook', [textItem('itm_handbook', 'Handbook.md', LONG)]);
  broken = await make('Half read', [
    textItem('itm_notes', 'Notes.md', '# Notes\n\nThe printer is on floor 2.\n'),
    textItem('itm_failed', 'Failed.md', 'never read', { status: 'failed', text: null })
  ]);
});

after(async () => {
  setTextReader(null);
  evictItemText();
  evictProjectIndex();
  await shutdownStorageBootstrap();
  await fs.rm(scratch, { recursive: true, force: true });
});

/** A prepared turn of an app with these project links. */
async function prepare(projects) {
  const app = {
    id: 'desk',
    name: { en: 'Desk' },
    description: { en: 'Answers from projects' },
    system: { en: 'You help.' },
    enabled: true,
    projects
  };
  configCache.setCacheEntry('config/apps.json', [app]);
  const requestBuilder = new RequestBuilder();
  requestBuilder.apiKeyVerifier = {
    verifyApiKey: async () => ({ success: true, apiKey: 'k' })
  };
  const result = await new ChatService({ requestBuilder }).prepareChatRequest({
    appId: app.id,
    modelId: 'm',
    messages: [{ role: 'user', content: 'How long is a password?' }],
    language: 'en',
    user: ADA,
    chatId: 'chat-in-prompt'
  });
  assert.equal(result.success, true, result.error?.message);
  return {
    knowledgeTools: result.data.tools
      .map(tool => tool.id)
      .filter(isKnowledgeTool)
      .sort(),
    modes: result.data.knowledgeScope?.projects.map(project => project.mode),
    scope: result.data.knowledgeScope,
    system: result.data.llmMessages.find(message => message.role === 'system').content
  };
}

describe('projects the prompt holds in full', () => {
  for (const mode of ['auto', 'context']) {
    it(`offers no knowledge tools for a project in ${mode} mode that fits`, async () => {
      const turn = await prepare([{ id: small.id, mode }]);
      assert.deepEqual(turn.modes, ['loaded'], 'the turn still reports its scope');
      assert.equal(turn.scope.projects[0].contributed, true);
      assert.match(turn.system, /at least 14 characters/);
      assert.deepEqual(turn.knowledgeTools, []);
      assert.doesNotMatch(turn.system, /knowledge_(search|read|list)/);
      assert.ok(
        turn.system.includes(UNTRUSTED_CONTENT_GUIDANCE),
        'the documents are still text of third parties'
      );
      assert.doesNotMatch(turn.system, /itm_/, 'no internal document id');
      assert.match(turn.system, /<document name="Policy\.md"/, 'the name stays');
    });
  }

  it('offers none beside a project that gives its pinned documents only', async () => {
    const turn = await prepare([
      { id: small.id, mode: 'pinned' },
      { id: broken.id, mode: 'pinned' }
    ]);
    assert.deepEqual(turn.modes, ['pinned', 'pinned']);
    assert.deepEqual(turn.knowledgeTools, []);
    assert.doesNotMatch(turn.system, /itm_/);
  });
});

describe('projects with something left to look up', () => {
  it('offers the tools for a project that does not fit', async () => {
    const turn = await prepare([{ id: large.id, mode: 'auto' }]);
    assert.deepEqual(turn.modes, ['searched']);
    assert.deepEqual(turn.knowledgeTools, ALL_TOOLS);
  });

  it('offers the tools for a project cut at the hard limit', async () => {
    const turn = await prepare([{ id: large.id, mode: 'context' }]);
    assert.ok(turn.scope.projects[0].cut > 0, 'the document was cut');
    assert.deepEqual(turn.knowledgeTools, ALL_TOOLS);
    assert.match(turn.system, /itm_handbook/, 'the id to read the rest with');
  });

  it('offers the tools when one of two projects is searched', async () => {
    const turn = await prepare([
      { id: small.id, mode: 'auto' },
      { id: large.id, mode: 'tools' }
    ]);
    assert.deepEqual(turn.modes, ['loaded', 'searched']);
    assert.deepEqual(turn.knowledgeTools, ALL_TOOLS);
    assert.match(turn.system, /<document id="itm_policy" name="Policy\.md"/);
  });

  it('offers the tools when a document could not be read, so the model can name it', async () => {
    const turn = await prepare([{ id: broken.id, mode: 'auto' }]);
    assert.deepEqual(turn.modes, ['loaded']);
    assert.equal(turn.scope.projects[0].unavailable, 1);
    assert.deepEqual(turn.knowledgeTools, ALL_TOOLS);
  });

  it('offers the tools to a caller without a plan', async () => {
    const tools = await getToolsForApp({ id: 'desk', projects: [{ id: small.id }] }, 'en', {
      user: ADA
    });
    assert.deepEqual(
      tools
        .map(tool => tool.id)
        .filter(isKnowledgeTool)
        .sort(),
      ALL_TOOLS
    );
  });
});

describe('the source of a document in the prompt', () => {
  const doc = {
    id: 'itm_pdf',
    name: 'Terms.pdf',
    url: 'https://docs.example/terms?a=1&b="2"',
    snapshotAt: '2026-10-20T10:00:00Z'
  };
  const render = mode =>
    renderProjectsBlock({
      projects: [{ id: 'prj', name: 'Terms', mode, docs: [doc], injected: [{ doc, text: 'Text' }] }]
    });

  it('names its address and date when no tool can list them', () => {
    const block = render('loaded');
    assert.match(block, / url="https:\/\/docs\.example\/terms\?a=1&amp;b=&quot;2&quot;"/);
    assert.match(block, / snapshot="2026-10-20T10:00:00Z"/);
  });

  it('leaves them to knowledge_list while the tools are offered', () => {
    assert.doesNotMatch(render('searched'), / (url|snapshot)="/);
  });
});

describe('isKnowledgeInPrompt', () => {
  it('needs a project, and every one of them loaded or pinned', () => {
    assert.equal(isKnowledgeInPrompt(undefined), false);
    assert.equal(isKnowledgeInPrompt([]), false);
    assert.equal(isKnowledgeInPrompt([{ mode: 'loaded' }, { mode: 'pinned' }]), true);
    assert.equal(isKnowledgeInPrompt([{ mode: 'loaded' }, { mode: 'searched' }]), false);
    assert.equal(isKnowledgeInPrompt([{ mode: 'loaded' }, { mode: 'unavailable' }]), false);
  });

  it('reads a plan and its summary alike', () => {
    assert.equal(isKnowledgeInPrompt([{ mode: 'loaded', unavailable: [] }]), true);
    assert.equal(isKnowledgeInPrompt([{ mode: 'loaded', unavailable: [{}] }]), false);
    assert.equal(isKnowledgeInPrompt([{ mode: 'loaded', unavailable: 1 }]), false);
  });
});

describe('PromptService.peekKnowledgeScope', () => {
  it('leaves the scope for the one who takes it', () => {
    const summary = { projects: [{ mode: 'loaded' }] };
    PromptService.trackKnowledgeScope('prep-peek', summary);
    assert.equal(PromptService.peekKnowledgeScope('prep-peek'), summary);
    assert.equal(PromptService.takeKnowledgeScope('prep-peek'), summary);
    assert.equal(PromptService.peekKnowledgeScope('prep-peek'), null);
    assert.equal(PromptService.peekKnowledgeScope(null), null);
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Deleting a user reaches every store filed under the user.
 *
 * Two halves:
 *
 * - **Coverage.** Every namespace of `server/storage/namespaces.js` has a row in
 *   `namespaceErasure.table.js`: the cleanup step that removes a user's part of
 *   it, or why nothing of a user is in it. A namespace filed under a user
 *   cannot be exempted. A new store without a row fails here.
 * - **Scan.** Every namespace filed under a user is seeded for two users
 *   through its own store, the whole cleanup runs for one of them, and then
 *   every runtime namespace is read: nothing is filed under the deleted user
 *   any more, and the other user's documents are all still there.
 *
 * Native-ESM jest (`NODE_OPTIONS=--experimental-vm-modules`).
 */

import { jest } from '@jest/globals';
import os from 'os';
import path from 'path';
import { mkdtempSync } from 'fs';

const state = {
  rootDir: mkdtempSync(path.join(os.tmpdir(), 'ihub-erasure-coverage-')),
  platform: {}
};

jest.unstable_mockModule('../pathUtils.js', () => ({
  getRootDir: () => state.rootDir
}));

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => state.platform,
    get: () => null,
    setCacheEntry: () => undefined,
    getFeatures: () => ({}),
    getApps: () => ({ data: [] }),
    getModels: () => ({ data: [] }),
    getGroups: () => ({ data: {} })
  }
}));

jest.unstable_mockModule('../configSync.js', () => ({
  announceConfigChange: () => undefined
}));

const { RUNTIME_NAMESPACES, BLOB_NAMESPACES } = await import('../storage/namespaces.js');
const { USER_CLEANUP_STEPS, cleanUpDeletedUser } = await import('../services/userDeletion.js');
const { RUNTIME_ERASURE_TABLE, BLOB_ERASURE_TABLE, erasureCoverageProblems } =
  await import('./namespaceErasure.table.js');

const runtimeNamespaces = Object.values(RUNTIME_NAMESPACES);
const blobNamespaces = Object.values(BLOB_NAMESPACES);
const stepNames = USER_CLEANUP_STEPS.map(step => step.name);

describe('the erasure table', () => {
  it('covers every runtime namespace with a step or a reasoned exemption', () => {
    expect(
      erasureCoverageProblems({
        namespaces: runtimeNamespaces,
        table: RUNTIME_ERASURE_TABLE,
        stepNames
      })
    ).toEqual([]);
  });

  it('covers every blob namespace', () => {
    expect(
      erasureCoverageProblems({
        namespaces: blobNamespaces,
        table: BLOB_ERASURE_TABLE,
        stepNames,
        parents: [...runtimeNamespaces, ...blobNamespaces]
      })
    ).toEqual([]);
  });

  it('names every step of the cleanup at least once', () => {
    // A step no row names removes a store the table does not know about.
    const named = new Set(
      [...Object.values(RUNTIME_ERASURE_TABLE), ...Object.values(BLOB_ERASURE_TABLE)].map(
        row => row.step
      )
    );
    // Steps without a namespace of their own: what they remove is outside the
    // storage provider (files, the clients file, memory), or they stop
    // something whose record another step removes.
    const noNamespace = {
      personalApiKeys: 'the OAuth clients file',
      oauthConnections: 'consent and refresh token files',
      integrationTokens: 'token files under contents/integrations',
      mcpConnections: "this worker's MCP connection pool",
      shortLinks: 'the short link store',
      usageLimitCounters: 'contents/data/quota-usage.json',
      workflowExecutions: 'cancels the executions whose state workflowState removes'
    };
    expect(stepNames.filter(name => !named.has(name) && !noNamespace[name])).toEqual([]);
  });

  it('fails for a namespace that is in no step and not exempted', () => {
    expect(
      erasureCoverageProblems({
        namespaces: ['chats', 'new-store'],
        table: { chats: { filedUnder: 'user', step: 'chats' } },
        stepNames
      })
    ).toEqual(['new-store: in no cleanup step and not exempted']);
  });

  it('fails for an exemption of a namespace filed under a user', () => {
    expect(
      erasureCoverageProblems({
        namespaces: ['new-store'],
        table: {
          'new-store': {
            filedUnder: 'user',
            exempt: 'Kept for the audit, which needs the records for years.'
          }
        },
        stepNames
      })
    ).toEqual(['new-store: filed under a user, so it cannot be exempted; name its cleanup step']);
  });

  it('fails for an exemption without a reason, a step that does not exist, and a stale row', () => {
    expect(
      erasureCoverageProblems({
        namespaces: ['a', 'b'],
        table: {
          a: { filedUnder: 'system', exempt: 'none' },
          b: { filedUnder: 'user', step: 'noSuchStep' },
          gone: { filedUnder: 'system', exempt: 'A store that was removed long ago.' }
        },
        stepNames
      })
    ).toEqual([
      'a: an exemption needs its reason',
      "b: names the step 'noSuchStep', which USER_CLEANUP_STEPS does not have",
      'gone: has a row but is not a declared namespace'
    ]);
  });

  it('fails for a namespace filed under a parent that is exempted instead of removed with it', () => {
    expect(
      erasureCoverageProblems({
        namespaces: ['chats', 'chat-parts'],
        table: {
          chats: { filedUnder: 'user', step: 'chats' },
          'chat-parts': { filedUnder: 'chats', exempt: 'They go with the chat, more or less.' }
        },
        stepNames
      })
    ).toEqual(['chat-parts: filed under chats, so it goes with it; name that cleanup step']);
  });
});

/**
 * Seeds for every namespace filed under a user: `seed(owner)` stores one of the
 * owner's records through the store that owns the namespace. Every namespace
 * the table files under a user has one; the scan below checks that.
 */
const ALICE = 'alice';
const BOB = 'bob';

const person = id => ({ id, name: id });

const seeders = {};
const defineSeed = (namespaces, seed) => {
  for (const ns of [].concat(namespaces)) seeders[ns] = seed;
};

describe('the scan after a user deletion', () => {
  let storage;
  let documents;

  beforeAll(async () => {
    const { startTestStorage } = await import('./helpers/testStorage.js');
    storage = await startTestStorage({ prefix: 'ihub-erasure-scan-' });
    documents = storage.provider.documents;
  });

  afterAll(async () => {
    await storage?.stop();
  });

  /** Every document of every runtime namespace, by namespace. */
  async function everything() {
    const { walkDocuments } = await import('../storage/walk.js');
    const all = {};
    for (const ns of runtimeNamespaces) {
      all[ns] = [];
      for await (const doc of walkDocuments(documents, ns, { includeData: true })) {
        all[ns].push(doc);
      }
    }
    return all;
  }

  /** Whether a document is filed under, or names, a user. */
  const belongsTo = (ownerIds, userId) => doc =>
    ownerIds.includes(doc.ownerId) ||
    doc.ownerId === `user:${userId}` ||
    JSON.stringify(doc.data ?? null).includes(`"${userId}"`);

  async function seedAll() {
    // Chats: the chat, its transcript, an artifact, an uploaded file and its evidence.
    defineSeed(['chats', 'chat-messages', 'chat-files', 'chat-evidence'], async owner => {
      const { getChatRepository } = await import('../services/chat/ChatRepository.js');
      const { getChatEvidenceRepository } =
        await import('../services/chat/ChatEvidenceRepository.js');
      const chats = getChatRepository();
      const chatId = `chat-${owner}`;
      await chats.ensureChat({ chatId, ownerId: owner, appId: 'chat' });
      await chats.appendMessage(chatId, { id: `m-${owner}`, role: 'user', content: 'Hello' });
      await documents.put(
        RUNTIME_NAMESPACES.chatFiles,
        `chat__${chatId}__file1`,
        { id: 'file1', ownerId: owner, scope: { type: 'chat', id: chatId } },
        { ownerId: owner }
      );
      await getChatEvidenceRepository().writeRecord(
        'chat',
        chatId,
        { messageId: `m-${owner}` },
        new Map(),
        { ownerId: owner }
      );
    });
    defineSeed('chat-share-recipients', async owner => {
      const other = owner === ALICE ? BOB : ALICE;
      await documents.put(
        RUNTIME_NAMESPACES.chatShareRecipients,
        `share-of-${other}__${owner}`,
        { shareId: `share-of-${other}`, chatId: `chat-${other}`, recipientId: owner },
        { ownerId: owner }
      );
    });
    // Prompts: an own prompt, a preference, and a share of the other user's prompt.
    defineSeed(['user-prompts', 'prompt-preferences', 'user-prompt-shares'], async owner => {
      const { getUserPromptRepository } =
        await import('../services/prompts/UserPromptRepository.js');
      const prompts = getUserPromptRepository();
      const mine = await prompts.create({
        owner: person(owner),
        content: { name: 'Mine', prompt: 'Say hello.' }
      });
      await prompts.setPreferences(owner, { favorites: [mine.id] });
      const other = owner === ALICE ? BOB : ALICE;
      const theirs = await prompts.create({
        owner: person(`${other}-sharer`),
        content: { name: 'Shared', prompt: 'Say hi.' }
      });
      await prompts.setShares(theirs.id, [{ type: 'user', id: owner }], {
        actor: person(`${other}-sharer`)
      });
    });
    defineSeed(['user-skills', 'user-skill-shares'], async owner => {
      const { getUserSkillRepository } = await import('../services/skills/UserSkillRepository.js');
      const skills = getUserSkillRepository();
      await skills.create({
        owner: person(owner),
        content: { name: `skill-${owner}`, description: 'Helps.', instructions: 'Be kind.' }
      });
      const theirs = await skills.create({
        owner: person(`${owner}-colleague`),
        content: { name: `skill-of-${owner}-colleague`, description: 'Helps.', instructions: 'Be.' }
      });
      await skills.setShares(theirs.id, [{ type: 'user', id: owner }], {
        actor: person(`${owner}-colleague`)
      });
    });
    defineSeed('ai-acknowledgements', async owner => {
      const { getAiAcknowledgementRepository } =
        await import('../services/aiAcknowledgement/AiAcknowledgementRepository.js');
      await getAiAcknowledgementRepository().record(owner, {
        version: 1,
        textHash: 'a'.repeat(64),
        acknowledgedAt: new Date().toISOString()
      });
    });
    defineSeed(['user-apps', 'user-app-shares', 'user-app-revisions'], async owner => {
      const { getUserAppRepository } = await import('../services/userApps/UserAppRepository.js');
      const apps = getUserAppRepository();
      const content = {
        name: { en: 'Helper' },
        description: { en: 'Helps' },
        system: { en: 'Be kind.' },
        icon: 'sparkles',
        color: '#4F46E5',
        variables: [],
        starterPrompts: [],
        capabilities: { upload: false, webSearch: false, skills: false, integrations: [] }
      };
      await apps.create({
        owner: person(owner),
        ownerPrincipal: { userId: owner, groups: [] },
        content,
        language: 'en'
      });
      // A colleague's app the owner is a member of.
      const colleague = `${owner}-colleague`;
      const theirs = await apps.create({
        owner: person(colleague),
        ownerPrincipal: { userId: colleague, groups: [] },
        content: { ...content, name: { en: 'Shared helper' } },
        language: 'en'
      });
      await apps.setMembers(theirs.id, [{ type: 'user', id: owner, role: 'user' }], {
        actor: person(colleague)
      });
    });
    defineSeed('runs', async owner => {
      const { getRunSummaryRepository } =
        await import('../services/runtime/RunSummaryRepository.js');
      await getRunSummaryRepository().put({
        runId: `run-${owner}-workflow`,
        ownerId: owner,
        kind: 'workflow',
        status: 'completed',
        startedAt: new Date().toISOString()
      });
    });
    defineSeed('interactions', async owner => {
      const { default: interactionService } =
        await import('../services/loop/InteractionService.js');
      await interactionService.raise({
        runId: `run-${owner}-approval`,
        kind: 'approval',
        origin: 'tool',
        prompt: { message: 'May I send the mail?' },
        source: { principalId: owner, chatId: `chat-${owner}` }
      });
    });
    defineSeed('workflow-state', async owner => {
      const { getWorkflowStateRepository } =
        await import('../services/workflow/WorkflowStateRepository.js');
      await getWorkflowStateRepository().write(
        `wf-${owner}-done`,
        {
          executionId: `wf-${owner}-done`,
          workflowId: 'demo',
          status: 'completed',
          data: { _workflow: { startedBy: owner } }
        },
        { ownerId: owner }
      );
      // One that waits for a person: cancelled first, then removed.
      await getWorkflowStateRepository().write(
        `wf-${owner}-paused`,
        {
          executionId: `wf-${owner}-paused`,
          workflowId: 'demo',
          status: 'paused',
          currentNodes: ['approve'],
          completedNodes: ['start'],
          failedNodes: [],
          data: { _workflow: { startedBy: owner } },
          history: [],
          checkpoints: [],
          errors: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
          completedAt: null
        },
        { ownerId: owner }
      );
    });
    defineSeed('integration-conversations', async owner => {
      await documents.put(
        RUNTIME_NAMESPACES.integrationConversations,
        `chat-${owner}-ifinder`,
        { conversationId: 'c1', ownerId: owner, createdAt: Date.now() },
        { ownerId: owner }
      );
    });
    defineSeed(['a2a-tasks', 'a2a-contexts'], async owner => {
      const { getA2aTaskStore } = await import('../services/mcp/a2aTaskStore.js');
      const store = getA2aTaskStore();
      const message = { kind: 'message', role: 'user', parts: [{ kind: 'text', text: 'Hi' }] };
      await store.createTask({ ownerId: owner, skillId: 'app__chat', message });
      await store.appendToContext({
        contextId: 'default',
        ownerId: owner,
        skillId: 'app__chat',
        messages: [message]
      });
    });
    defineSeed('a2a-client-contexts', async owner => {
      const { A2aClientContextStore } = await import('../services/a2a/a2aClientContextStore.js');
      await new A2aClientContextStore().set(
        { userId: owner, chatId: `chat-${owner}`, agentId: 'remote' },
        { contextId: 'ctx-1' }
      );
    });
    defineSeed('mcp-tasks', async owner => {
      const { getMcpTaskStore } = await import('../services/mcp/mcpTaskStore.js');
      await getMcpTaskStore().create({ ownerId: owner, toolName: 'search' });
    });
    defineSeed(['scheduled-tasks', 'scheduled-task-runs', 'scheduled-task-memory'], async owner => {
      const taskId = `task-${owner}`;
      await documents.put(
        RUNTIME_NAMESPACES.scheduledTasks,
        taskId,
        { id: taskId, ownerId: owner, name: 'Daily', prompt: 'Summarize.' },
        { ownerId: owner }
      );
      await documents.put(
        RUNTIME_NAMESPACES.scheduledTaskRuns,
        `${taskId}__run1`,
        { id: 'run1', taskId, ownerId: owner, status: 'completed' },
        { ownerId: owner }
      );
      await documents.put(
        RUNTIME_NAMESPACES.scheduledTaskMemory,
        taskId,
        { taskId, ownerId: owner, body: 'Notes', version: 1 },
        { ownerId: owner }
      );
    });
    defineSeed(['user-projects', 'user-project-shares'], async owner => {
      const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
      const projects = getProjectRepository();
      const project = await projects.createUser({
        owner: person(owner),
        content: { name: { en: `Project of ${owner}` } }
      });
      // A colleague's project the owner is a member of.
      const colleague = `${owner}-colleague`;
      const theirs = await projects.createUser({
        owner: person(colleague),
        content: { name: { en: `Project of ${colleague}` } }
      });
      await projects.setMembers(theirs.id, [{ type: 'user', id: owner, role: 'user' }], {
        actor: person(colleague)
      });
      expect(project).toBeTruthy();
    });
    defineSeed('integration-connections', async owner => {
      await documents.put(
        RUNTIME_NAMESPACES.integrationConnections,
        `conn_${owner}`,
        {
          id: `conn_${owner}`,
          integration: 'jira',
          principal: { type: 'user', id: owner },
          status: 'connected'
        },
        { ownerId: owner }
      );
    });
    defineSeed('integration-preferences', async owner => {
      const { getIntegrationPreferencesRepository } =
        await import('../services/integrations/IntegrationPreferencesRepository.js');
      await getIntegrationPreferencesRepository().set(owner, 'chat', { webSearch: true });
    });
    defineSeed('integration-requests', async owner => {
      await documents.put(
        RUNTIME_NAMESPACES.integrationRequests,
        `ireq_${owner}`,
        { id: `ireq_${owner}`, definition: 'jira', requester: { id: owner }, status: 'open' },
        { ownerId: owner }
      );
    });
    defineSeed(['website-corpora', 'website-corpus-domains'], async owner => {
      const [{ getCorpusStore }, { getDomainStore }] = await Promise.all([
        import('../services/websiteCorpus/CorpusStore.js'),
        import('../services/websiteCorpus/DomainStore.js')
      ]);
      await getCorpusStore().create(owner, { name: 'Site', siteUrl: 'https://example.com' }, [
        'https://example.com/a'
      ]);
      await getDomainStore().request({
        host: `${owner}.example.com`,
        user: person(owner),
        reason: 'Docs'
      });
      // A host both asked for: the other user's request stays.
      await getDomainStore().request({
        host: 'shared.example.com',
        user: person(owner),
        reason: 'Docs'
      });
    });
    defineSeed('run-evidence', async owner => {
      const { getChatEvidenceRepository } =
        await import('../services/chat/ChatEvidenceRepository.js');
      await getChatEvidenceRepository().writeRecord(
        'run',
        `run-${owner}-api`,
        { runId: `run-${owner}-api` },
        new Map([['b'.repeat(64), '"x"']]),
        { ownerId: owner, maxContentBytes: 1000 }
      );
    });

    for (const seed of new Set(Object.values(seeders))) {
      await seed(BOB);
      await seed(ALICE);
    }
  }

  it('leaves nothing filed under the deleted user, and all of the other user', async () => {
    await seedAll();

    // Every namespace filed under a user is seeded here.
    const userFiled = Object.entries(RUNTIME_ERASURE_TABLE)
      .filter(([, row]) => row.filedUnder === 'user')
      .map(([ns]) => ns);
    expect(userFiled.filter(ns => !seeders[ns])).toEqual([]);

    const before = await everything();
    for (const ns of userFiled) {
      expect([ns, before[ns].filter(belongsTo([ALICE], ALICE)).length > 0]).toEqual([ns, true]);
    }
    const bobsBefore = Object.fromEntries(
      runtimeNamespaces.map(ns => [ns, before[ns].filter(belongsTo([BOB], BOB)).length])
    );

    const { resolvePrincipal } = await import('../services/loop/runIdentity.js');
    const pseudonym = (await resolvePrincipal({ id: ALICE }, { mode: 'pseudonymized' })).id;
    const outcome = await cleanUpDeletedUser({
      userId: ALICE,
      platform: { oauth: { clientsFile: path.join(state.rootDir, 'oauth-clients.json') } }
    });
    expect(outcome.failed).toEqual([]);
    expect(outcome.results.workflowExecutions).toEqual({ cancelled: 1 });
    expect(outcome.results.interactions).toEqual({ cancelled: 1, removed: 1 });

    const after = await everything();
    const left = {};
    for (const ns of runtimeNamespaces) {
      const found = after[ns].filter(belongsTo([ALICE, pseudonym], ALICE)).map(doc => doc.key);
      if (found.length > 0) left[ns] = found;
    }
    expect(left).toEqual({});

    const bobsAfter = Object.fromEntries(
      runtimeNamespaces.map(ns => [ns, after[ns].filter(belongsTo([BOB], BOB)).length])
    );
    expect(bobsAfter).toEqual(bobsBefore);
    // The other user's paused workflow still waits, and their approval is still pending.
    const { getWorkflowStateRepository } =
      await import('../services/workflow/WorkflowStateRepository.js');
    expect((await getWorkflowStateRepository().read('wf-bob-paused'))?.status).toBe('paused');
    const { default: interactionService } = await import('../services/loop/InteractionService.js');
    expect(await interactionService.listPending({ principalId: BOB })).toHaveLength(1);
  });
});

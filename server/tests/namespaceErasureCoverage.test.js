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
 * - **Scan.** Every namespace that can hold something of a person is seeded
 *   for two users through its own store (filed under the user, under one of
 *   their records, or under `system` but naming them), the whole cleanup runs
 *   for one of them, and then every runtime namespace is read: nothing is
 *   filed under the deleted user, names them or one of their records any
 *   more (except what a row `keeps` on purpose), and the other user's
 *   documents are all still there.
 *
 * Native-ESM jest (`NODE_OPTIONS=--experimental-vm-modules`).
 */

import { jest } from '@jest/globals';
import os from 'os';
import path from 'path';
import { mkdtempSync } from 'fs';
import { openGovernanceAccess } from './helpers/governanceAccess.js';
import { createHash } from 'crypto';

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
      workflowExecutions: 'cancels the executions whose state workflowState removes',
      pendingEvents: 'cancels the chat events whose documents the chats step removes'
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

  it('fails for a row that keeps something of a deleted user without saying why', () => {
    expect(
      erasureCoverageProblems({
        namespaces: ['decisions'],
        table: {
          decisions: {
            filedUnder: 'system',
            exempt: 'Decisions of admins about the catalog.',
            keeps: 'id'
          }
        },
        stepNames
      })
    ).toEqual(['decisions: what it keeps of a deleted user needs its reason']);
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
 * Seeds for every namespace that can hold something of a person: `seed(owner)`
 * stores one of the owner's records through the store that owns the namespace.
 * Every row of the table has one, except the few in {@link HOLDS_NO_PERSON};
 * the scan below checks that.
 */
const ALICE = 'alice';
const BOB = 'bob';

const person = id => ({ id, name: id, email: `${id}@example.com` });

const seeders = {};
const defineSeed = (namespaces, seed) => {
  for (const ns of [].concat(namespaces)) seeders[ns] = seed;
};

/**
 * Exempted namespaces nothing of a person can be seeded into, with the reason.
 * Every other row has a seeder: an exemption alone does not keep the scan out.
 */
const HOLDS_NO_PERSON = {
  'provenance-meta': 'one document: the installation id',
  'mcp-oauth-clients': "iHub's own registration at an MCP authorization server",
  'mcp-tool-catalog': 'the tool list of an MCP server',
  'runtime-imports': 'import markers of the stores',
  'user-cleanups':
    'written by startUserCleanup, which this scan does not use (user-deletion-cleanup.test.js)',
  fonts: 'what the font files an admin uploaded say about themselves',
  'run-pools': 'run ids and claim epochs of a pool, filed under nobody',
  announcements: 'what an admin wrote for everyone or some groups; no author, no reader',
  'guardrail-eval-runs': 'numbers and detector settings of evaluation runs on shipped sets',
  'guardrail-eval-sets': 'sample texts an admin wrote or uploaded, filed under no person',
  'trigger-nonces':
    'nonce hashes of webhook calls with webhook, task and run ids, swept when they expire'
};

/**
 * Keys of an owner's records that the documents filed under those records
 * carry (a chat, a workflow execution, a project): a document that names one
 * belongs to the owner even when it is filed under the record.
 */
const parentKeys = {
  [ALICE]: [`chat-${ALICE}`, `wf-${ALICE}-`],
  [BOB]: [`chat-${BOB}`, `wf-${BOB}-`]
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

  /**
   * Whether a document is filed under, or names, a user (by any of their ids)
   * or one of their records.
   */
  const belongsTo = (ids, userId) => doc => {
    const body = JSON.stringify(doc.data ?? null);
    return (
      ids.includes(doc.ownerId) ||
      doc.ownerId === `user:${userId}` ||
      ids.some(id => body.includes(`"${id}"`)) ||
      parentKeys[userId].some(key => doc.key.includes(key) || body.includes(key))
    );
  };

  async function seedAll() {
    // Chats: the chat, its transcript, an artifact, an uploaded file and its
    // evidence, and a share of it with the other user (the share, its frozen
    // transcript, and the marker that lists it for the other user).
    const chatParts = [
      'chats',
      'chat-messages',
      'chat-files',
      'chat-evidence',
      'chat-checkpoints',
      'artifacts',
      'chat-shares',
      'chat-share-messages',
      'chat-share-recipients',
      'agent-handoffs'
    ];
    defineSeed(chatParts, async owner => {
      const { getChatRepository } = await import('../services/chat/ChatRepository.js');
      const { getChatEvidenceRepository } =
        await import('../services/chat/ChatEvidenceRepository.js');
      const { getChatShareRepository } = await import('../services/chat/ChatShareRepository.js');
      const { getArtifactRepository } = await import('../services/artifacts/ArtifactRepository.js');
      const chats = getChatRepository();
      const chatId = `chat-${owner}`;
      await chats.ensureChat({ chatId, ownerId: owner, appId: 'chat' });
      await chats.appendMessage(chatId, { id: `m-${owner}`, role: 'user', content: 'Hello' });
      const artifact = await getArtifactRepository().put(
        { type: 'chat', id: chatId },
        { kind: 'image', mimeType: 'image/png', data: Buffer.from('png').toString('base64') }
      );
      expect(artifact).toBeTruthy();
      const other = owner === ALICE ? BOB : ALICE;
      await getChatShareRepository().createShare({
        chatId,
        ownerId: owner,
        identityMode: 'default',
        mode: 'users',
        recipients: [other],
        recipientDetails: [person(other)],
        messages: [{ id: `m-${owner}`, role: 'user', content: 'Hello' }]
      });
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
      const { getChatCheckpointStore } = await import('../services/chat/ChatCheckpointStore.js');
      await getChatCheckpointStore().append(chatId, {
        ownerId: owner,
        runId: `chat_${owner}`,
        digest: 'FACT | r1 | Hello',
        results: { r1: { name: 'web_search', args: {}, content: 'Hello' } }
      });
      // A conversation handed over to the chat, filed under it.
      const { getAgentHandoffStore } = await import('../services/agents/agentHandoff.js');
      await getAgentHandoffStore().put(chatId, {
        sourceChatId: `source-${owner}`,
        text: `## 1. Person\n\nHello from ${owner}`,
        messageCount: 1
      });
    });
    // Prompts: an own prompt, a preference, and a share of the other user's prompt.
    const promptParts = [
      'user-prompts',
      'user-prompt-versions',
      'prompt-preferences',
      'user-prompt-shares'
    ];
    defineSeed(promptParts, async owner => {
      const { getUserPromptRepository } =
        await import('../services/prompts/UserPromptRepository.js');
      const prompts = getUserPromptRepository();
      const mine = await prompts.create({
        owner: person(owner),
        content: { name: 'Mine', prompt: 'Say hello.' }
      });
      await prompts.setPreferences(owner, { favorites: [mine.id] });
      const theirs = await prompts.create({
        owner: person(`sharer-for-${owner}`),
        content: { name: 'Shared', prompt: 'Say hi.' }
      });
      await prompts.setShares(theirs.id, [{ type: 'user', id: owner }], {
        actor: person(`sharer-for-${owner}`)
      });
    });
    defineSeed(['user-skills', 'user-skill-versions', 'user-skill-shares'], async owner => {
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
    defineSeed(
      ['user-workflows', 'user-workflow-versions', 'user-workflow-shares'],
      async owner => {
        const { getUserWorkflowRepository } =
          await import('../services/userWorkflows/UserWorkflowRepository.js');
        const workflows = getUserWorkflowRepository();
        const content = {
          name: 'Weekly report',
          description: '',
          definition: { steps: [{ id: 'start', kind: 'start' }] }
        };
        await workflows.create({
          owner: person(owner),
          ownerPrincipal: { userId: owner, groups: [] },
          content
        });
        const theirs = await workflows.create({ owner: person(`${owner}-colleague`), content });
        await workflows.setShares(theirs.id, [{ type: 'user', id: owner, permission: 'use' }], {
          actor: person(`${owner}-colleague`)
        });
      }
    );
    defineSeed(
      [
        'user-agents',
        'agent-versions',
        'agent-chats',
        'agent-chats-by-person',
        'agent-memory',
        'agent-chat-text',
        'agent-lessons',
        'agent-member-memory',
        'agent-shares',
        'agent-user-settings',
        'agent-directory',
        'agent-health'
      ],
      async owner => {
        const { getAgentRepository } = await import('../services/agents/AgentRepository.js');
        const { getAgentChatIndex } = await import('../services/agents/agentChats.js');
        const { getAgentMemoryStore } = await import('../services/agents/agentMemory.js');
        const { getAgentChatTextIndex } = await import('../services/agents/chatSearch.js');
        const agents = getAgentRepository();
        const content = { name: 'Weekly report', goal: 'Summarise the week' };
        for (const who of [owner, `${owner}-colleague`]) {
          const agent = await agents.create({ owner: person(who), content });
          await getAgentChatIndex().upsert(agent.id, `chat-of-${who}`, {
            ownerId: who,
            title: 'Week 51',
            openItems: ['Ask about the budget']
          });
          await getAgentMemoryStore().put(agent.id, 'Prefers short reports', {
            actor: person(who)
          });
          await getAgentChatTextIndex().put(agent.id, `chat-of-${who}`, {
            ownerId: who,
            title: 'Week 51',
            text: 'user: the budget'
          });
          const { getAgentLessonStore } = await import('../services/agents/agentLessons.js');
          await getAgentLessonStore().put({
            id: 'lsn_0123456789abcdef',
            agentId: agent.id,
            kind: 'memory',
            text: 'Reports go to the finance team',
            status: 'approved',
            decidedBy: { id: who, name: who },
            evidence: [{ chatId: `chat-of-${who}`, endedAt: '2026-12-20T10:00:00.000Z', own: true }]
          });
        }
        // A colleague shares an agent with the user, who chats with it and
        // keeps a memory of their own with it.
        const shared = await agents.create({ owner: person(`${owner}-colleague`), content });
        await agents.setShares(shared.id, [{ type: 'user', id: owner, name: owner }], {
          actor: person(`${owner}-colleague`)
        });
        await agents.markParticipant(shared.id, owner, owner);
        await getAgentChatIndex().upsert(shared.id, `member-chat-of-${owner}`, {
          ownerId: owner,
          title: 'My week'
        });
        await getAgentMemoryStore().put(shared.id, 'Mine', {
          actor: person(owner),
          memberId: owner
        });
        // A provided agent the user published and set a model of their own on.
        const { PROVIDED_OWNER } = await import('../services/agents/AgentRepository.js');
        const { getAgentUserSettingsStore } =
          await import('../services/agents/agentUserSettings.js');
        const provided = await agents.create({
          owner: PROVIDED_OWNER,
          actor: person(owner),
          content,
          provided: { userSettableFields: ['model'] }
        });
        await getAgentUserSettingsStore().put(provided.id, owner, { model: 'house-model' });
        // A failed run of each person's agent.
        const { AgentHealth } = await import('../services/agents/agentHealth.js');
        const health = new AgentHealth({ notify: async () => {} });
        for (const who of [owner, `${owner}-colleague`]) {
          for (const agent of await agents.listOwned(who)) {
            if (who === owner) parentKeys[owner].push(agent.id);
            await health.note(agent.id, {
              type: 'ended',
              runId: 'run-failed',
              status: 'error',
              kind: 'chat',
              parentRunId: null,
              failureCode: 'TOOL_ERROR',
              at: '2026-12-20T10:00:00.000Z'
            });
          }
        }
      }
    );
    defineSeed('workflow-triggers', async owner => {
      const { getWorkflowTriggerStore } =
        await import('../services/workflow/triggers/triggerStore.js');
      await getWorkflowTriggerStore().syncWorkflow(
        {
          id: `wf-of-${owner}`,
          triggers: [{ id: 'nightly', type: 'schedule', cron: '0 2 * * *' }]
        },
        { personal: false, ownerOf: () => person(owner) }
      );
    });
    defineSeed('agent-change-people', async owner => {
      const { appendAgentChange } = await import('../services/agents/agentChanges.js');
      for (const who of [owner, `${owner}-colleague`]) {
        await appendAgentChange({
          agentId: `agt_${'e'.repeat(32)}`,
          actsAs: 'person',
          personId: who,
          tool: { id: 'jira__add_comment', name: 'Add comment' },
          sideEffect: 'write',
          result: 'succeeded'
        });
      }
    });
    defineSeed('user-activity', async owner => {
      const { noteUserActivity } = await import('../services/userActivity.js');
      await noteUserActivity(owner, '2026-12-24');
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
    defineSeed(['workflow-state', 'workflow-active'], async owner => {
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
    defineSeed('workflow-definitions', async owner => {
      await documents.put(
        RUNTIME_NAMESPACES.workflowDefinitions,
        `wf-${owner}-def`,
        { v: 1, executionId: `wf-${owner}-def`, revision: 1, definition: { steps: [] } },
        { ownerId: owner }
      );
    });
    defineSeed('workflow-definition-revisions', async owner => {
      await documents.put(
        RUNTIME_NAMESPACES.workflowDefinitionRevisions,
        `wf-${owner}-orphan__0002`,
        { v: 1, executionId: `wf-${owner}-orphan`, revision: 2, definition: { steps: [] } },
        { ownerId: owner }
      );
    });
    defineSeed('workflow-step-states', async owner => {
      await documents.put(
        RUNTIME_NAMESPACES.workflowStepStates,
        `wf-${owner}-def__00000000`,
        { v: 1, executionId: `wf-${owner}-def`, epoch: 0, steps: {} },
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
    defineSeed(['user-projects', 'user-project-shares', 'project-chats'], async owner => {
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
      parentKeys[owner].push(project.id);
      // A chat of the owner in their own project, and one in the colleague's.
      await projects.addChatMarker(project.id, `chat-${owner}`, { ownerId: owner });
      await projects.addChatMarker(theirs.id, `chat-${owner}-in-shared-project`, {
        ownerId: owner
      });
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
    defineSeed('routing-reviews', async owner => {
      const { getRoutingReviewService } =
        await import('../services/routing/RoutingReviewService.js');
      await getRoutingReviewService().create({
        user: person(owner),
        chatId: `chat-of-${owner}`,
        modelId: 'cloud',
        level: 'confidential',
        reason: 'Needs it',
        content: { messages: [{ role: 'user', content: `From ${owner}` }] }
      });
    });
    defineSeed(
      ['user-notifications', 'user-notification-state', 'notification-dedupe'],
      async owner => {
        const { notify } = await import('../services/notifications/notify.js');
        const { getNotificationStore } =
          await import('../services/notifications/NotificationStore.js');
        const result = await notify(
          {
            ownerId: owner,
            kind: 'run.finished',
            textKey: 'notifications.runFinished',
            fallback: 'Your scheduled task finished',
            link: `/scheduled/task-${owner}`,
            source: { type: 'task', id: `task-${owner}` },
            dedupeKey: `run.finished:run-${owner}`
          },
          { features: { notifications: true } }
        );
        if (!result.created) throw new Error(`notification not seeded: ${result.reason}`);
        await getNotificationStore().updateState(owner, state => ({
          ...state,
          read: [result.id]
        }));
      }
    );
    defineSeed('translations', async owner => {
      const { getTranslationRepository } =
        await import('../services/translation/TranslationRepository.js');
      await getTranslationRepository().create(
        owner,
        { name: 'Sales.pptx', status: 'ready' },
        { original: Buffer.from('file'), segments: { segments: [] } }
      );
    });
    defineSeed('investigations', async owner => {
      const { ensureMasterKey } = await import('../crypto/KeyProvider.js');
      await ensureMasterKey();
      const { getInvestigationRepository } =
        await import('../services/investigation/InvestigationRepository.js');
      const investigations = getInvestigationRepository();
      const { id } = await investigations.create(owner, { title: 'Case', language: 'en' });
      await investigations.addDocuments(id, [
        {
          title: 'Note',
          fileName: 'note.txt',
          pages: [{ page: 1, text: owner }],
          pagesKnown: false
        }
      ]);
    });
    defineSeed('chat-exports', async owner => {
      const { getChatExportRepository } =
        await import('../services/chatExport/ChatExportRepository.js');
      const exports = getChatExportRepository();
      const { id } = await exports.create(owner, { scope: 'all', status: 'done', parts: [] });
      await exports.putChunk(id, exports.newFile(), 0, Buffer.from('zip'));
    });
    defineSeed('governance-accesses', owner =>
      openGovernanceAccess({ id: owner }, { id: 'somebody-else' })
    );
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
    defineSeed('integration-oauth-flows', async owner => {
      const [{ getOAuthFlowStore }, { default: tokenStorageService }] = await Promise.all([
        import('../services/integrations/auth/oauthFlowStore.js'),
        import('../services/TokenStorageService.js')
      ]);
      await tokenStorageService.initializeEncryptionKey();
      await getOAuthFlowStore().create({
        userId: owner,
        installationId: 'jira-main',
        stack: 'jira',
        returnUrl: '/integrations',
        redirectUri: 'https://ihub.example.com/api/integrations/oauth/callback',
        codeVerifier: 'v'.repeat(43)
      });
    });
    defineSeed('provenance-records', async owner => {
      const [{ getProvenanceStore }, { recordedUser }] = await Promise.all([
        import('../services/provenance/ProvenanceStore.js'),
        import('../services/provenance/provenanceUser.js')
      ]);
      // One record per way a record can name a person.
      for (const [index, mode] of ['identified', 'pseudonymous', 'anonymous'].entries()) {
        const value = createHash('sha256').update(`${owner}-${mode}`).digest('hex');
        await getProvenanceStore().record({
          spec: 'ihub-provenance/1',
          ai_generated: true,
          output_id: `out-${owner}-${index}`,
          created_at: new Date().toISOString(),
          content_hash: { alg: 'sha256', normalization: 'nfc-trim', value },
          user: await recordedUser({ user: { id: owner } }, mode)
        });
      }
    });
    // The run claims of a stored chat of the owner, and of a chat whose first
    // post stopped before its question was stored.
    defineSeed('chat-run-claims', async owner => {
      const { ChatRunClaims } = await import('../services/chat/chatRunClaim.js');
      const claims = new ChatRunClaims({
        documents,
        workerId: 'boot:0:1',
        readJob: async () => null,
        groundOf: async () => null
      });
      for (const [chatId, runId] of [
        [`chat-${owner}`, `chat-run-${owner}`],
        [`chat-${owner}-unstored`, `chat-run2-${owner}`]
      ]) {
        expect(await claims.claim({ chatId, runId, ownerId: owner })).toMatchObject({ ok: true });
      }
    });
    // A message the owner sent into an answer of a stored chat, and one of a
    // chat whose document is gone; the first is read (its claim), the second waits.
    defineSeed(['chat-events', 'chat-event-claims'], async owner => {
      const [{ EventQueue }, { default: tokenStorageService }] = await Promise.all([
        import('../services/run/events/EventQueue.js'),
        import('../services/TokenStorageService.js')
      ]);
      await tokenStorageService.initializeEncryptionKey();
      const queue = new EventQueue({ documents });
      for (const chatId of [`chat-${owner}`, `chat-${owner}-gone`]) {
        const event = await queue.create({
          chatId,
          ownerId: owner,
          type: 'steer',
          origin: 'person',
          by: owner,
          runId: `chat-run-${owner}`,
          payload: { text: `steer of ${owner}`, mode: 'steer' }
        });
        if (chatId === `chat-${owner}`) {
          await queue.claim(event, { outcome: 'apply', runId: `chat-run-${owner}`, by: owner });
        }
      }
    });
    // An admin's decision names the admin, and is kept on purpose (`keeps`).
    defineSeed('integration-requests-hidden', async owner => {
      const { getIntegrationRequestService } =
        await import('../services/integrations/IntegrationRequestService.js');
      await getIntegrationRequestService().hide(`definition-hidden-by-${owner}`, person(owner));
    });
    // A job queued for the owner and claimed once, their run quota record, and
    // the record of an earlier deletion of the same id (a user who came back).
    defineSeed(['run-jobs', 'run-claims', 'run-admission', 'deleted-principals'], async owner => {
      const [{ JobStore }, { recordDeletedPrincipal }, { default: tokenStorageService }] =
        await Promise.all([
          import('../services/run/jobs/JobStore.js'),
          import('../services/run/jobs/deletedPrincipals.js'),
          import('../services/TokenStorageService.js')
        ]);
      await tokenStorageService.initializeEncryptionKey();
      const jobs = new JobStore({ documents });
      const runId = `job-${owner}`;
      await jobs.create({
        runId,
        kind: 'scheduled',
        origin: 'schedule',
        recipe: { source: 'task', taskId: `task-${owner}` },
        principal: { id: owner, groups: ['users'], authMode: 'local' }
      });
      expect(await jobs.claimNext(runId, { reason: 'start', workerId: 'boot:0:1' })).toMatchObject({
        ok: true
      });
      await documents.put(
        RUNTIME_NAMESPACES.runAdmission,
        `${owner}__00000001`,
        { v: 1, seq: 1, entries: [{ runId, state: 'running' }] },
        { ownerId: owner }
      );
      await recordDeletedPrincipal(owner, { deletedAt: '2026-01-01T00:00:00.000Z', documents });
    });
    defineSeed('redaction-jobs', async owner => {
      const store = await import('../services/guardrails/redaction/redactionStore.js');
      const id = store.newJobId();
      const { dataKey, key } = await store.newJobKey(id);
      const job = { id, owner, state: 'review', fileName: `${owner}.txt`, key, files: {} };
      job.files.original = await store.putJobFile(job, 'original', Buffer.from(owner), dataKey);
      await store.createJob(job);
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

    // Every namespace that can hold something of a person is seeded here.
    const table = Object.entries(RUNTIME_ERASURE_TABLE);
    expect(table.filter(([ns]) => !seeders[ns] && !HOLDS_NO_PERSON[ns]).map(([ns]) => ns)).toEqual(
      []
    );
    // Only exempted rows that keep nothing of a person may go unseeded.
    expect(
      Object.keys(HOLDS_NO_PERSON).filter(
        ns => RUNTIME_ERASURE_TABLE[ns]?.exempt === undefined || RUNTIME_ERASURE_TABLE[ns]?.keeps
      )
    ).toEqual([]);

    const { resolvePrincipal } = await import('../services/loop/runIdentity.js');
    const { usersNamedFor } = await import('../services/provenance/provenanceUser.js');
    const aliceIds = [
      ALICE,
      (await resolvePrincipal({ id: ALICE }, { mode: 'pseudonymized' })).id,
      ...(await usersNamedFor(ALICE)).map(user => user.id)
    ];
    const bobIds = [BOB, ...(await usersNamedFor(BOB)).map(user => user.id)];

    const before = await everything();
    for (const ns of Object.keys(seeders)) {
      expect([ns, before[ns].filter(belongsTo(aliceIds, ALICE)).length > 0]).toEqual([ns, true]);
    }
    // The other user's documents that have nothing of the deleted one in them.
    const bobsOnly = Object.fromEntries(
      runtimeNamespaces.map(ns => [
        ns,
        before[ns]
          .filter(doc => belongsTo(bobIds, BOB)(doc) && !belongsTo(aliceIds, ALICE)(doc))
          .map(doc => doc.key)
      ])
    );

    const outcome = await cleanUpDeletedUser({
      userId: ALICE,
      platform: { oauth: { clientsFile: path.join(state.rootDir, 'oauth-clients.json') } }
    });
    expect(outcome.failed).toEqual([]);
    expect(outcome.results.workflowExecutions).toEqual({ cancelled: 1, relayed: 0 });
    expect(outcome.results.interactions).toEqual({ cancelled: 1, removed: 1 });

    const after = await everything();
    const left = {};
    for (const ns of runtimeNamespaces) {
      if (RUNTIME_ERASURE_TABLE[ns]?.keeps) continue;
      const found = after[ns].filter(belongsTo(aliceIds, ALICE)).map(doc => doc.key);
      if (found.length > 0) left[ns] = found;
    }
    expect(left).toEqual({});

    const missing = {};
    for (const ns of runtimeNamespaces) {
      const keys = new Set(after[ns].map(doc => doc.key));
      const gone = bobsOnly[ns].filter(key => !keys.has(key));
      if (gone.length > 0) missing[ns] = gone;
    }
    expect(missing).toEqual({});
    // The other user's paused workflow still waits, and their approval is still pending.
    const { getWorkflowStateRepository } =
      await import('../services/workflow/WorkflowStateRepository.js');
    expect((await getWorkflowStateRepository().read('wf-bob-paused'))?.status).toBe('paused');
    const { default: interactionService } = await import('../services/loop/InteractionService.js');
    expect(await interactionService.listPending({ principalId: BOB })).toHaveLength(1);
    // The other user's share of their chat stays, without the deleted
    // recipient, and ends, as nobody else was on it.
    const [bobsShare] = after['chat-shares']
      .map(doc => doc.data)
      .filter(share => share.chatId === `chat-${BOB}`);
    expect(bobsShare).toMatchObject({ recipients: [], recipientDetails: [] });
    expect(bobsShare.revokedAt).toEqual(expect.any(String));
    // The other user's provenance records still name them; the deleted
    // user's records stay, naming nobody.
    const records = after['provenance-records'].flatMap(doc => doc.data.records);
    const bobsRecords = records.filter(record => record.output_id.startsWith(`out-${BOB}-`));
    expect(bobsRecords).toHaveLength(3);
    expect(new Set(bobsRecords.map(record => record.user?.mode))).toEqual(
      new Set(['identified', 'pseudonymous', 'anonymous'])
    );
    const alicesRecords = records.filter(record => record.output_id.startsWith(`out-${ALICE}-`));
    expect(alicesRecords).toHaveLength(3);
    expect(alicesRecords.filter(record => record.user !== undefined)).toEqual([]);
    // What a row keeps on purpose is still there.
    expect(after['integration-requests-hidden'].filter(belongsTo(aliceIds, ALICE))).toHaveLength(1);
    // The deletion time of the deleted user moved to this deletion; the other user's stayed.
    const deletedAt = id =>
      after['deleted-principals'].find(doc => doc.data.principalId === id)?.data.deletedAt;
    expect(Date.parse(deletedAt(ALICE))).toBeGreaterThan(Date.parse('2026-01-01T00:00:00.000Z'));
    expect(deletedAt(BOB)).toBe('2026-01-01T00:00:00.000Z');
  }, 60_000);
});

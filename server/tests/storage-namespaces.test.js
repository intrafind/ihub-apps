// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The two kinds of namespace must not overlap.
 *
 * A raw namespace *is* an installation's `contents/<dir>/` tree — git-tracked,
 * hand-edited, mounted into containers, backed up — and a runtime namespace is
 * the provider's own storage. `documents.put` routes on the name alone, so a
 * runtime store that picked a name already declared raw would write its state
 * into `contents/tools/`, where `resourceLoader` loads every `*.json` as a
 * tool. Nothing would throw; the admin UI would simply grow entries nobody
 * created, and a `git status` would show churn in a directory the operator
 * owns.
 *
 * That has never happened, and the reason to pin it is that it would not
 * announce itself when it did. `'tools'`, `'prompts'`, `'models'` and
 * `'workflows'` are all plausible names for a runtime store, and one of them
 * is one autocomplete away.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CONFIG_NAMESPACES, RUNTIME_NAMESPACES, getRawNamespace } from '../storage/namespaces.js';
import { CHATS_NAMESPACE, CHAT_MESSAGES_NAMESPACE } from '../services/chat/ChatRepository.js';
import { RUNS_NAMESPACE } from '../services/runtime/RunSummaryRepository.js';
import { INTERACTIONS_NAMESPACE } from '../services/loop/InteractionService.js';
import { WORKFLOW_STATE_NAMESPACE } from '../services/workflow/WorkflowStateRepository.js';
import { INTEGRATION_CONVERSATIONS_NAMESPACE } from '../services/integrations/ConversationStateManager.js';
import { A2A_TASKS_NAMESPACE, A2A_CONTEXTS_NAMESPACE } from '../services/mcp/a2aTaskStore.js';
import { MCP_OAUTH_CLIENTS_NAMESPACE } from '../services/mcp/mcpOAuthClientStore.js';
import {
  USER_PROMPTS_NAMESPACE,
  USER_PROMPT_VERSIONS_NAMESPACE,
  USER_PROMPT_SHARES_NAMESPACE,
  PROMPT_PREFERENCES_NAMESPACE
} from '../services/prompts/UserPromptRepository.js';
import { AI_ACKNOWLEDGEMENTS_NAMESPACE } from '../services/aiAcknowledgement/AiAcknowledgementRepository.js';
import {
  USER_SKILLS_NAMESPACE,
  USER_SKILL_VERSIONS_NAMESPACE,
  USER_SKILL_SHARES_NAMESPACE
} from '../services/skills/UserSkillRepository.js';
import {
  PROJECT_CHATS_NAMESPACE,
  USER_PROJECTS_NAMESPACE,
  USER_PROJECT_SHARES_NAMESPACE
} from '../services/projects/ProjectRepository.js';
import {
  USER_APPS_NAMESPACE,
  USER_APP_SHARES_NAMESPACE,
  USER_APP_REVISIONS_NAMESPACE
} from '../services/userApps/UserAppRepository.js';
import { MCP_TOOL_CATALOG_NAMESPACE } from '../services/mcp/mcpToolCatalogStore.js';
import { CHAT_FILES_NAMESPACE } from '../services/chatFiles/ChatFileRepository.js';
import { RUN_JOBS_NAMESPACE, RUN_CLAIMS_NAMESPACE } from '../services/run/jobs/JobStore.js';
import { DELETED_PRINCIPALS_NAMESPACE } from '../services/run/jobs/deletedPrincipals.js';

describe('storage namespaces', () => {
  it('declares no runtime namespace that is also a raw one', () => {
    for (const [name, ns] of Object.entries(RUNTIME_NAMESPACES)) {
      assert.equal(
        getRawNamespace(ns),
        null,
        `RUNTIME_NAMESPACES.${name} is '${ns}', which is also a raw configuration namespace — ` +
          `writing it would land in contents/${CONFIG_NAMESPACES[ns]?.dir}/`
      );
    }
  });

  it('has every runtime store using a declared namespace', () => {
    // The declaration is only worth something if the stores actually route
    // through it; a constant that drifted back to a literal would be invisible.
    const declared = new Set(Object.values(RUNTIME_NAMESPACES));
    for (const [label, ns] of [
      ['ChatRepository.CHATS_NAMESPACE', CHATS_NAMESPACE],
      ['ChatRepository.CHAT_MESSAGES_NAMESPACE', CHAT_MESSAGES_NAMESPACE],
      ['RunSummaryRepository.RUNS_NAMESPACE', RUNS_NAMESPACE],
      ['InteractionService.INTERACTIONS_NAMESPACE', INTERACTIONS_NAMESPACE],
      ['WorkflowStateRepository.WORKFLOW_STATE_NAMESPACE', WORKFLOW_STATE_NAMESPACE],
      [
        'ConversationStateManager.INTEGRATION_CONVERSATIONS_NAMESPACE',
        INTEGRATION_CONVERSATIONS_NAMESPACE
      ],
      ['A2aTaskStore.A2A_TASKS_NAMESPACE', A2A_TASKS_NAMESPACE],
      ['A2aTaskStore.A2A_CONTEXTS_NAMESPACE', A2A_CONTEXTS_NAMESPACE],
      ['McpOAuthClientStore.MCP_OAUTH_CLIENTS_NAMESPACE', MCP_OAUTH_CLIENTS_NAMESPACE],
      ['McpToolCatalogStore.MCP_TOOL_CATALOG_NAMESPACE', MCP_TOOL_CATALOG_NAMESPACE],
      ['UserPromptRepository.USER_PROMPTS_NAMESPACE', USER_PROMPTS_NAMESPACE],
      ['UserPromptRepository.USER_PROMPT_VERSIONS_NAMESPACE', USER_PROMPT_VERSIONS_NAMESPACE],
      ['UserPromptRepository.USER_PROMPT_SHARES_NAMESPACE', USER_PROMPT_SHARES_NAMESPACE],
      ['UserPromptRepository.PROMPT_PREFERENCES_NAMESPACE', PROMPT_PREFERENCES_NAMESPACE],
      ['AiAcknowledgementRepository.AI_ACKNOWLEDGEMENTS_NAMESPACE', AI_ACKNOWLEDGEMENTS_NAMESPACE],
      ['UserSkillRepository.USER_SKILLS_NAMESPACE', USER_SKILLS_NAMESPACE],
      ['UserSkillRepository.USER_SKILL_VERSIONS_NAMESPACE', USER_SKILL_VERSIONS_NAMESPACE],
      ['UserSkillRepository.USER_SKILL_SHARES_NAMESPACE', USER_SKILL_SHARES_NAMESPACE],
      ['ProjectRepository.USER_PROJECTS_NAMESPACE', USER_PROJECTS_NAMESPACE],
      ['ProjectRepository.USER_PROJECT_SHARES_NAMESPACE', USER_PROJECT_SHARES_NAMESPACE],
      ['ProjectRepository.PROJECT_CHATS_NAMESPACE', PROJECT_CHATS_NAMESPACE],
      ['UserAppRepository.USER_APPS_NAMESPACE', USER_APPS_NAMESPACE],
      ['UserAppRepository.USER_APP_SHARES_NAMESPACE', USER_APP_SHARES_NAMESPACE],
      ['UserAppRepository.USER_APP_REVISIONS_NAMESPACE', USER_APP_REVISIONS_NAMESPACE],
      ['ChatFileRepository.CHAT_FILES_NAMESPACE', CHAT_FILES_NAMESPACE],
      ['JobStore.RUN_JOBS_NAMESPACE', RUN_JOBS_NAMESPACE],
      ['JobStore.RUN_CLAIMS_NAMESPACE', RUN_CLAIMS_NAMESPACE],
      ['deletedPrincipals.DELETED_PRINCIPALS_NAMESPACE', DELETED_PRINCIPALS_NAMESPACE]
    ]) {
      assert.ok(declared.has(ns), `${label} is '${ns}', which RUNTIME_NAMESPACES does not declare`);
    }
  });
});

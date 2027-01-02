// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which step of the user cleanup removes what a deleted user left in each
 * storage namespace: the reviewed table behind `namespaceErasureCoverage.test.js`.
 *
 * Every runtime and blob namespace of `server/storage/namespaces.js` has a row.
 * A row says what its documents are filed under (`filedUnder`) and either the
 * step of `USER_CLEANUP_STEPS` (`server/services/userDeletion.js`) that removes
 * a user's part of it (`step`), or why nothing of a user is in it (`exempt`).
 *
 * `filedUnder` is one of:
 * - `'user'`: the document owner is a person, by their id, the pseudonym of it
 *   (`ownerIdsOf`), or a share target that names them (`user:<id>`). Such a
 *   namespace cannot be exempted: it names a step.
 * - the name of another namespace: the documents are filed under a record of
 *   that one (a chat, a prompt, a project) and go with it. The row names the
 *   step that removes them with their parent.
 * - `'system'`: filed under no person (`'system'`, a content hash, an
 *   installation-wide marker). Exempted with a reason, or a step when it
 *   still names a person in its body.
 *
 * A row may say what personal data its documents keep on purpose after the
 * person was deleted (`keeps`, with the reason). The scan test seeds every
 * namespace it can and fails for any document that still names the deleted
 * user, except in a row that says so: labelling a namespace `system` does not
 * hide a person in it.
 *
 * A pull request that adds a namespace adds its row here, its step, and its
 * row in `docs/pii-data-handling.md`.
 *
 * @module tests/namespaceErasure.table
 */

/** What a row may be filed under, besides another namespace. */
export const FILED_UNDER = Object.freeze(['user', 'system']);

/**
 * Document namespaces (`RUNTIME_NAMESPACES`).
 *
 * @type {Readonly<Record<string, {filedUnder: string, step?: string, exempt?: string, keeps?: string}>>}
 */
export const RUNTIME_ERASURE_TABLE = Object.freeze({
  chats: { filedUnder: 'user', step: 'chats' },
  'chat-messages': { filedUnder: 'user', step: 'chats' },
  'chat-shares': { filedUnder: 'chats', step: 'chats' },
  'chat-share-messages': { filedUnder: 'chats', step: 'chats' },
  // The recipient's markers; the sharer's go with the share in `chats`.
  'chat-share-recipients': { filedUnder: 'user', step: 'chatsSharedWithUser' },
  'user-prompts': { filedUnder: 'user', step: 'userPrompts' },
  'user-prompt-versions': { filedUnder: 'user-prompts', step: 'userPrompts' },
  'user-prompt-shares': { filedUnder: 'user', step: 'userPrompts' },
  'prompt-preferences': { filedUnder: 'user', step: 'userPrompts' },
  'ai-acknowledgements': { filedUnder: 'user', step: 'aiAcknowledgements' },
  // The last active days, spread over a fixed number of documents by user.
  'user-activity': { filedUnder: 'user', step: 'userActivity' },
  'user-skills': { filedUnder: 'user', step: 'userSkills' },
  'user-skill-versions': { filedUnder: 'user-skills', step: 'userSkills' },
  'user-skill-shares': { filedUnder: 'user', step: 'userSkills' },
  'user-apps': { filedUnder: 'user', step: 'userApps' },
  'user-app-shares': { filedUnder: 'user', step: 'userApps' },
  // Filed under the app id, and the kept states of a deleted app under `deleted:<owner>`.
  'user-app-revisions': { filedUnder: 'user', step: 'userApps' },
  'user-workflows': { filedUnder: 'user', step: 'userWorkflows' },
  'user-workflow-versions': { filedUnder: 'user-workflows', step: 'userWorkflows' },
  'user-workflow-shares': { filedUnder: 'user', step: 'userWorkflows' },
  // Filed under the trigger's owner; a trigger set before triggers had owners under `system`.
  'workflow-triggers': { filedUnder: 'user', step: 'userWorkflows' },
  'user-agents': { filedUnder: 'user', step: 'agents' },
  'agent-versions': { filedUnder: 'user-agents', step: 'agents' },
  // The index of an agent's chats and its memory are filed under the agent.
  'agent-chats': { filedUnder: 'user-agents', step: 'agents' },
  'agent-chats-by-person': { filedUnder: 'user-agents', step: 'agents' },
  'agent-memory': { filedUnder: 'user-agents', step: 'agents' },
  'agent-chat-text': { filedUnder: 'user-agents', step: 'agents' },
  'agent-lessons': { filedUnder: 'user-agents', step: 'agents' },
  // A conversation handed over to an agent, filed under the agent chat it went to.
  'agent-handoffs': { filedUnder: 'chats', step: 'chats' },
  // A member's memory of a shared agent, filed under the member; share and
  // participant markers filed under the user they reach.
  'agent-member-memory': { filedUnder: 'user', step: 'agents' },
  // What a person set on a provided agent, filed under the person.
  'agent-user-settings': { filedUnder: 'user', step: 'agents' },
  // Whom a reference in the change record of agents stands for, filed under the person.
  'agent-change-people': { filedUnder: 'user', step: 'agentChanges' },
  // Every agent's name, owner and tools for administrators; an entry goes with its agent.
  'agent-directory': { filedUnder: 'user-agents', step: 'agents' },
  // The problems of an agent: run and task ids, codes and times.
  'agent-health': { filedUnder: 'user-agents', step: 'agents' },
  'agent-shares': { filedUnder: 'user', step: 'agents' },
  // Keyed by chat scope; a chat's artifacts go with the chat. The files a
  // workflow run produced are keyed by run scope and go with the run's state
  // (`WorkflowStateRepository.remove`, step `workflowState`).
  artifacts: { filedUnder: 'chats', step: 'chats' },
  // Keyed by the hash of an AI output and filed under nobody, but a record
  // names who produced it when `provenance.recordUser` says so.
  'provenance-records': { filedUnder: 'system', step: 'provenanceRecords' },
  // A job of the redaction app, filed under the person who uploaded the document.
  'redaction-jobs': { filedUnder: 'user', step: 'redactionJobs' },
  'guardrail-eval-runs': {
    filedUnder: 'system',
    exempt:
      'Evaluation runs of shipped sets: numbers and detector settings, no person in them; ' +
      'who started a run is in the audit log only.'
  },
  'guardrail-eval-sets': {
    filedUnder: 'system',
    exempt:
      "An admin's own evaluation sets: sample texts, encrypted, filed under nobody; " +
      'who made or changed a set is in the audit log only.'
  },
  'switch-overs': {
    filedUnder: 'system',
    exempt:
      'What an admin exported from another AI product: assistants, their files and past ' +
      'questions, encrypted, no iHub user recorded; an admin deletes it, and who uploaded it ' +
      'is in the audit log only.'
  },
  'switch-over-jobs': {
    filedUnder: 'system',
    exempt:
      'Imports and answer comparisons of a switch-over: no iHub user recorded; deleted with the ' +
      'switch-over, and who started one is in the audit log only.'
  },
  'provenance-meta': {
    filedUnder: 'system',
    exempt: 'One document: the installation id.'
  },
  runs: { filedUnder: 'user', step: 'runs' },
  'run-jobs': { filedUnder: 'user', step: 'runJobs' },
  'run-claims': { filedUnder: 'user', step: 'runJobs' },
  'run-admission': { filedUnder: 'user', step: 'runJobs' },
  'run-pools': {
    filedUnder: 'system',
    exempt:
      'The slots of a run pool and model: run ids and claim epochs only, filed under nobody; ' +
      'the sweep drops the run id of a job that was deleted.'
  },
  // Written by the step itself: the deletion time is what refuses a job queued before it.
  // Filed under the chat's owner; deleted with the chat, and by owner in the same step.
  'chat-run-claims': { filedUnder: 'user', step: 'chats' },
  'trigger-nonces': {
    filedUnder: 'system',
    exempt:
      "The hash of a webhook call's nonce with the ids of its webhook, task and run; " +
      'swept within about fifteen minutes of the call, no person in it.'
  },
  // Filed under the chat's owner; pending ones are cancelled by `pendingEvents`, and
  // every one is deleted with its chat, and by owner in the `chats` step.
  'chat-events': { filedUnder: 'user', step: 'chats' },
  'chat-event-claims': { filedUnder: 'user', step: 'chats' },
  'deleted-principals': {
    filedUnder: 'system',
    step: 'runJobs',
    keeps:
      'The id of a deleted user and when it was deleted, so that a run queued for the user ' +
      'before the deletion never starts; a user who returns under the same id works again.'
  },
  interactions: { filedUnder: 'user', step: 'interactions' },
  'workflow-state': { filedUnder: 'user', step: 'workflowState' },
  'workflow-definitions': { filedUnder: 'user', step: 'workflowState' },
  'workflow-definition-revisions': { filedUnder: 'user', step: 'workflowState' },
  'workflow-step-states': { filedUnder: 'user', step: 'workflowState' },
  // Keyed by execution id; removed with the state of the execution.
  'workflow-active': { filedUnder: 'workflow-state', step: 'workflowState' },
  'integration-conversations': { filedUnder: 'user', step: 'conversationState' },
  'a2a-tasks': { filedUnder: 'user', step: 'protocolTasks' },
  'a2a-contexts': { filedUnder: 'user', step: 'protocolTasks' },
  'a2a-client-contexts': { filedUnder: 'user', step: 'conversationState' },
  'mcp-tasks': { filedUnder: 'user', step: 'protocolTasks' },
  'mcp-oauth-clients': {
    filedUnder: 'system',
    exempt: "How iHub registered at an MCP server's authorization server; one per server."
  },
  'mcp-tool-catalog': {
    filedUnder: 'system',
    exempt: 'The tool list of an MCP server; one per server, no user in it.'
  },
  'scheduled-tasks': { filedUnder: 'user', step: 'scheduledTasks' },
  'scheduled-task-runs': { filedUnder: 'user', step: 'scheduledTasks' },
  'scheduled-task-memory': { filedUnder: 'user', step: 'scheduledTasks' },
  'user-projects': { filedUnder: 'user', step: 'userProjects' },
  'user-project-shares': { filedUnder: 'user', step: 'userProjects' },
  'project-chats': { filedUnder: 'user-projects', step: 'userProjects' },
  // Chat files go with their chat, task files with their task.
  'chat-files': { filedUnder: 'user', step: 'chats' },
  'integration-connections': { filedUnder: 'user', step: 'integrationConnections' },
  // Filed under `system`, but a started sign-in names its user and would store a token.
  'integration-oauth-flows': { filedUnder: 'system', step: 'integrationSignIns' },
  'integration-preferences': { filedUnder: 'user', step: 'integrationPreferences' },
  'integration-requests': { filedUnder: 'user', step: 'integrationRequests' },
  'routing-reviews': { filedUnder: 'user', step: 'routingReviews' },
  'integration-requests-hidden': {
    filedUnder: 'system',
    exempt: "An admin's decision to hide a catalog entry, filed under `system`.",
    keeps:
      'The id and name of the admin who hid the entry, as the audit log keeps who did ' +
      'what; deleting that admin does not take their name off the decision.'
  },
  translations: { filedUnder: 'user', step: 'translations' },
  'chat-exports': {
    filedUnder: 'user',
    step: 'chatExports',
    keeps:
      'An export another member of Governance made of the chats of a deleted person names them, and its files hold these chats, until it is deleted a day after it ended.'
  },
  'governance-accesses': { filedUnder: 'user', step: 'governanceAccesses' },
  fonts: {
    filedUnder: 'system',
    exempt: 'Fonts of the installation: what a font file says about itself, no user in it.'
  },
  'website-corpora': { filedUnder: 'user', step: 'websiteCorpus' },
  'website-corpus-domains': { filedUnder: 'user', step: 'websiteCorpus' },
  'chat-evidence': { filedUnder: 'user', step: 'chats' },
  // A chat's compaction checkpoints (#3192), filed under the chat's owner.
  'chat-checkpoints': { filedUnder: 'user', step: 'chats' },
  'run-evidence': { filedUnder: 'user', step: 'runEvidence' },
  'user-notifications': { filedUnder: 'user', step: 'notifications' },
  'user-notification-state': { filedUnder: 'user', step: 'notifications' },
  'notification-dedupe': { filedUnder: 'user', step: 'notifications' },
  announcements: {
    filedUnder: 'system',
    exempt:
      'Announcements an admin wrote for everyone or some groups: text, link, level, audience ' +
      'and times; no author (the audit log has it) and no reader.'
  },
  'user-cleanups': {
    filedUnder: 'system',
    exempt:
      "The user cleanup's own record of what is left to do: it holds the id of a deleted user " +
      'until every step ran, and is removed then.'
  },
  'runtime-imports': {
    filedUnder: 'system',
    exempt: 'One-time import markers of the stores; no user in them.'
  }
});

/**
 * Blob namespaces (`BLOB_NAMESPACES`). Blobs have no owner index: each is
 * filed under the record it belongs to and goes with it.
 *
 * @type {Readonly<Record<string, {filedUnder: string, step?: string, exempt?: string}>>}
 */
export const BLOB_ERASURE_TABLE = Object.freeze({
  'project-files': { filedUnder: 'user-projects', step: 'userProjects' },
  'chat-files': { filedUnder: 'chat-files', step: 'chats' },
  'chat-evidence-content': { filedUnder: 'chat-evidence', step: 'chats' },
  'chat-checkpoint-results': { filedUnder: 'chat-checkpoints', step: 'chats' },
  'run-evidence-content': { filedUnder: 'run-evidence', step: 'runEvidence' },
  'redaction-files': { filedUnder: 'redaction-jobs', step: 'redactionJobs' },
  'translation-files': { filedUnder: 'translations', step: 'translations' },
  'chat-export-files': { filedUnder: 'chat-exports', step: 'chatExports' },
  'font-files': {
    filedUnder: 'system',
    exempt: 'The files of the fonts of the installation; no user in them.'
  }
});

/** Shortest reason an exemption may give: a word or two is not a reason. */
export const MIN_EXEMPTION_REASON = 20;

/**
 * The problems of a table against the namespaces and the steps: empty when the
 * coverage holds.
 *
 * @param {Object} input
 * @param {string[]} input.namespaces - Every namespace the table must cover
 * @param {Record<string, Object>} input.table - The rows, by namespace
 * @param {string[]} input.stepNames - Names of `USER_CLEANUP_STEPS`
 * @param {string[]} [input.parents] - Namespaces a row may be filed under
 *   (defaults to the table's own)
 * @returns {string[]}
 */
export function erasureCoverageProblems({ namespaces, table, stepNames, parents }) {
  const problems = [];
  const steps = new Set(stepNames);
  const known = new Set(parents || Object.keys(table));
  for (const ns of namespaces) {
    if (!Object.hasOwn(table, ns)) {
      problems.push(`${ns}: in no cleanup step and not exempted`);
    }
  }
  for (const [ns, row] of Object.entries(table)) {
    if (!namespaces.includes(ns)) {
      problems.push(`${ns}: has a row but is not a declared namespace`);
      continue;
    }
    const { filedUnder, step, exempt, keeps } = row || {};
    if (
      keeps !== undefined &&
      (typeof keeps !== 'string' || keeps.trim().length < MIN_EXEMPTION_REASON)
    ) {
      problems.push(`${ns}: what it keeps of a deleted user needs its reason`);
    }
    if (!FILED_UNDER.includes(filedUnder) && !known.has(filedUnder)) {
      problems.push(
        `${ns}: filed under '${filedUnder}', which is neither a person, system nor a namespace`
      );
    }
    if (step !== undefined && exempt !== undefined) {
      problems.push(`${ns}: names a step and an exemption; it is one or the other`);
    }
    if (exempt !== undefined) {
      if (filedUnder === 'user') {
        problems.push(`${ns}: filed under a user, so it cannot be exempted; name its cleanup step`);
      } else if (filedUnder !== 'system') {
        problems.push(
          `${ns}: filed under ${filedUnder}, so it goes with it; name that cleanup step`
        );
      }
      if (typeof exempt !== 'string' || exempt.trim().length < MIN_EXEMPTION_REASON) {
        problems.push(`${ns}: an exemption needs its reason`);
      }
    } else if (typeof step !== 'string' || !step) {
      problems.push(`${ns}: in no cleanup step and not exempted`);
    } else if (!steps.has(step)) {
      problems.push(`${ns}: names the step '${step}', which USER_CLEANUP_STEPS does not have`);
    }
  }
  return problems;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an admin sees of the questions and approvals that wait for an answer
 * (`GET /api/admin/pending-interactions`, #3918).
 *
 * Listed is what holds up a workflow run, what names an approver group, and
 * what belongs to a run of no person. A person's own chat (a question, a tool
 * approval) is left out: only that person can do something about it.
 *
 * A row says which run waits, since when and for whom. It never holds what is
 * asked: the question can quote what a person entered. An admin who may answer
 * reads it from `GET /api/interactions/pending`, which is audited.
 *
 * @module services/run/waitingInteractions
 */
import configCache from '../../configCache.js';
import { loadGroupsConfiguration } from '../../utils/authorization.js';
import { getExecutionRegistry } from '../workflow/ExecutionRegistry.js';
import defaultInteractions from '../loop/InteractionService.js';
import { isInteractionOfNoPerson } from '../loop/runAccess.js';

/** The configured groups by id; empty while they cannot be read, so a row shows the bare id. */
function configuredGroups() {
  try {
    return loadGroupsConfiguration()?.groups ?? {};
  } catch {
    return {};
  }
}

/** The approver groups an interaction names. */
function approverGroupsOf(interaction) {
  const groups = interaction.policy?.approverGroups;
  return Array.isArray(groups) ? groups : [];
}

/**
 * One row of the list.
 *
 * - `waitsFor`: who answers. `groups` with their ids and names, `owner` (the
 *   person the run runs as), or `admins` for a run of no person;
 * - `mayAnswer`: whether an admin may answer it (every kind but `owner`);
 * - `principal`: whom the run runs as, by the id the run was recorded with.
 *
 * @param {Object} interaction
 * @param {Object} sources
 * @param {{get: (id: string) => Promise<Object|null>}} sources.registry
 * @param {Object} sources.groups - The configured groups by id
 * @returns {Promise<Object|null>} Null for one that is not listed
 */
async function rowOf(interaction, { registry, groups }) {
  const source = interaction.source || {};
  const approvers = approverGroupsOf(interaction);
  const ofNoPerson = await isInteractionOfNoPerson(interaction);
  if (!source.executionId && approvers.length === 0 && !ofNoPerson) return null;

  const execution = source.executionId
    ? await registry.get(source.executionId).catch(() => null)
    : null;
  const workflowId = execution?.workflowId ?? null;
  let waitsFor = { type: 'owner' };
  if (approvers.length > 0) {
    waitsFor = {
      type: 'groups',
      groups: approvers.map(id => ({ id, name: groups[id]?.name ?? null }))
    };
  } else if (ofNoPerson) {
    waitsFor = { type: 'admins' };
  }
  return {
    id: interaction.id,
    runId: interaction.runId,
    kind: interaction.kind,
    createdAt: interaction.createdAt,
    expiresAt: interaction.policy?.expiresAt ?? null,
    workflow: workflowId
      ? {
          id: workflowId,
          name: configCache.getWorkflowById(workflowId)?.name ?? execution.workflowName ?? null
        }
      : null,
    stepTitle: source.nodeName ?? null,
    runStartedAt: execution?.startedAt ?? null,
    principal: {
      type: source.anonymous === true ? 'anonymous' : ofNoPerson ? 'system' : 'user',
      id: source.anonymous === true ? null : (source.principalId ?? null)
    },
    waitsFor,
    mayAnswer: waitsFor.type !== 'owner'
  };
}

/**
 * The questions and approvals that wait for an answer, the oldest first.
 *
 * @param {Object} [deps] - Test seams
 * @returns {Promise<Object[]>}
 */
export async function listWaitingInteractions({
  interactions = defaultInteractions,
  registry = getExecutionRegistry(),
  groups = configuredGroups()
} = {}) {
  const pending = await interactions.listPending();
  const rows = await Promise.all(
    pending.map(interaction => rowOf(interaction, { registry, groups }))
  );
  return rows.filter(Boolean);
}

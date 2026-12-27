// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every agent of the installation as an administrator sees it: who is
 * responsible for it, what it can reach and whether it is paused.
 *
 * An administrator never sees what a personal agent is told or knows: its
 * description, goal, instructions, memory, lessons and chats. {@link adminAgentView}
 * therefore builds its answer field by field from an allow-list; it never
 * strips fields from the stored agent, so a field added to agents later stays
 * out until somebody names it here.
 *
 * @module services/agents/agentOverview
 */
import configCache from '../../configCache.js';
import { getLocalizedString } from '../../utils/localize.js';
import { isUserActive } from '../../utils/userManager.js';
import { findUserRecord } from '../scheduler/tasks/ownerPrincipal.js';
import { adminPauseView } from './agentPause.js';
import { hasOwnIdentity } from './agentIdentity.js';
import { consentView } from './consent.js';
import { directoryEntry } from './agentDirectory.js';
import { canChange, createReachResolver } from './agentReach.js';
import { getAgentRepository, isProvidedAgent } from './AgentRepository.js';
import {
  adminProblemView,
  getAgentHealth,
  isShownToAdmins,
  runningAgentRuns
} from './agentHealth.js';

/** What `scope` selects, beside the default. */
export const AGENT_SCOPES = Object.freeze(['provided', 'shared', 'private', 'all']);

/** What `filter` narrows the list to. */
export const AGENT_FILTERS = Object.freeze([
  'canChange',
  'outside',
  'withoutAsking',
  'paused',
  'noOwner'
]);

/** The most versions an agent's page lists. */
const MAX_VERSIONS = 20;

/**
 * Whether the person an agent belongs to still has an account: `active`,
 * `deactivated`, or `gone`. Somebody who signs in through an identity provider
 * without a record in iHub is `active`: nothing says otherwise.
 *
 * @param {{ownerId: string|null, ownerRecorded: boolean}} entry - A directory entry.
 * @param {(userId: string) => {found: boolean, record?: Object, error?: Error}} lookup
 * @returns {'active'|'deactivated'|'gone'|null} null for a provided agent, which has no owner.
 */
export function ownerStateOf(entry, lookup) {
  if (entry.ownerId === null) return null;
  if (!entry.ownerId) return 'gone';
  const { found, record, error } = lookup(entry.ownerId);
  if (found) return isUserActive(record) ? 'active' : 'deactivated';
  return entry.ownerRecorded && !error ? 'gone' : 'active';
}

const userLookup = () => {
  const platform = configCache.getPlatform?.() || {};
  const known = new Map();
  return id => {
    if (!known.has(id)) known.set(id, findUserRecord(id, platform));
    return known.get(id);
  };
};

const modelEntry = modelId =>
  (configCache.getModels?.()?.data || []).find(entry => entry?.id === modelId);

/** The name of a model as administrators see it; its id when it is not configured any more. */
export const modelNameOf = (modelId, language) =>
  getLocalizedString(modelEntry(modelId)?.name, language) || modelId;

function modelOf(content, language) {
  const model = modelEntry(content.model);
  if (!content.model) return null;
  return {
    id: content.model,
    name: modelNameOf(content.model, language),
    available: Boolean(model) && model.enabled !== false
  };
}

/**
 * One agent for an administrator.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} context
 * @param {Object} context.entry - Its directory entry.
 * @param {string|null} context.ownerState
 * @param {Object} context.reach - From `createReachResolver`.
 * @param {string} context.language
 * @returns {Object}
 */
export function adminAgentView(agent, { entry, ownerState, reach, language }) {
  const content = agent.content || {};
  const shares = agent.shares || [];
  return {
    id: agent.id,
    name: entry.name,
    kind: entry.kind,
    owner:
      entry.ownerId === null
        ? null
        : { id: entry.ownerId, name: entry.ownerName, state: ownerState },
    paused: adminPauseView(agent),
    model: modelOf(content, language),
    reach: {
      effect: reach.effect,
      canChange: canChange(reach.effect),
      outside: reach.outside,
      systems: reach.systems,
      webSearch: entry.webSearch,
      projects: (content.tools?.projects || []).length,
      subAgents: content.delegation !== 'off',
      ownIdentity: hasOwnIdentity(agent),
      withoutAsking: entry.withoutAsking
    },
    sharedWith: {
      people: shares.filter(share => share.type === 'user').length,
      groups: shares.filter(share => share.type === 'group').length
    },
    version: agent.version,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt
  };
}

/** Agents nobody is responsible for come first, then those that can change something. */
function rankOf({ ownerState, reach }) {
  if (ownerState === 'gone' || ownerState === 'deactivated') return 0;
  return canChange(reach.effect) ? 1 : 2;
}

/** In list order: rank, name, id. */
function compare(a, b) {
  return (
    a.rank - b.rank || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

const passes = {
  canChange: row => canChange(row.reach.effect),
  outside: row => row.reach.outside,
  withoutAsking: row => row.entry.withoutAsking,
  paused: row => row.entry.paused,
  noOwner: row => row.rank === 0
};

/**
 * A page of the agents of the installation.
 *
 * @param {Object} [options]
 * @param {string} [options.scope] - One of {@link AGENT_SCOPES}.
 * @param {string} [options.q] - Part of the name of the agent or its owner.
 * @param {string} [options.filter] - One of {@link AGENT_FILTERS}.
 * @param {number} [options.limit]
 * @param {{rank: number, name: string, id: string}|null} [options.after] - The last row seen.
 * @param {string} [options.language]
 * @param {Object} [options.repository]
 * @param {Function} [options.reachOf]
 * @param {Function} [options.lookupUser]
 * @returns {Promise<{items: Object[], next: Object|null, counts: Object}>} `counts` is of every
 *   agent, whatever the filters are; `counts.matching` of those that pass them.
 */
export async function listAgentsForAdmin({
  scope = 'all',
  q = '',
  filter = null,
  limit = 50,
  after = null,
  language = 'en',
  repository = getAgentRepository(),
  reachOf = createReachResolver({ language }),
  lookupUser = userLookup()
} = {}) {
  const rows = await Promise.all(
    (await repository.directory.list()).map(async entry => {
      const row = {
        id: entry.id,
        name: entry.name,
        entry,
        reach: await reachOf(entry),
        ownerState: ownerStateOf(entry, lookupUser)
      };
      row.rank = rankOf(row);
      return row;
    })
  );
  const needle = q.trim().toLocaleLowerCase();
  const matching = rows
    .filter(row => scope === 'all' || row.entry.kind === scope)
    .filter(row => !filter || passes[filter](row))
    .filter(
      row =>
        !needle ||
        row.name.toLocaleLowerCase().includes(needle) ||
        String(row.entry.ownerName || '')
          .toLocaleLowerCase()
          .includes(needle)
    )
    .sort(compare);
  const rest = after ? matching.filter(row => compare(row, after) > 0) : matching;
  const page = rest.slice(0, limit);
  const agents = await Promise.all(page.map(row => repository.get(row.id)));
  // From the agent itself, not from the entry, which may be a moment old.
  const viewOf = async agent => {
    const entry = directoryEntry(agent, { provided: isProvidedAgent(agent) });
    return adminAgentView(agent, {
      entry,
      ownerState: ownerStateOf(entry, lookupUser),
      reach: await reachOf(entry),
      language
    });
  };
  const items = [];
  for (const [index, agent] of agents.entries()) {
    // Gone since the directory was read, or an entry left by a failed delete.
    if (!agent) await repository.directory.forget(page[index].id);
    else items.push(await viewOf(agent));
  }
  const last = page.at(-1);
  const count = test => rows.filter(test).length;
  return {
    items,
    next:
      rest.length > page.length && last ? { rank: last.rank, name: last.name, id: last.id } : null,
    counts: {
      matching: matching.length,
      total: rows.length,
      provided: count(row => row.entry.kind === 'provided'),
      shared: count(row => row.entry.kind === 'shared'),
      private: count(row => row.entry.kind === 'private'),
      canChange: count(passes.canChange),
      withoutAsking: count(passes.withoutAsking),
      withoutAskingOutside: count(row => passes.withoutAsking(row) && passes.outside(row)),
      paused: count(passes.paused),
      noOwner: count(passes.noOwner)
    }
  };
}

/**
 * What needs an administrator now: the problems of the agents, the most urgent
 * first, and the figures above the list.
 *
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @param {Object} [options.health]
 * @param {() => Promise<Object[]>} [options.running] - The runs of agents that run now.
 * @param {Function} [options.lookupUser]
 * @returns {Promise<{items: Object[], nextCursor: null, figures: Object}>}
 */
export async function agentHealthForAdmin({
  repository = getAgentRepository(),
  health = getAgentHealth(),
  running = runningAgentRuns,
  lookupUser = userLookup()
} = {}) {
  const [entries, { problems, waitingRuns }, runs] = await Promise.all([
    repository.directory.list(),
    health.list(),
    running()
  ]);
  const agents = new Map(entries.map(entry => [entry.id, entry]));
  const items = [];
  const named = new Set();
  const unnamed = new Set();
  for (const problem of problems) {
    const entry = agents.get(problem.agentId);
    if (!entry) continue;
    if (!isShownToAdmins(problem, entry.kind)) {
      unnamed.add(entry.id);
      continue;
    }
    named.add(entry.id);
    items.push({
      agent: { id: entry.id, name: entry.name, kind: entry.kind },
      owner:
        entry.ownerId === null
          ? null
          : { id: entry.ownerId, name: entry.ownerName, state: ownerStateOf(entry, lookupUser) },
      ...adminProblemView(problem, entry.kind)
    });
  }
  return {
    items,
    nextCursor: null,
    figures: {
      needAttention: named.size,
      privateWithProblem: unnamed.size,
      running: runs.length,
      waiting: waitingRuns,
      withoutAsking: entries.filter(entry => entry.withoutAsking).length
    }
  };
}

/** How an agent starts, from the scheduled tasks that run as it. No task is named. */
async function startsOf(agentId) {
  const { getScheduledTaskRepository } =
    await import('../scheduler/tasks/ScheduledTaskRepository.js');
  const starts = { activeTasks: 0, pausedTasks: 0, webhooks: 0, nextRunAt: null };
  for await (const task of getScheduledTaskRepository().scanTasks()) {
    if (task.agentId !== agentId) continue;
    const active = task.status === 'active';
    starts[active ? 'activeTasks' : 'pausedTasks'] += 1;
    if (active && task.webhook) starts.webhooks += 1;
    if (active && task.nextRunAt && (!starts.nextRunAt || task.nextRunAt < starts.nextRunAt)) {
      starts.nextRunAt = task.nextRunAt;
    }
  }
  return starts;
}

/**
 * One agent for its page in the administration.
 *
 * @param {string} agentId
 * @param {Object} [options] - As {@link listAgentsForAdmin}.
 * @returns {Promise<Object|null>}
 */
export async function describeAgentForAdmin(
  agentId,
  {
    language = 'en',
    repository = getAgentRepository(),
    reachOf = createReachResolver({ language }),
    lookupUser = userLookup(),
    health = getAgentHealth()
  } = {}
) {
  const agent = await repository.get(agentId);
  if (!agent) return null;
  const entry = directoryEntry(agent, { provided: isProvidedAgent(agent) });
  const [reach, problems, starts, versions] = await Promise.all([
    reachOf(entry),
    health.of(agentId),
    startsOf(agentId),
    repository.listVersions(agentId)
  ]);
  const personName = person => person?.name || null;
  const consent = consentView(agent);
  return {
    ...adminAgentView(agent, {
      entry,
      reach,
      ownerState: ownerStateOf(entry, lookupUser),
      language
    }),
    problems: problems
      .filter(problem => isShownToAdmins(problem, entry.kind))
      .map(problem => adminProblemView(problem, entry.kind)),
    starts,
    consent: consent && {
      givenAt: consent.givenAt,
      givenBy: personName(consent.givenBy),
      current: consent.current
    },
    versions: versions.slice(0, MAX_VERSIONS).map(version => ({
      version: version.version,
      savedAt: version.savedAt,
      savedBy: personName(version.savedBy),
      restoredFrom: version.restoredFrom ?? null
    }))
  };
}

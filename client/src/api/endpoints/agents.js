// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';

/**
 * The agents API (`/api/agents`, feature `agents`): the agents a person
 * creates for themselves, their chats, what their runs ended with, and their
 * memory.
 *
 * Nothing here is cached. A failed call rejects with the error of
 * `enhanceApiError`: `status`, `code` (a registry code such as
 * `AGENT_LIMIT_REACHED` or `VERSION_CONFLICT`) and the server's body on
 * `error.originalError.response.data`.
 */

const AGENTS_PATH = '/agents';

/** Path of one agent, with the ID encoded for the URL. */
const agentPath = agentId => `${AGENTS_PATH}/${encodeURIComponent(agentId)}`;

/** One uncached call through the shared error handling. */
const call = request => handleApiResponse(request, null, null, false);

/** The items of a list answer, or none. */
const itemsOf = data => (Array.isArray(data?.items) ? data.items : []);

/**
 * The caller's agents and those shared with them, newest change first, each
 * with its `activity` (`lastActivityAt`, `openItems`, `needsYou`) and `access`
 * (`owner` or `use`), the cap on their number, and whether the caller may
 * share agents.
 *
 * @returns {Promise<{items: Array<Object>, limits: {maxAgentsPerUser: number}, canShare: boolean}>}
 */
export const fetchAgents = async () => {
  const data = await call(() => apiClient.get(AGENTS_PATH));
  return {
    items: itemsOf(data),
    limits: { maxAgentsPerUser: data?.limits?.maxAgentsPerUser || 0 },
    canShare: data?.canShare === true
  };
};

/**
 * One of the caller's agents, with `counts` (`chats`, `scheduledRuns`,
 * `memory`): what goes with it when it is deleted.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const fetchAgent = agentId => call(() => apiClient.get(agentPath(agentId)));

/**
 * The agents an administrator installed from the marketplace, to start an own
 * agent from, with their texts in `language`.
 *
 * @param {string} language
 * @returns {Promise<Array<Object>>}
 */
export const fetchAgentTemplates = async language =>
  itemsOf(
    await call(() => apiClient.get(`${AGENTS_PATH}/templates`, { params: { lang: language } }))
  );

/**
 * Create an agent. `name` and `goal` are required.
 *
 * @param {Object} content
 * @returns {Promise<Object>} The new agent.
 */
export const createAgent = content => call(() => apiClient.post(AGENTS_PATH, content));

/**
 * Change an agent. The change is a new version; `expectedVersion` makes a
 * change against an old version fail with `VERSION_CONFLICT`.
 *
 * @param {string} agentId
 * @param {Object} changes - The content keys to change.
 * @param {number} [expectedVersion]
 * @returns {Promise<Object>} The agent after the change.
 */
export const updateAgent = (agentId, changes, expectedVersion) =>
  call(() =>
    apiClient.patch(agentPath(agentId), {
      ...changes,
      ...(Number.isInteger(expectedVersion) ? { expectedVersion } : {})
    })
  );

/**
 * Delete an agent with its versions, its chats and its memory.
 *
 * @param {string} agentId
 * @returns {Promise<void>}
 */
export const deleteAgent = async agentId => {
  await call(() => apiClient.delete(agentPath(agentId)));
};

/**
 * The chats of an agent, last activity first.
 *
 * @param {string} agentId
 * @param {{limit?: number, cursor?: string}} [options]
 * @returns {Promise<{items: Array<Object>, nextCursor: string|null}>}
 */
export const fetchAgentChats = async (agentId, { limit, cursor } = {}) => {
  const data = await call(() =>
    apiClient.get(`${agentPath(agentId)}/chats`, { params: { limit, cursor } })
  );
  return { items: itemsOf(data), nextCursor: data?.nextCursor ?? null };
};

/**
 * What the runs of an agent ended with, newest first.
 *
 * @param {string} agentId
 * @param {{limit?: number, cursor?: string}} [options]
 * @returns {Promise<{items: Array<Object>, nextCursor: string|null}>}
 */
export const fetchAgentFeed = async (agentId, { limit, cursor } = {}) => {
  const data = await call(() =>
    apiClient.get(`${agentPath(agentId)}/feed`, { params: { limit, cursor } })
  );
  return { items: itemsOf(data), nextCursor: data?.nextCursor ?? null };
};

/**
 * Start a chat with an agent.
 *
 * @param {string} agentId
 * @param {{title?: string}} [options]
 * @returns {Promise<{chatId: string, agentId: string, agentVersion: number, kind: string}>}
 */
export const startAgentChat = (agentId, { title } = {}) =>
  call(() => apiClient.post(`${agentPath(agentId)}/chats`, title ? { title } : {}));

/**
 * Hand one of the caller's chats over to an agent: the agent gets a copy of
 * its text, taken now, in a new chat of kind `handoff`.
 *
 * @param {string} agentId
 * @param {string} chatId - The chat to hand over.
 * @returns {Promise<{chatId: string, agentId: string, agentVersion: number, kind: string}>}
 */
export const handOverChat = (agentId, chatId) =>
  call(() => apiClient.post(`${agentPath(agentId)}/chats`, { handoff: { chatId } }));

/**
 * The memory of an agent: `{ body, version, updatedAt, updatedBy, scope, editable }`.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const fetchAgentMemory = agentId =>
  call(() => apiClient.get(`${agentPath(agentId)}/memory`));

/**
 * Replace the memory of an agent. `expectedVersion` makes a change against
 * an old version fail with `VERSION_CONFLICT`.
 *
 * @param {string} agentId
 * @param {string} body
 * @param {number} expectedVersion
 * @param {string} [expectedScope] - `personal` or `shared`, as the memory was shown; a save is
 *   refused with `VERSION_CONFLICT` once the memory reaches other people than it did.
 * @returns {Promise<Object>} The memory after the change.
 */
export const saveAgentMemory = (agentId, body, expectedVersion, expectedScope) =>
  call(() =>
    apiClient.put(`${agentPath(agentId)}/memory`, {
      body,
      expectedVersion,
      ...(expectedScope ? { expectedScope } : {})
    })
  );

/**
 * Replace the notes the agent keeps itself (`ownNotes`): to correct or clear
 * them. `expectedVersion` is the version of the notes the change was made against.
 *
 * @param {string} agentId
 * @param {string} body
 * @param {number} expectedVersion
 * @returns {Promise<Object>} The memory after the change.
 */
export const saveAgentNotes = (agentId, body, expectedVersion) =>
  call(() => apiClient.put(`${agentPath(agentId)}/memory/notes`, { body, expectedVersion }));

/**
 * Approve notes the agent proposed; `body` is the text as the person edited it.
 *
 * @param {string} agentId
 * @param {string} proposalId
 * @param {string} [body]
 * @returns {Promise<Object>} The memory after the decision.
 */
export const approveAgentNotes = (agentId, proposalId, body) =>
  call(() =>
    apiClient.post(`${agentPath(agentId)}/memory/proposals/${proposalId}/_approve`, {
      ...(typeof body === 'string' ? { body } : {})
    })
  );

/**
 * Reject notes the agent proposed.
 *
 * @param {string} agentId
 * @param {string} proposalId
 * @returns {Promise<void>}
 */
export const rejectAgentNotes = (agentId, proposalId) =>
  call(() => apiClient.delete(`${agentPath(agentId)}/memory/proposals/${proposalId}`));

/**
 * The lessons the learning job found in an agent's runs (owner only, feature
 * `agentLearning`): `{ items, learning, lastPassAt, lastOutcome }`.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const fetchAgentLessons = agentId =>
  call(() => apiClient.get(`${agentPath(agentId)}/lessons`));

/**
 * How long a request to look for lessons may take: the server's pass may take
 * two minutes for its model call, plus reading the runs and storing results.
 */
const COLLECT_LESSONS_TIMEOUT_MS = 180_000;

/**
 * Look for lessons in the agent's runs now: `{ outcome, proposed, found, runs }`.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const collectAgentLessons = agentId =>
  call(() =>
    apiClient.post(
      `${agentPath(agentId)}/lessons/_collect`,
      {},
      { timeout: COLLECT_LESSONS_TIMEOUT_MS }
    )
  );

/**
 * Approve a lesson, with the text as the owner edited it.
 *
 * @param {string} agentId
 * @param {string} lessonId
 * @param {string} [text]
 * @returns {Promise<{lesson: Object, agentVersion: number}>}
 */
export const approveAgentLesson = (agentId, lessonId, text) =>
  call(() =>
    apiClient.post(
      `${agentPath(agentId)}/lessons/${encodeURIComponent(lessonId)}/_approve`,
      text === undefined ? {} : { text }
    )
  );

/**
 * How long a check of a lesson may take: up to three runs and three check
 * tasks one after the other, each two answers side by side and then a grade,
 * each call up to two minutes (6 x 4 min = 24 min), plus some slack.
 */
const CHECK_LESSON_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Check a proposed lesson against the owner's earlier runs: `{ lesson }`
 * with `lesson.check`.
 *
 * @param {string} agentId
 * @param {string} lessonId
 * @returns {Promise<{lesson: Object}>}
 */
export const checkAgentLesson = (agentId, lessonId) =>
  call(() =>
    apiClient.post(
      `${agentPath(agentId)}/lessons/${encodeURIComponent(lessonId)}/_check`,
      {},
      { timeout: CHECK_LESSON_TIMEOUT_MS }
    )
  );

/**
 * Reject a lesson.
 *
 * @param {string} agentId
 * @param {string} lessonId
 * @returns {Promise<{lesson: Object}>}
 */
export const rejectAgentLesson = (agentId, lessonId) =>
  call(() =>
    apiClient.post(`${agentPath(agentId)}/lessons/${encodeURIComponent(lessonId)}/_reject`, {})
  );

/**
 * Hand an agent of one's own over to another person, who has it at once.
 *
 * @param {string} agentId
 * @param {string} ownerId - A user of {@link fetchAgentShareTargets}.
 * @returns {Promise<void>}
 */
export const handOverAgent = async (agentId, ownerId) => {
  await call(() => apiClient.post(`${agentPath(agentId)}/_transfer`, { ownerId }));
};

/**
 * The users and groups the caller may share an agent with.
 *
 * @param {string} [q] - Filters by name; users from two characters on.
 * @returns {Promise<{allowed: Object, users: Array<Object>, groups: Array<Object>}>}
 */
export const fetchAgentShareTargets = (q = '') =>
  call(() => apiClient.get(`${AGENTS_PATH}/share-targets`, { params: q ? { q } : {} }));

/**
 * Replace who an agent is shared with. Only "use" exists: the people reached
 * chat with it as themselves; only the owner changes it.
 *
 * @param {string} agentId
 * @param {Array<{type: 'user'|'group', id: string}>} shares - The complete new list.
 * @returns {Promise<Object>} The agent with its `shares`.
 */
export const updateAgentShares = (agentId, shares) =>
  call(() =>
    apiClient.put(`${agentPath(agentId)}/shares`, {
      shares: shares.map(share => ({ type: share.type, id: share.id }))
    })
  );

/**
 * The caller's own settings of a provided agent: the fields its publisher
 * left open (`model`, `skills`) and the caller's values for them.
 *
 * @param {string} agentId
 * @returns {Promise<{userSettableFields: string[], values: {model?: string, skills?: boolean}}>}
 */
export const fetchAgentSettings = agentId =>
  call(() => apiClient.get(`${agentPath(agentId)}/settings`));

/**
 * Replace the caller's own settings of a provided agent. `model: null` goes
 * back to the agent's own model.
 *
 * @param {string} agentId
 * @param {{model?: string|null, skills?: boolean}} values
 * @returns {Promise<{userSettableFields: string[], values: Object}>}
 */
export const saveAgentSettings = (agentId, values) =>
  call(() => apiClient.put(`${agentPath(agentId)}/settings`, values));

const PROVIDED_PATH = '/admin/agents';

/** Path of one provided agent, with the ID encoded for the URL. */
const providedPath = agentId => `${PROVIDED_PATH}/${encodeURIComponent(agentId)}`;

/**
 * Provided agents (Admin → Agents), newest change first, each with
 * `access.groups` and `userSettableFields`. Needs `publishAgents`.
 *
 * @returns {Promise<Array<Object>>}
 */
export const fetchProvidedAgents = async () =>
  itemsOf(await call(() => apiClient.get(PROVIDED_PATH)));

/**
 * A page of every agent of the installation, for administrators: never what an
 * agent is told or knows.
 *
 * @param {{scope?: string, filter?: string, q?: string, limit?: number, cursor?: string,
 *   lang?: string}} params
 * @returns {Promise<{items: Array<Object>, nextCursor: string|null, counts: Object}>}
 */
export const fetchAllAgents = params =>
  call(() =>
    apiClient.get(PROVIDED_PATH, { params: { scope: 'all', ...params, view: 'overview' } })
  );

/**
 * Which agents need attention, and how many runs run or wait (administrators).
 *
 * @returns {Promise<{items: Object[], nextCursor: null, figures: Object}>}
 */
export const fetchAgentHealth = () => call(() => apiClient.get('/admin/agent-health'));

/**
 * What the agents did in a period (administrators).
 *
 * @param {{range?: string, from?: string, to?: string, agent?: string, lang?: string}} params
 * @returns {Promise<Object>} runs, series, causes, signals, tokens, models and agents
 */
export const fetchAgentActivity = params =>
  call(() => apiClient.get('/admin/agent-activity', { params }));

/**
 * The model outages of the last days that stopped unattended runs (administrators).
 *
 * @param {string} [lang]
 * @returns {Promise<{items: Object[], nextCursor: null}>}
 */
export const fetchModelOutages = lang =>
  call(() => apiClient.get('/admin/agent-outages', { params: { lang } }));

/**
 * Start the runs of an outage again that can start safely (administrators).
 *
 * @param {string} outageId
 * @returns {Promise<{started: number, leftOut: Object<string, number>}>}
 */
export const restartModelOutage = outageId =>
  call(() => apiClient.post(`/admin/agent-outages/${encodeURIComponent(outageId)}/_restart`));

/**
 * One agent for its administration page, a personal one included.
 *
 * @param {string} agentId
 * @param {string} [lang]
 * @returns {Promise<Object>}
 */
export const fetchAgentOverview = (agentId, lang) =>
  call(() => apiClient.get(`${providedPath(agentId)}/overview`, { params: { lang } }));

/**
 * Make an agent ask again when nobody is present (administrators).
 *
 * @param {string} agentId
 * @returns {Promise<void>}
 */
export const withdrawAgentConsent = async agentId => {
  await call(() => apiClient.post(`${providedPath(agentId)}/_withdraw-consent`));
};

/**
 * Give a shared agent nobody is responsible for to a new owner (administrators).
 *
 * @param {string} agentId
 * @param {string} ownerId
 * @returns {Promise<void>}
 */
export const transferAgentAsAdmin = async (agentId, ownerId) => {
  await call(() => apiClient.post(`${providedPath(agentId)}/_transfer`, { ownerId }));
};

/**
 * Make a shared agent nobody is responsible for a provided agent.
 *
 * @param {string} agentId
 * @returns {Promise<void>}
 */
export const provideAgent = async agentId => {
  await call(() => apiClient.post(`${providedPath(agentId)}/_provide`, {}));
};

/**
 * Every user account (administrators), to pick one from.
 *
 * @returns {Promise<Array<{id: string, name: string, username: string, email: string,
 *   active: boolean}>>}
 */
export const fetchUsersForAdmin = async () => {
  const answer = await call(() => apiClient.get('/admin/auth/users'));
  return Object.entries(answer?.users || {}).map(([id, user]) => ({ ...user, id }));
};

/**
 * One provided agent, with `counts` (`people`, `chats`, `tasks`): what a
 * delete touches.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const fetchProvidedAgent = agentId => call(() => apiClient.get(providedPath(agentId)));

/**
 * Provide an agent: its content, `access.groups` and `userSettableFields`.
 *
 * @param {Object} body
 * @returns {Promise<Object>} The new agent.
 */
export const createProvidedAgent = body => call(() => apiClient.post(PROVIDED_PATH, body));

/**
 * Change a provided agent. A change of the content is a new version.
 *
 * @param {string} agentId
 * @param {Object} changes - Content keys, `access`, `userSettableFields`.
 * @param {number} [expectedVersion]
 * @returns {Promise<Object>} The agent after the change.
 */
export const updateProvidedAgent = (agentId, changes, expectedVersion) =>
  call(() =>
    apiClient.patch(providedPath(agentId), {
      ...changes,
      ...(Number.isInteger(expectedVersion) ? { expectedVersion } : {})
    })
  );

/**
 * The shared memory of a provided agent (needs `publishAgents`):
 * `{ body, version, updatedAt, updatedBy, scope, editable }`.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const fetchProvidedAgentMemory = agentId =>
  call(() => apiClient.get(`${providedPath(agentId)}/memory`));

/**
 * Replace the shared memory of a provided agent. `expectedVersion` makes a
 * change against an old version fail with `VERSION_CONFLICT`.
 *
 * @param {string} agentId
 * @param {string} body
 * @param {number} expectedVersion
 * @returns {Promise<Object>} The memory after the change.
 */
export const saveProvidedAgentMemory = (agentId, body, expectedVersion) =>
  call(() => apiClient.put(`${providedPath(agentId)}/memory`, { body, expectedVersion }));

/** Like {@link saveAgentNotes}, for the shared memory of a provided agent (publishers). */
export const saveProvidedAgentNotes = (agentId, body, expectedVersion) =>
  call(() => apiClient.put(`${providedPath(agentId)}/memory/notes`, { body, expectedVersion }));

/** Like {@link approveAgentNotes}, for a provided agent (publishers). */
export const approveProvidedAgentNotes = (agentId, proposalId, body) =>
  call(() =>
    apiClient.post(`${providedPath(agentId)}/memory/proposals/${proposalId}/_approve`, {
      ...(typeof body === 'string' ? { body } : {})
    })
  );

/** Like {@link rejectAgentNotes}, for a provided agent (publishers). */
export const rejectProvidedAgentNotes = (agentId, proposalId) =>
  call(() => apiClient.delete(`${providedPath(agentId)}/memory/proposals/${proposalId}`));

/**
 * The lessons of a provided agent (needs `publishAgents`, feature `agentLearning`):
 * `{ items, learning, lastPassAt, lastOutcome }`, every run as a count.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const fetchProvidedAgentLessons = agentId =>
  call(() => apiClient.get(`${providedPath(agentId)}/lessons`));

/**
 * Look for lessons in a provided agent's runs now, on the caller's quota.
 *
 * @param {string} agentId
 * @returns {Promise<Object>}
 */
export const collectProvidedAgentLessons = agentId =>
  call(() =>
    apiClient.post(
      `${providedPath(agentId)}/lessons/_collect`,
      {},
      { timeout: COLLECT_LESSONS_TIMEOUT_MS }
    )
  );

/**
 * Approve a lesson of a provided agent, with the text as the publisher edited it.
 *
 * @param {string} agentId
 * @param {string} lessonId
 * @param {string} [text]
 * @returns {Promise<{lesson: Object, agentVersion: number}>}
 */
export const approveProvidedAgentLesson = (agentId, lessonId, text) =>
  call(() =>
    apiClient.post(
      `${providedPath(agentId)}/lessons/${encodeURIComponent(lessonId)}/_approve`,
      text === undefined ? {} : { text }
    )
  );

/**
 * Reject a lesson of a provided agent.
 *
 * @param {string} agentId
 * @param {string} lessonId
 * @returns {Promise<{lesson: Object}>}
 */
export const rejectProvidedAgentLesson = (agentId, lessonId) =>
  call(() =>
    apiClient.post(`${providedPath(agentId)}/lessons/${encodeURIComponent(lessonId)}/_reject`, {})
  );

/**
 * Check a proposed lesson of a provided agent against the runs of its own identity.
 *
 * @param {string} agentId
 * @param {string} lessonId
 * @returns {Promise<{lesson: Object}>}
 */
export const checkProvidedAgentLesson = (agentId, lessonId) =>
  call(() =>
    apiClient.post(
      `${providedPath(agentId)}/lessons/${encodeURIComponent(lessonId)}/_check`,
      {},
      { timeout: CHECK_LESSON_TIMEOUT_MS }
    )
  );

/**
 * Delete a provided agent. The chats people had with it stay theirs.
 *
 * @param {string} agentId
 * @returns {Promise<void>}
 */
export const deleteProvidedAgent = async agentId => {
  await call(() => apiClient.delete(providedPath(agentId)));
};

/**
 * Pause an agent: it starts nothing until it is resumed. An admin pauses every
 * agent, a publisher the provided ones; only an admin stops its runs.
 *
 * @param {string} agentId
 * @param {{reason: string, stopRunningRuns?: boolean}} body
 * @returns {Promise<void>}
 */
export const pauseAgent = async (agentId, body) => {
  await call(() => apiClient.post(`${providedPath(agentId)}/_pause`, body));
};

/**
 * Resume a paused agent.
 *
 * @param {string} agentId
 * @returns {Promise<void>}
 */
export const resumeAgent = async agentId => {
  await call(() => apiClient.post(`${providedPath(agentId)}/_resume`, {}));
};

/**
 * One page of what an agent changed in connected systems, newest first
 * (`cursor` from the page before). Administrators only.
 *
 * @param {string} agentId
 * @param {{from?: string, to?: string, integration?: string, result?: string, limit?: number, cursor?: string}} [params]
 * @returns {Promise<{items: Array<Object>, nextCursor: string|null, agent: {id: string, name: string|null, deleted: boolean}}>}
 */
export const fetchAgentChanges = (agentId, params) =>
  call(() => apiClient.get(`${providedPath(agentId)}/changes`, { params }));

/**
 * The same entries as a CSV file.
 *
 * @param {string} agentId
 * @param {{from?: string, to?: string, integration?: string, result?: string}} [params]
 * @returns {Promise<{blob: Blob, truncated: boolean}>} `truncated`: there are more than fit.
 */
export const exportAgentChanges = async (agentId, params) => {
  let truncated = false;
  const blob = await call(async () => {
    const response = await apiClient.get(`${providedPath(agentId)}/changes/_export`, {
      params,
      responseType: 'blob'
    });
    truncated = response.headers?.['x-export-truncated'] === 'true';
    return response;
  });
  return { blob, truncated };
};

/**
 * The groups a provided agent can be given to, each `{ id, name }`.
 *
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
export const fetchProvidedAgentGroups = async () =>
  itemsOf(await call(() => apiClient.get(`${PROVIDED_PATH}/access-groups`)));

/**
 * The groups an agent's own identity can act with (admin only), never one with
 * admin rights, and the installation's token limits of an identity.
 *
 * @returns {Promise<{groups: Array<{id: string, name: string}>, usageLimitDefaults: Object}>}
 */
export const fetchIdentityGroups = async () => {
  const body = await call(() => apiClient.get(`${PROVIDED_PATH}/identity-groups`));
  return { groups: itemsOf(body), usageLimitDefaults: body?.usageLimitDefaults || {} };
};

/**
 * Let an agent run without approval when nobody is present: an unattended run
 * that read content from outside then performs calls that send data out
 * without waiting for a person. The owner of a personal agent, an admin for a
 * provided one.
 *
 * @param {string} agentId
 * @param {{updatedAt?: string}} [seen] - the agent as the person reviewed it; a later
 *   change refuses the consent (409 `VERSION_CONFLICT`)
 * @returns {Promise<{givenBy: {id: string, name: string|null}, givenAt: string, current: boolean}>}
 */
export const giveUnattendedConsent = (agentId, { updatedAt } = {}) =>
  call(() =>
    apiClient.put(`${agentPath(agentId)}/unattended-consent`, updatedAt ? { updatedAt } : {})
  );

/**
 * Withdraw the consent: the next such call waits for a person again.
 *
 * @param {string} agentId
 * @returns {Promise<void>}
 */
export const withdrawUnattendedConsent = async agentId => {
  await call(() => apiClient.delete(`${agentPath(agentId)}/unattended-consent`));
};

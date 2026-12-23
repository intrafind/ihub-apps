// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which agents need attention (`agentProblems.js` decides what a problem is).
 *
 * What is known of an agent is written when one of its runs ends, waits or goes
 * in circles, and by a regular pass on the process that holds the scheduler
 * lock: that a run waits too long, that a planned one did not start and that
 * one shows no sign of life is nothing an event says. An agent without a
 * problem in sight has no document. The list for administrators reads these
 * documents, never the runs.
 *
 * Every write also tells who can solve a new problem, once per agent and cause
 * until it is solved, and counts it.
 *
 * @module services/agents/agentHealth
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { hasAdminAccess } from '../../utils/authorization.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import { isUserActive, loadUsers } from '../../utils/userManager.js';
import { getStorage } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkDocuments } from '../../storage/walk.js';
import { recordAgentProblem, setAgentWaitingRuns } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import runLog from '../loop/RunLog.js';
import { notifyAgentProblem } from '../notifications/producers.js';
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';
import { runStateOf } from '../run/runState.js';
import { getAdmission } from '../run/jobs/admission.js';
import { readUnattendedPause } from '../run/unattendedPause.js';
import { knownGroupsOf } from '../retention/retentionPolicy.js';
import { countRunEnd } from './agentRunCount.js';
import { peekRunEnd } from './agentRunEnd.js';
import { currentAgentSettings } from './agentSettings.js';
import { getAgentRepository } from './AgentRepository.js';
import { isAgentsEnabled } from './agentAccess.js';
import { hasNoOwner } from './agentPause.js';
import { agentKindOf, isIdentityOfAgent } from './runAgent.js';
import { runAgentIdOf } from './runAgentRef.js';
import { onCircling } from './circleWatch.js';
import {
  PROBLEM_KINDS,
  applyFact,
  isEmpty,
  noFacts,
  noticesOf,
  problemsOf,
  silenceOf,
  solverOf
} from './agentProblems.js';

const COMPONENT = 'AgentHealth';

/** Namespace of the facts, one document per agent. */
export const AGENT_HEALTH_NAMESPACE = RUNTIME_NAMESPACES.agentHealth;

const LOCK = { ttlMs: 15000, waitMs: 10000 };

/** A question nobody answered for this long was left behind; the agent does not need anybody. */
export const LEFT_BEHIND_MS = 7 * 24 * 60 * 60_000;

/** At most this many administrators hear of one problem. */
const MAX_ADMINS = 50;

const warn = (message, error) =>
  logger.warn(message, { component: COMPONENT, error: error?.code || error?.message });

function facets() {
  const storage = getStorage();
  return { documents: storage?.documents || null, locks: storage?.locks || null };
}

async function* healthDocuments(documents) {
  for await (const doc of walkDocuments(documents, AGENT_HEALTH_NAMESPACE)) {
    if (doc.data?.facts) yield { agentId: doc.key, ...doc.data };
  }
}

/** The administrators known in users.json, by user id. */
export function administrators() {
  const platform = configCache.getPlatform?.() || {};
  const users = loadUsers(localUsersFile(platform.localAuth))?.users || {};
  return Object.entries(users)
    .filter(([, user]) => isUserActive(user) && hasAdminAccess(knownGroupsOf(user, platform)))
    .slice(0, MAX_ADMINS)
    .map(([id]) => id);
}

const ownerOf = agent => {
  const id = agent.ownerPrincipal?.userId || agent.ownerId;
  return agentKindOf(agent) === 'provided' || hasNoOwner(agent) || !id ? null : String(id);
};

/** The person each waiting run asked and where they answer; the owner when no person is known. */
async function askedPeople(agent, runIds, summaries) {
  const owner = ownerOf(agent);
  return Promise.all(
    runIds.map(async runId => {
      const summary = await summaries.get(runId).catch(() => null);
      const known = summary?.ownerId && summary.identityMode !== 'pseudonymized';
      const person = known && !summary.anonymous ? String(summary.ownerId) : null;
      const chatId = summary?.refs?.chatId;
      // A run of the agent's own identity asked whoever is responsible for it.
      const own = !person || isIdentityOfAgent(person, agent.id);
      return {
        recipient: own ? owner : person,
        link: chatId
          ? `/agents/${agent.id}/chats/${encodeURIComponent(chatId)}`
          : `/agents/${agent.id}`
      };
    })
  );
}

async function send(agent, { problem, to, keys }, { notify, summaries, admins }) {
  const about = { agent: { id: agent.id, name: agent.content?.name }, problem };
  if (to === 'asked') {
    const people = await askedPeople(agent, keys, summaries);
    for (const [index, { recipient, link }] of people.entries()) {
      const asked = { ...problem, cause: keys[index] };
      await notify({ ...about, problem: asked, link, recipients: [recipient] });
    }
    return;
  }
  const forAdmins = to === 'administrators';
  await notify({
    ...about,
    link: forAdmins ? `/admin/agents/${agent.id}` : `/agents/${agent.id}`,
    recipients: forAdmins ? admins() : [ownerOf(agent)]
  });
}

export class AgentHealth {
  /**
   * @param {Object} [deps] - For tests; the installation's own by default.
   */
  constructor({
    repository = getAgentRepository,
    summaries = getRunSummaryRepository,
    settings = () => currentAgentSettings().attention,
    notify = notifyAgentProblem,
    admins = administrators,
    now = () => Date.now()
  } = {}) {
    this._repository = repository;
    this._summaries = summaries;
    this._settings = settings;
    this._notify = notify;
    this._admins = admins;
    this._now = now;
    /** Changes under way, by agent: they are applied in the order they happened. */
    this._queues = new Map();
  }

  /**
   * Apply an event to what is known of an agent. Never throws.
   *
   * @param {string} agentId
   * @param {Object} event - As `applyFact` takes it.
   * @returns {Promise<void>}
   */
  note(agentId, event) {
    const before = this._queues.get(agentId) || Promise.resolve();
    const done = before
      .then(() => this._change(agentId, event))
      .catch(error => warn('What a run says about its agent was not kept', error))
      .finally(() => {
        if (this._queues.get(agentId) === done) this._queues.delete(agentId);
      });
    this._queues.set(agentId, done);
    return done;
  }

  /** Wait for every change under way (tests). */
  async settled() {
    while (this._queues.size > 0) await Promise.all(this._queues.values());
  }

  async _change(agentId, event) {
    const { documents, locks } = facets();
    if (!documents || !locks) return;
    // A healthy agent has nothing to change, and most runs are of one.
    const seen = await documents.get(AGENT_HEALTH_NAMESPACE, agentId);
    if (!seen && isEmpty(applyFact(noFacts(), event))) return;
    const now = this._now();
    const settings = this._settings();
    let told = null;
    await locks.withLock(
      `agent-health:${agentId}`,
      async () => {
        const doc = await documents.get(AGENT_HEALTH_NAMESPACE, agentId);
        const facts = applyFact(doc?.data?.facts || noFacts(), event);
        const agent = isEmpty(facts) ? null : await this._repository().get(agentId);
        if (!agent) {
          if (doc) await documents.delete(AGENT_HEALTH_NAMESPACE, agentId);
          return;
        }
        const { marks, notices, begun } = noticesOf(
          doc?.data?.marks || {},
          problemsOf(facts, settings, now),
          { agentKind: agentKindOf(agent), settings, now }
        );
        const next = { facts, marks };
        if (JSON.stringify(next) !== JSON.stringify(doc?.data)) {
          await documents.put(AGENT_HEALTH_NAMESPACE, agentId, next, {
            ownerId: agentId,
            etag: doc ? doc.etag : null
          });
        }
        told = { agent, notices, begun };
      },
      LOCK
    );
    if (!told) return;
    for (const kind of told.begun) recordAgentProblem(kind);
    for (const notice of told.notices) {
      await send(told.agent, notice, {
        notify: this._notify,
        admins: this._admins,
        summaries: this._summaries()
      }).catch(error => warn('A problem of an agent was not told', error));
    }
  }

  /** Which waiting runs of the facts wait no longer: answered elsewhere, deleted or left behind. */
  async _settledRuns(waiting, now) {
    const settled = [];
    for (const [runId, { since }] of Object.entries(waiting)) {
      const summary = await this._summaries()
        .get(runId)
        // Not readable now: it waits until the next pass says otherwise.
        .catch(() => ({ status: 'paused' }));
      const open = summary?.status === 'paused' || summary?.status === 'running';
      if (!open || now - Date.parse(since) >= LEFT_BEHIND_MS) settled.push(runId);
    }
    return settled;
  }

  /**
   * The regular pass: what no event says.
   *
   * @param {Object} [sources]
   * @param {() => AsyncIterable<Object>} [sources.tasks] - Every scheduled task.
   * @param {() => Promise<Object[]>} [sources.running] - {@link runningAgentRuns}
   * @param {(runId: string) => Promise<Object>} [sources.stateOf]
   * @param {() => Promise<{paused: boolean}>} [sources.unattendedPause]
   * @returns {Promise<void>}
   */
  async check({
    tasks = storedTasks,
    running = runningAgentRuns,
    stateOf = runStateOf,
    unattendedPause = readUnattendedPause
  } = {}) {
    const { documents } = facets();
    if (!documents) return;
    const now = this._now();
    const at = new Date(now).toISOString();
    const known = new Map();
    for await (const { agentId, facts } of healthDocuments(documents)) known.set(agentId, facts);

    const found = new Map([...known.keys()].map(agentId => [agentId, { tasks: {}, stalled: 0 }]));
    const of = agentId => {
      if (!found.has(agentId)) found.set(agentId, { tasks: {}, stalled: 0 });
      return found.get(agentId);
    };
    const { paused } = await unattendedPause();
    for await (const task of tasks()) {
      if (!isAgentId(task?.agentId)) continue;
      const silence = silenceOf(task, now, { unattendedPaused: paused });
      if (silence) of(task.agentId).tasks[task.id] = silence;
    }
    for (const { runId, agentId } of await running()) {
      if ((await stateOf(runId)).stalled === true) of(agentId).stalled += 1;
    }

    const waits = { within: 0, overdue: 0 };
    const limitMs = this._settings().waitingHours * 60 * 60_000;
    for (const [agentId, { tasks: silent, stalled }] of found) {
      const facts = known.get(agentId) || noFacts();
      const settled = await this._settledRuns(facts.waiting, now);
      for (const [runId, { since }] of Object.entries(facts.waiting)) {
        if (settled.includes(runId)) continue;
        waits[limitMs > 0 && now - Date.parse(since) >= limitMs ? 'overdue' : 'within'] += 1;
      }
      await this.note(agentId, {
        type: 'checked',
        at,
        settled,
        tasks: silent,
        stalled: stalled > 0 ? { count: stalled, since: facts.stalled?.since || at } : null
      });
    }
    setAgentWaitingRuns(waits);
  }

  /**
   * The problems of every agent, the most urgent first, and the runs that wait.
   *
   * @returns {Promise<{problems: Object[], waitingRuns: number}>} Each problem with its
   *   `agentId` and `adminsToldAt`.
   */
  async list() {
    const { documents } = facets();
    const problems = [];
    let waitingRuns = 0;
    if (!documents) return { problems, waitingRuns };
    for await (const { agentId, facts, marks } of healthDocuments(documents)) {
      waitingRuns += Object.keys(facts.waiting).length;
      problems.push(...this._listed(agentId, facts, marks));
    }
    problems.sort(
      (a, b) =>
        PROBLEM_KINDS.indexOf(a.kind) - PROBLEM_KINDS.indexOf(b.kind) ||
        (a.since < b.since ? -1 : a.since > b.since ? 1 : 0)
    );
    return { problems, waitingRuns };
  }

  /** Forget what went wrong with an agent: it got a new owner, or lost its own. */
  async forget(agentId) {
    const { documents, locks } = facets();
    if (!documents || !locks || !isAgentId(agentId)) return;
    await locks.withLock(
      `agent-health:${agentId}`,
      () => documents.delete(AGENT_HEALTH_NAMESPACE, agentId),
      LOCK
    );
  }

  /** The problems of one agent, as {@link list} has them. */
  async of(agentId) {
    const { documents } = facets();
    const doc = documents ? await documents.get(AGENT_HEALTH_NAMESPACE, agentId) : null;
    return doc?.data?.facts ? this._listed(agentId, doc.data.facts, doc.data.marks) : [];
  }

  _listed(agentId, facts, marks) {
    return problemsOf(facts, this._settings(), this._now()).map(
      ({ kind, cause, since, count, runId }) => ({
        agentId,
        kind,
        cause,
        since,
        count,
        runId,
        adminsToldAt: marks?.[kind]?.adminsAt || null
      })
    );
  }
}

async function* storedTasks() {
  const { getScheduledTaskRepository } =
    await import('../scheduler/tasks/ScheduledTaskRepository.js');
  yield* getScheduledTaskRepository().scanTasks();
}

/**
 * The runs of agents that run now, without those another run started, from the
 * records of the queue: they hold only runs that have not ended.
 *
 * @param {Object} [deps]
 * @param {Object} [deps.admission]
 * @returns {Promise<Array<{runId: string, agentId: string}>>}
 */
export async function runningAgentRuns({ admission = getAdmission() } = {}) {
  const { quotas } = await admission.snapshot();
  return quotas
    .flatMap(quota => quota.entries)
    .filter(entry => entry.state === 'running' && entry.agentId && !entry.parentRunId)
    .map(({ runId, agentId }) => ({ runId, agentId }));
}

let health = null;

/** The process-wide health of agents. */
export function getAgentHealth() {
  health ??= new AgentHealth();
  return health;
}

async function noteRunEnd(
  { runId, kind, status, refs, parentRunId, failureCode, at, known },
  named
) {
  let run = { refs, kind, parentRunId };
  if (!known) {
    // Settled for a run this process never had: its summary says whose it is.
    run = (await getRunSummaryRepository().get(runId)) || run;
  }
  const agentId = runAgentIdOf(run.refs || {});
  if (!agentId) return;
  await countRunEnd({ ...run, agentId, status, failureCode, at }, named);
  await getAgentHealth().note(
    agentId,
    status === 'paused'
      ? { type: 'waits', runId, at }
      : {
          type: 'ended',
          runId,
          status,
          kind: run.kind,
          parentRunId: run.parentRunId || null,
          failureCode,
          at
        }
  );
}

/**
 * Keep what the runs on this process say about their agents. Call it once per
 * process; the answer stops it.
 *
 * @param {Object} [log] - The run ledger.
 * @returns {() => void}
 */
export function watchAgentRuns(log = runLog) {
  const stops = [
    log.onRunEnd(end => {
      if (end.known && !runAgentIdOf(end.refs)) return;
      if (!isAgentsEnabled()) return;
      // Read now: the end the agent named is gone once its answer is stored.
      void noteRunEnd(end, peekRunEnd(end.runId)).catch(error =>
        warn('The end of a run was not looked at', error)
      );
    }),
    log.onRunWait(({ runId, waits, refs, at }) => {
      const agentId = runAgentIdOf(refs);
      if (!agentId || !isAgentsEnabled()) return;
      void getAgentHealth().note(agentId, { type: waits ? 'waits' : 'resumed', runId, at });
    }),
    onCircling(({ runId, agentId, cause }) => {
      void getAgentHealth().note(agentId, {
        type: 'circling',
        runId,
        cause,
        at: new Date().toISOString()
      });
    })
  ];
  return () => stops.forEach(stop => stop());
}

/**
 * How an agent said a run ended that nobody watched. Never throws.
 *
 * @param {Object} params
 * @param {string} params.agentId
 * @param {string} params.runId
 * @param {{endState: string, reason?: string}} params.end
 * @param {string|null} params.personId - The person of the chat, who gets a notice of their own.
 * @returns {Promise<void>}
 */
export async function noteAgentEnd({ agentId, runId, end, personId }) {
  if (end.endState !== 'blocked' && end.endState !== 'needs_attention') return;
  try {
    const agent = await getAgentRepository().get(agentId);
    if (!agent) return;
    await getAgentHealth().note(agentId, {
      type: 'blocked',
      runId,
      endState: end.endState,
      reason: end.reason,
      ownerTold: Boolean(personId) && ownerOf(agent) === String(personId),
      at: new Date().toISOString()
    });
  } catch (error) {
    warn('The end an agent named was not looked at', error);
  }
}

/** The regular pass as a source of the scheduler: it runs when the index is built. */
export class AgentHealthSource {
  constructor({ health: own } = {}) {
    this.id = 'agent-health';
    this._health = own;
  }

  /** @param {{reason?: string}} [params] - Why the scheduler asks for a pass. */
  async rebuild({ reason } = {}) {
    if (!isAgentsEnabled()) return this.clear();
    // The scheduler starts, maybe after a downtime: what came due meanwhile starts
    // only now, so a planned run is not late yet. The next pass looks.
    if (reason === 'owner') return;
    await withSpan('agent_health.check', { root: true }, () =>
      (this._health || getAgentHealth()).check()
    );
  }

  async runDue() {}

  clear() {
    setAgentWaitingRuns(null);
  }
}

/**
 * The problems of agents for administrators.
 *
 * A private agent with a problem is counted, not named: its owner was told, and
 * an administrator can do nothing about it. Only a run without a sign of life
 * is listed, since that is a matter of operations.
 *
 * @param {Object} problem - From {@link AgentHealth#list}.
 * @param {string} agentKind
 * @returns {boolean} Whether an administrator sees it.
 */
export function isShownToAdmins(problem, agentKind) {
  return agentKind !== 'private' || problem.kind === 'not_moving';
}

/** A problem as an administrator sees it. */
export function adminProblemView({ agentId: _agentId, ...problem }, agentKind) {
  return { ...problem, solver: solverOf(problem.kind, agentKind) };
}

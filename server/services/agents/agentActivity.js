// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the agents did in a period, for administrators: runs by how they ended,
 * why runs failed, and tokens by model and by agent.
 *
 * All figures come from the usage records (`usage/usageQuery.js`), so they
 * agree with Admin → Usage Reports. Provided and shared agents are named, all
 * others are one figure without a name (`agentUsageNames.js`).
 *
 * "Done" is what an agent says about itself; nobody checked it. The answer
 * therefore also says what people think of it: approvals they refused, runs
 * they stopped and bad ratings.
 *
 * @module services/agents/agentActivity
 */
import {
  averageRating,
  cacheKey,
  cachedResult,
  computeWindow,
  maybeFlush,
  resolveRange,
  windowInfo
} from '../usage/usageQuery.js';
import { emptyAgentRuns, emptyStats, mergeAgentRuns, mergeEntries } from '../usage/rollup.js';
import { AGENT_RUN_ENDS } from '../usage/callRecord.js';
import { isUsageTrackingEnabled } from '../usage/usageRecorder.js';
import { getQuotaStatus } from '../quota/quotaService.js';
import { getAgentRepository } from './AgentRepository.js';
import { hasOwnIdentity, resolveAgentIdentity } from './agentIdentity.js';
import { UNNAMED_AGENTS, agentUsageNames } from './agentUsageNames.js';
import { modelNameOf } from './agentOverview.js';

const RATINGS = [1, 2, 3, 4, 5];

/** Ratings of one or two of five; a thumbs down is stored as one. */
const badRatings = ratings => (ratings?.[1] || 0) + (ratings?.[2] || 0);

const emptyRatings = () => ({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });

function addRatings(target, source) {
  for (const key of RATINGS) target[key] += source?.[key] || 0;
}

const emptyEntry = () => ({ ...emptyStats(), models: {} });
const tokensOf = counters => (counters?.promptTokens || 0) + (counters?.completionTokens || 0);

/** Every way a run can end with its number, zero included. */
const endsOf = byEnd => Object.fromEntries(AGENT_RUN_ENDS.map(end => [end, byEnd[end] || 0]));

/** The figures of a rollup per agent, reduced to one agent when `agentId` is given. */
function figuresOf(rollup, { fold }, agentId) {
  const only = map =>
    agentId ? Object.fromEntries(Object.entries(map).filter(([key]) => key === agentId)) : map;
  return {
    usage: only(fold(rollup.byAgent, emptyEntry, mergeEntries)),
    runs: only(fold(rollup.agentRuns, emptyAgentRuns, mergeAgentRuns)),
    ratings: only(fold(rollup.feedback?.byAgent, emptyRatings, addRatings))
  };
}

function totalsOf({ usage, runs, ratings }) {
  const total = {
    usage: emptyEntry(),
    runs: emptyAgentRuns(),
    ratings: emptyRatings()
  };
  Object.values(usage).forEach(entry => mergeEntries(total.usage, entry));
  Object.values(runs).forEach(entry => mergeAgentRuns(total.runs, entry));
  Object.values(ratings).forEach(entry => addRatings(total.ratings, entry));
  return total;
}

const share = (part, whole) => (whole ? part / whole : 0);

/** The tokens of an average run; null without a run that was counted. */
const perRun = runs => (runs?.runs ? Math.round(runs.tokens / runs.runs) : null);

function modelsOf(entry, language) {
  return Object.entries(entry.models)
    .map(([id, counters]) => ({
      id,
      name: modelNameOf(id, language),
      tokens: tokensOf(counters),
      calls: counters.requests || 0
    }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
}

/**
 * The window that is used up most. A limit of 0 for one model only keeps the
 * identity off that model: it is always "used up" and says nothing about the rest.
 *
 * @param {Object[]} buckets - From `getQuotaStatus`
 * @returns {Object|null}
 */
export function nearestLimit(buckets) {
  const [nearest] = buckets
    .filter(({ limit, modelName }) => limit > 0 || !modelName)
    .sort((a, b) => b.percent - a.percent);
  if (!nearest) return null;
  const { window, used, limit, percent, resetAt, modelName } = nearest;
  return { window, used, limit, percent, resetAt, modelName };
}

/**
 * How near the identity of an agent is to a limit: the window that is used up
 * most. Null for an agent that runs as people, or has no limit.
 */
async function limitOf(agentId, language, repository) {
  const agent = await repository.get(agentId);
  if (!hasOwnIdentity(agent)) return null;
  const { ok, principal } = await resolveAgentIdentity(agent);
  if (!ok) return null;
  const { buckets } = await getQuotaStatus(principal, { language });
  return nearestLimit(buckets);
}

/** A row of the table; what one agent of many used per run says nothing when they are summed. */
async function agentRow(key, { current, before, names, language, repository }) {
  const agent = names.describe(key);
  const entry = current.usage[key] || emptyEntry();
  const named = agent.id !== null;
  return {
    agent,
    models: modelsOf(entry, language).map(({ id, name }) => ({ id, name })),
    tokens: tokensOf(entry),
    previousTokens: tokensOf(before.usage[key]),
    runs: current.runs[key]?.runs || 0,
    tokensPerRun: named ? perRun(current.runs[key]) : null,
    calls: entry.requests,
    backupShare: share(entry.backupCalls, entry.requests),
    limit: named ? await limitOf(key, language, repository) : null
  };
}

/**
 * The activity of all agents, or of one.
 *
 * @param {Object} params - `range`, `from`, `to` as for the usage reports.
 * @param {Object} [options]
 * @param {string|null} [options.agentId] - Only this agent, a provided or shared one.
 * @param {string} [options.language]
 * @param {Object} [options.repository]
 * @param {number} [options.now]
 * @returns {Promise<Object|null>} null for an agent that is private or not known
 */
export async function agentActivity(
  params,
  { agentId = null, language = 'en', repository = getAgentRepository(), now = Date.now() } = {}
) {
  const resolved = resolveRange(params, now);
  // Read before the cache: an agent can become private while its figures are kept.
  const names = await agentUsageNames({ repository });
  if (agentId && !names.describe(agentId).id) return null;
  const extra = `${agentId || ''}|${language}|${names.version}`;
  return cachedResult(cacheKey('agent-activity', resolved, extra), async () => {
    await maybeFlush(resolved, now);
    const { granularity, previous } = resolved;
    const point = rollup => ({
      ends: endsOf(totalsOf(figuresOf(rollup, names, agentId)).runs.byEnd)
    });
    const [window, windowBefore] = await Promise.all([
      computeWindow(resolved, point),
      computeWindow({ ...previous, granularity })
    ]);
    const current = figuresOf(window.rollup, names, agentId);
    const before = figuresOf(windowBefore.rollup, names, agentId);
    const total = totalsOf(current);
    const totalBefore = totalsOf(before);
    const keys = new Set([...Object.keys(current.usage), ...Object.keys(current.runs)]);
    if (agentId) keys.add(agentId);
    const rows = await Promise.all(
      [...keys].map(key => agentRow(key, { current, before, names, language, repository }))
    );
    const ratings = RATINGS.reduce((n, key) => n + total.ratings[key], 0);
    return {
      ...windowInfo(resolved),
      generatedAt: new Date(now).toISOString(),
      tracking: isUsageTrackingEnabled(),
      runs: {
        total: total.runs.runs,
        previous: totalBefore.runs.runs,
        ends: endsOf(total.runs.byEnd)
      },
      series: window.series.map(({ t, ends, month }) => ({ t, ends, ...(month ? { month } : {}) })),
      causes: Object.entries(total.runs.byCause)
        .map(([category, count]) => ({ category, count }))
        .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category)),
      signals: {
        rejectedApprovals: total.runs.rejected,
        stoppedRuns: total.runs.byEnd.stopped || 0,
        badRatings: badRatings(total.ratings),
        ratings,
        averageRating: averageRating(total.ratings)
      },
      tokens: {
        total: tokensOf(total.usage),
        previous: tokensOf(totalBefore.usage),
        perRun: perRun(total.runs)
      },
      models: modelsOf(total.usage, language),
      agents: rows.sort(
        (a, b) =>
          Number(a.agent.kind === UNNAMED_AGENTS) - Number(b.agent.kind === UNNAMED_AGENTS) ||
          b.tokens - a.tokens ||
          a.agent.name.localeCompare(b.agent.name)
      )
    };
  });
}

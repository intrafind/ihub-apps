// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The consent to run without approval (#3783): the owner of a personal agent,
 * or an admin for a provided one, lets the agent's unattended runs perform an
 * external write after they read content from outside, without a person
 * approving each call.
 *
 * The consent covers the agent as it was when it was given: a scope hash over
 * what the agent can reach (its tools and connected systems, skills, fixed
 * procedure and identity). When one of those changes, the hash no longer
 * matches and the consent no longer counts, so it is asked again. Changing the
 * instructions, the goal or the name keeps it.
 *
 * It only lifts the taint gate (`run/seams/taintGate.js`); it never lowers an
 * approval an admin or a tool configured. It is stored on the agent, not in a
 * version, and only `PUT`/`DELETE /api/agents/{agentId}/unattended-consent`
 * set it.
 *
 * @module services/agents/consent
 */
import { createHash } from 'node:crypto';

/**
 * Order by UTF-16 code units, the same on every machine and locale: the hash
 * of a consent must not change with the server's language settings.
 */
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** JSON with the keys of every object sorted, so equal content hashes equally. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort(byCodeUnit)
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * The tools with every list of plain values sorted: the lists are sets
 * (integrations by id, their actions, projects), so their order does not change
 * what the agent can reach.
 */
function asSets(value) {
  if (Array.isArray(value)) {
    const items = value.map(asSets);
    const plain = items.every(item => item === null || typeof item !== 'object');
    const keyed = items.every(item => typeof item?.id === 'string');
    if (plain) return [...items].sort((x, y) => byCodeUnit(JSON.stringify(x), JSON.stringify(y)));
    // Bindings of one integration each, such as the integrations with their actions.
    if (keyed) return [...items].sort((x, y) => byCodeUnit(x.id, y.id));
    return items;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, asSets(item)]));
  }
  return value;
}

/**
 * What the consent covers: what the agent can reach and as whom it runs.
 *
 * @param {Object} agent - The stored agent (its `content` and `identity`).
 * @returns {string} A sha256 hex digest.
 */
export function consentScopeHash(agent) {
  const identity =
    agent?.identity?.mode === 'own'
      ? { mode: 'own', groups: [...(agent.identity.groups || [])].map(String).sort(byCodeUnit) }
      : { mode: 'user' };
  const content = agent?.content || {};
  const scope = {
    tools: asSets(content.tools || {}),
    skills: content.skills === true,
    mode: content.mode || 'free',
    procedure: content.mode === 'fixed' ? content.procedure || null : null,
    identity
  };
  return createHash('sha256').update(canonical(scope)).digest('hex');
}

/**
 * The agent of a run as its context carries it: id, version and the scope it
 * was prepared with. The scope is that of the resolved agent, with the
 * person's own settings, fixed for the whole run, so a consent given later
 * for a narrower scope does not cover it.
 *
 * @param {{record: Object, version?: number|null}|null|undefined} resolved - from `resolveAgentForChat` or `resolveAgentAsIdentity`
 * @returns {{id: string, version: number|null, scopeHash: string}|null}
 */
export function runAgentOf(resolved) {
  if (!resolved?.record?.id) return null;
  return {
    id: resolved.record.id,
    version: resolved.version ?? null,
    scopeHash: consentScopeHash(resolved.record)
  };
}

/**
 * The consent as stored on the agent.
 *
 * @param {Object} agent
 * @param {{id: string, name?: string}} actor
 * @param {string} [now]
 * @returns {{givenBy: {id: string, name: string|null}, givenAt: string, scopeHash: string}}
 */
export function consentRecord(agent, actor, now = new Date().toISOString()) {
  return {
    givenBy: { id: String(actor.id), name: actor.name ? String(actor.name) : null },
    givenAt: now,
    scopeHash: consentScopeHash(agent)
  };
}

/**
 * Whether the agent carries a consent that still covers it.
 *
 * @param {Object|null|undefined} agent
 * @returns {boolean}
 */
export function hasValidConsent(agent) {
  const consent = agent?.unattendedConsent;
  if (!consent?.scopeHash) return false;
  return consent.scopeHash === consentScopeHash(agent);
}

/**
 * The agent without a consent that no longer covers it: a save that changes
 * what the consent covers ends it, so that changing the scope back later does
 * not bring it back without a new decision.
 *
 * @param {Object} agent
 * @returns {Object}
 */
export function withoutLapsedConsent(agent) {
  if (!agent?.unattendedConsent || hasValidConsent(agent)) return agent;
  const { unattendedConsent: _lapsed, ...rest } = agent;
  return rest;
}

/**
 * The consent as the API shows it: who gave it and when, and whether it still
 * covers the agent (`current: false` after a tool or connected system changed).
 *
 * @param {Object} agent
 * @returns {{givenBy: Object, givenAt: string, current: boolean}|null}
 */
export function consentView(agent) {
  const consent = agent?.unattendedConsent;
  if (!consent) return null;
  return {
    givenBy: { ...consent.givenBy },
    givenAt: consent.givenAt,
    current: hasValidConsent(agent)
  };
}

/**
 * Whether the agent of a run carries a valid consent for this run, read from
 * storage at the call: a consent withdrawn mid-run counts from the next call on.
 *
 * Whose run it is matters. The consent of a personal agent is its owner's: it
 * covers the owner's runs only, never the runs of a person the agent is shared
 * with, which act with that person's rights and accounts. The consent of a
 * provided agent is an admin's, given for everyone it is provided for, and is
 * checked against what the person runs: their own settings of the fields the
 * publisher left open (`skills`) are part of the scope.
 *
 * @param {string|null|undefined} agentId
 * @param {Object} [options]
 * @param {string|null} [options.principalId] - The id of the principal the run acts as.
 * @param {number|string|null} [options.agentVersion] - The version of the agent the run was
 *   prepared with; the consent must cover that version's scope too.
 * @param {string|null} [options.scopeHash] - The scope the run was prepared with
 *   (`consentScopeHash` of the agent as the run used it); when given, the consent must
 *   cover exactly that scope.
 * @param {{get: (id: string) => Promise<Object|null>}} [options.repository]
 * @param {{get: (agentId: string, userId: string) => Promise<Object|null>}} [options.settings]
 * @returns {Promise<boolean>}
 */
export async function agentHasConsent(
  agentId,
  { principalId = null, agentVersion = null, scopeHash = null, repository, settings } = {}
) {
  if (!agentId || !principalId) return false;
  try {
    const { getAgentRepository, isProvidedAgent } = await import('./AgentRepository.js');
    const repo = repository || getAgentRepository();
    if (!repo?.isAvailable?.() && !repository) return false;
    const agent = await repo.get(String(agentId));
    if (!agent) return false;
    if (!isProvidedAgent(agent) && String(agent.ownerId) !== String(principalId)) return false;
    const provided = isProvidedAgent(agent);
    const asRun = a => (provided ? asRunBy(a, String(principalId), settings) : a);
    if (!hasValidConsent(await asRun(agent))) return false;
    // The scope the run was prepared with, the person's own settings included:
    // the run keeps it even when the agent or those settings change later.
    if (typeof scopeHash === 'string') return agent.unattendedConsent.scopeHash === scopeHash;
    // The run keeps the tools it was prepared with: a consent given for the
    // agent as it is now covers the run only when the run's version had the
    // same scope (a run of a wider version is not covered by consent to a
    // narrower one).
    return coversPreparedVersion(repo, agent, agentVersion, asRun);
  } catch {
    // No answer is no consent: the call waits for a person.
    return false;
  }
}

/**
 * Whether the consent of the agent also covers the version a run was prepared
 * with: the same scope, read from that version's stored content. A version
 * that cannot be read is not covered.
 */
async function coversPreparedVersion(repo, agent, agentVersion, asRun) {
  if (agentVersion === null || agentVersion === undefined) return true;
  const version = Number(agentVersion);
  if (version === agent.version) return true;
  const stored = await repo.getVersion?.(String(agent.id), version);
  if (!stored?.content) return false;
  const prepared = await asRun({ ...agent, content: stored.content });
  return consentScopeHash(prepared) === agent.unattendedConsent.scopeHash;
}

/** A provided agent with the person's own values for the fields its publisher left open. */
async function asRunBy(agent, principalId, settings) {
  const open = agent.userSettableFields || [];
  if (open.length === 0) return agent;
  const { applyUserSettings, getAgentUserSettingsStore } = await import('./agentUserSettings.js');
  const values = await (settings || getAgentUserSettingsStore()).get(agent.id, principalId);
  if (!values) return agent;
  return { ...agent, content: applyUserSettings(agent.content, open, values) };
}

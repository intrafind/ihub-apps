// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may use agents, publish them, and run them while nobody is present.
 *
 * Three group permissions decide, and each has effect only while the feature
 * `agents` is on:
 *
 * | Permission | UI | Means |
 * | --- | --- | --- |
 * | `agents` | Use agents / Agenten nutzen | Create agents of one's own and chat with them |
 * | `publishAgents` | Publish agents / Agenten bereitstellen | Provide agents for other users; `adminAccess` implies it |
 * | `scheduledTasks` | Unattended work / Unbeaufsichtigte Ausführung | Let an agent run when nobody is present: a schedule, a webhook, a follow-up |
 *
 * Anonymous callers, OAuth clients, agent principals and third-party apps
 * holding a user-delegated token never hold agents
 * (`utils/authorization.js` clears the permissions of the last two; this
 * module refuses all of them again, so a hand-edited group cannot open
 * agents to them). A personal API key acts as its user.
 *
 * Pure apart from the cached feature flags.
 *
 * @module services/agents/agentAccess
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { isAnonymousUser } from '../loop/runIdentity.js';

/** The feature flag of agents. */
export const AGENTS_FEATURE = 'agents';

/**
 * Whether agents are switched on.
 *
 * @param {Object} [featureConfig] - Saved feature flags; the cached ones when omitted.
 * @returns {boolean}
 */
export function isAgentsEnabled(featureConfig) {
  const features = featureConfig ?? configCache.getFeatures?.() ?? {};
  return isFeatureEnabled(AGENTS_FEATURE, features);
}

/**
 * Whether a principal can hold agents at all: signed in, a person (not an
 * OAuth client or an agent), and not a third-party app acting for a user.
 *
 * @param {Object|undefined} user - `req.user`, or a run's principal.
 * @returns {boolean}
 */
export function canHoldAgents(user) {
  if (!user || isAnonymousUser(user)) return false;
  if (user.isOAuthClient || user.isAgent === true) return false;
  if (user.authMode === 'oauth_authorization_code') return false;
  return true;
}

/**
 * Whether a principal may use agents: the feature is on, the principal can
 * hold agents and holds the permission `agents`.
 *
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @param {Object} [featureConfig] - Saved feature flags, for tests.
 * @returns {boolean}
 */
export function mayUseAgents(user, featureConfig) {
  return isAgentsEnabled(featureConfig) && canHoldAgents(user) && user.permissions?.agents === true;
}

/**
 * Whether a principal may publish agents for other users. `adminAccess`
 * implies the permission; `authorization.js` resolves it that way.
 *
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @param {Object} [featureConfig] - Saved feature flags, for tests.
 * @returns {boolean}
 */
export function mayPublishAgents(user, featureConfig) {
  return (
    isAgentsEnabled(featureConfig) &&
    canHoldAgents(user) &&
    user.permissions?.publishAgents === true
  );
}

/**
 * Why a run of an agent may not start for this principal, or null when it
 * may. Asked when a run is built from an agent, and again at every fire of a
 * run that starts with nobody present.
 *
 * @param {Object|undefined} principal - The identity the run acts as, with resolved permissions.
 * @param {Object} [options]
 * @param {boolean} [options.unattended=false] - Nobody is present to answer (`RunContext.unattended`).
 * @param {Object} [options.featureConfig] - Saved feature flags, for tests.
 * @returns {null | {code: 'AGENTS_NOT_ALLOWED'|'AGENT_UNATTENDED_NOT_ALLOWED', message: string}}
 *
 * @example
 * const refusal = agentRunRefusal(context.principal, { unattended: context.unattended });
 * if (refusal) throw new ServiceError(refusal.code, refusal.message);
 */
export function agentRunRefusal(principal, { unattended = false, featureConfig } = {}) {
  if (!mayUseAgents(principal, featureConfig)) {
    return { code: 'AGENTS_NOT_ALLOWED', message: 'The principal may not use agents' };
  }
  if (unattended && principal.permissions?.scheduledTasks !== true) {
    return {
      code: 'AGENT_UNATTENDED_NOT_ALLOWED',
      message: 'The principal may not let an agent run while nobody is present'
    };
  }
  return null;
}

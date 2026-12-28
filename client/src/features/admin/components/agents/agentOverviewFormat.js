// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The words for an agent in the administration, from what the server decided about it. */

/**
 * Who has the agent: "Private", "Shared with 3 people and 1 group", "Provided".
 *
 * @param {Function} t
 * @param {Object} agent - An item of the overview.
 * @returns {string}
 */
export function kindLabel(t, agent) {
  if (agent.kind !== 'shared') return t(`admin.agents.overview.kinds.${agent.kind}`);
  const { people, groups } = agent.sharedWith;
  const parts = [
    people > 0 && t('admin.agents.overview.people', { count: people }),
    groups > 0 && t('admin.agents.overview.groups', { count: groups })
  ].filter(Boolean);
  return t('admin.agents.overview.sharedWith', { who: parts.join(', ') });
}

/**
 * Who is responsible: the owner's user id (empty once the account is deleted), or the
 * administrators. An administrator sees the id and not the name.
 */
export function ownerLabel(t, agent) {
  return agent.owner ? agent.owner.id : t('admin.agents.overview.admins');
}

/** Whether nobody is there to look after the agent. */
export function isOwnerless(agent) {
  return ['gone', 'deactivated'].includes(agent.owner?.state);
}

/** Full days until a time, at least 0. */
export function daysUntil(time, now = Date.now()) {
  return Math.max(0, Math.ceil((Date.parse(time) - now) / (24 * 60 * 60 * 1000)));
}

/** What the agent can do, in one line: the strongest effect, and content from outside. */
export function reachSummary(t, agent) {
  const { reach } = agent;
  return [
    t(`admin.agents.overview.effects.${reach.effect}`),
    reach.outside && t('admin.agents.overview.outside')
  ]
    .filter(Boolean)
    .join(' · ');
}

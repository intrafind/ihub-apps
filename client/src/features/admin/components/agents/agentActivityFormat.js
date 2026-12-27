// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The words for the activity of agents, from the figures the server sends. */
import { changeOf, formatCompact, formatPercent } from '../usage/usageFormat';

/** Runs the agent reported done, or with nothing to do. */
export const reportedDone = ends => ends.done + ends.nothing;

/** Runs that say nothing about how well it works: stopped, or gone on in a new run. */
export const setAside = ends => ends.stopped + ends.continued;

/** "+12%" against the period before; null without one to compare with. */
export function changeText(t, current, previous, language) {
  if (!current && !previous) return null;
  const change = changeOf(current, previous);
  if (!change) return null;
  if (change.direction === 'flat') return t('admin.agents.activity.noChange');
  const sign = change.direction === 'up' ? '+' : '−';
  return `${sign}${formatPercent(Math.abs(change.ratio), language, 0)}`;
}

/** "42% of 2M a day": how much of the limit of an agent's own identity is used. */
export function limitText(t, limit, language) {
  if (!limit) return null;
  const text = t(`admin.agents.activity.limit.${limit.window}`, {
    percent: formatPercent(limit.percent / 100, language, 0),
    limit: formatCompact(limit.limit, language)
  });
  return limit.modelName ? `${text} (${limit.modelName})` : text;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from '../../../utils/localizeContent';
import { createRecentItemHelpers } from '../../../utils/recentItems.js';
import { startFieldsOf } from './workflowStart';

/** The favourite workflows of this browser (`useFavorites`). */
export const FAVORITE_WORKFLOWS_KEY = 'ihub_favorite_workflows';

const recent = createRecentItemHelpers({ prefix: 'ihub_recent_workflows_', max: 4 });

/** Notes that a workflow was started, for Recently used. */
export const recordWorkflowUsage = recent.recordUsage;
/** The ids of the recently started workflows, newest first. */
export const getRecentWorkflowIds = recent.getIds;
/** Calls the listener when Recently used changed (this tab or another). */
export const subscribeRecentWorkflows = recent.subscribe;

/** How many inputs the card names before it says "+N". */
const NEEDS_SHOWN = 3;

/**
 * What a workflow asks for when it starts: the labels of its start inputs, at
 * most three and then "+N".
 *
 * @param {Object} workflow
 * @param {string} language
 * @returns {{ shown: string[], more: number }}
 */
export function needsOf(workflow, language) {
  const labels = startFieldsOf(workflow)
    .map(field => getLocalizedContent(field.label, language) || field.name)
    .filter(Boolean);
  return { shown: labels.slice(0, NEEDS_SHOWN), more: Math.max(0, labels.length - NEEDS_SHOWN) };
}

/**
 * The workflows whose name or description holds every word of the query, in
 * any case.
 *
 * @param {Object[]} workflows
 * @param {string} query
 * @param {string} language
 * @returns {Object[]}
 */
export function filterWorkflows(workflows, query, language) {
  const words = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return workflows;
  return workflows.filter(workflow => {
    const text = [
      getLocalizedContent(workflow.name, language),
      getLocalizedContent(workflow.description, language),
      workflow.id
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return words.every(word => text.includes(word));
  });
}

/**
 * The groups of the list: favourites, then the recently used ones that are no
 * favourite, then all of them. A group with nothing in it is left out; while
 * searching there is one group of the matches.
 *
 * @param {Object[]} workflows - The workflows the user may start.
 * @param {Object} options
 * @param {string[]} options.favorites - Favourite ids.
 * @param {string[]} options.recentIds - Recently started ids, newest first.
 * @param {string} options.query
 * @param {string} options.language
 * @returns {Array<{ id: 'favorites'|'recent'|'all'|'matches', workflows: Object[] }>}
 */
export function workflowGroups(workflows, { favorites, recentIds, query, language }) {
  if (String(query || '').trim()) {
    return [{ id: 'matches', workflows: filterWorkflows(workflows, query, language) }];
  }
  const byId = new Map(workflows.map(workflow => [workflow.id, workflow]));
  const favoriteSet = new Set(favorites);
  const favoriteWorkflows = workflows.filter(workflow => favoriteSet.has(workflow.id));
  const recentWorkflows = recentIds
    .filter(id => !favoriteSet.has(id))
    .map(id => byId.get(id))
    .filter(Boolean);
  return [
    { id: 'favorites', workflows: favoriteWorkflows },
    { id: 'recent', workflows: recentWorkflows },
    { id: 'all', workflows }
  ].filter(group => group.workflows.length > 0);
}

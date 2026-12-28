// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from '../../../utils/localizeContent';
import { createRecentItemHelpers } from '../../../utils/recentItems.js';
import { startFieldsOf } from './workflowStart';

/** The favourite agents and workflows of this browser (`useFavorites`). */
export const FAVORITE_WORKFLOWS_KEY = 'ihub_favorite_workflows';

const recent = createRecentItemHelpers({ prefix: 'ihub_recent_workflows_', max: 4 });

/** Notes that a workflow was started or an agent opened, for Recently used. */
export const recordWorkflowUsage = recent.recordUsage;
/** The ids of the recently used agents and workflows, newest first. */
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

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a revision of a plan says in words a non-developer reads: which steps
 * it added, changed and took out, by their titles, and why. The server names
 * the steps in the reader's language (`GET /api/runs/{runId}/plan/revisions`,
 * `titles`) and keeps the agent's reason (`cause.reason`); this module only
 * puts them into sentences.
 *
 * @module features/chat/components/plan/planRevisionText
 */

/** The tool that takes one step out of a running plan. */
const CLOSE_STEP_TOOL = 'plan_close_step';

/**
 * The lines of one revision.
 *
 * @param {Function} t - The translation function.
 * @param {{revision: number, cause?: {toolId?: string, reason?: string}|null,
 *   titles?: {added?: string[], changed?: string[], removed?: string[]}|null,
 *   stepCount?: number}} item - One item of the revisions list.
 * @returns {{heading: string, changes: string[], why: string|null}}
 */
export function revisionText(t, item) {
  if (!item?.cause) {
    return {
      heading: t('plan.history.first', 'First plan'),
      changes: [],
      why: null
    };
  }
  const titles = item.titles || {};
  const list = names => names.join(', ');
  const changes = [
    titles.added?.length > 0 &&
      t('plan.history.added', 'Added: {{steps}}', { steps: list(titles.added) }),
    titles.changed?.length > 0 &&
      t('plan.history.changed', 'Changed: {{steps}}', { steps: list(titles.changed) }),
    titles.removed?.length > 0 &&
      t('plan.history.removed', 'Taken out: {{steps}}', { steps: list(titles.removed) })
  ].filter(Boolean);
  if (changes.length === 0) {
    changes.push(t('plan.history.noStepChanged', 'No step changed.'));
  }
  const reason = typeof item.cause.reason === 'string' ? item.cause.reason.trim() : '';
  const why =
    reason ||
    (item.cause.toolId === CLOSE_STEP_TOOL
      ? t('plan.history.closedStep', 'The agent took out a step it no longer needs.')
      : t('plan.history.revised', 'The agent changed the plan while it worked.'));
  return {
    heading: t('plan.history.revision', 'Change {{number}}', { number: item.revision - 1 }),
    changes,
    why
  };
}

/**
 * The steps a card lists: every step but the start, in the order of the plan,
 * with the number a person reads ("4." for a step, "4.1." for a step of a loop).
 *
 * @param {Array<{id: string, parent?: string|null, chatVisible?: boolean}>} steps
 * @returns {Array<{step: Object, number: string, depth: number}>}
 */
export function numberedSteps(steps) {
  const visible = (Array.isArray(steps) ? steps : []).filter(step => step.chatVisible !== false);
  const out = [];
  let top = 0;
  const childCount = new Map();
  const numberOf = new Map();
  for (const step of visible) {
    if (!step.parent || !numberOf.has(step.parent)) {
      top += 1;
      numberOf.set(step.id, String(top));
      out.push({ step, number: `${top}.`, depth: 0 });
      continue;
    }
    const n = (childCount.get(step.parent) || 0) + 1;
    childCount.set(step.parent, n);
    out.push({ step, number: `${numberOf.get(step.parent)}.${n}.`, depth: 1 });
  }
  return out;
}

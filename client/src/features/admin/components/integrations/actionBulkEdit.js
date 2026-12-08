// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The bulk edit of an installation's actions list: filter by what an action
 * does, select many, then set what they are and how they ask.
 *
 * Two drafts are edited, each saved by the page's save bar:
 *
 * - the **side effect draft** `{ [action]: 'read'|'write'|'destructive' }`: the
 *   admin's own value (`actions.overrides[action].sideEffect`). The approval
 *   gate trusts it, so a read set here runs without asking under "Don't ask
 *   for reads". A read an MCP server only claims for itself still asks.
 * - the **approval draft** (`installationApproval.js`): the mode per action.
 *   The strictest mode wins, so a mode on an action can only make it stricter
 *   than the integration's.
 *
 * Pure functions only; the page holds the state.
 *
 * @module features/admin/components/integrations/actionBulkEdit
 */
import { isApprovalMode } from '../../../../../../shared/toolApproval.js';
import { normalizeApproval, withActionMode } from './installationApproval.js';

/** Side effects an admin can set. */
export const ADMIN_SIDE_EFFECTS = Object.freeze(['read', 'write', 'destructive']);

/** The filters above the list: every action, or the ones whose effective side effect matches. */
export const ACTION_FILTERS = Object.freeze(['all', 'read', 'write', 'destructive', 'unknown']);

/**
 * The admin's side effects as stored, from the list the server sends.
 *
 * @param {Array<{name: string, sideEffectOverride?: string|null}>|null|undefined} actions
 * @returns {Object<string,string>}
 */
export function storedSideEffects(actions) {
  const out = {};
  for (const action of Array.isArray(actions) ? actions : []) {
    if (ADMIN_SIDE_EFFECTS.includes(action?.sideEffectOverride)) {
      out[action.name] = action.sideEffectOverride;
    }
  }
  return out;
}

/**
 * What an action does as the gate sees it: the admin's value, else what the
 * definition or the server says.
 *
 * @param {{name: string, sideEffect?: string}} action
 * @param {Object<string,string>} draft - the side effect draft
 * @returns {'read'|'write'|'destructive'|'unknown'}
 */
export function effectiveSideEffect(action, draft) {
  const own = draft?.[action?.name];
  if (ADMIN_SIDE_EFFECTS.includes(own)) return own;
  return ADMIN_SIDE_EFFECTS.includes(action?.sideEffect) ? action.sideEffect : 'unknown';
}

/**
 * The actions a filter shows.
 *
 * @param {Array<Object>} actions
 * @param {string} filter - one of {@link ACTION_FILTERS}
 * @param {Object<string,string>} draft - the side effect draft
 * @returns {Array<Object>}
 */
export function filterActions(actions, filter, draft) {
  const list = Array.isArray(actions) ? actions : [];
  if (!filter || filter === 'all') return list;
  return list.filter(action => effectiveSideEffect(action, draft) === filter);
}

/**
 * How many actions each filter shows.
 *
 * @param {Array<Object>} actions
 * @param {Object<string,string>} draft
 * @returns {Object<string,number>}
 */
export function filterCounts(actions, draft) {
  const counts = Object.fromEntries(ACTION_FILTERS.map(filter => [filter, 0]));
  for (const action of Array.isArray(actions) ? actions : []) {
    counts.all += 1;
    counts[effectiveSideEffect(action, draft)] += 1;
  }
  return counts;
}

/**
 * The side effect draft with these actions set to one value, or back to what
 * the server says (`null`).
 *
 * @param {Object<string,string>} draft
 * @param {string[]} names
 * @param {string|null} value
 * @returns {Object<string,string>}
 */
export function withSideEffects(draft, names, value) {
  const next = { ...(draft || {}) };
  for (const name of names) {
    if (ADMIN_SIDE_EFFECTS.includes(value)) next[name] = value;
    else delete next[name];
  }
  return next;
}

/**
 * The approval draft with these actions set to one mode, or back to the
 * integration's (`undefined`).
 *
 * @param {Object} approvalDraft
 * @param {string[]} names
 * @param {string|undefined} mode
 * @returns {Object}
 */
export function withActionModes(approvalDraft, names, mode) {
  let next = normalizeApproval(approvalDraft);
  for (const name of names) next = withActionMode(next, name, mode);
  return next;
}

/**
 * The recommended setup for these actions: reads run without asking, changes
 * ask (the user can allow them for the chat), deletes ask every time.
 *
 * - each action's side effect is confirmed as what the definition or the
 *   server says it is (an `unknown` one stays unconfirmed and keeps asking);
 * - a delete is set to `strict`; any other action goes back to the
 *   integration's mode;
 * - the integration's mode becomes `writes` ("Don't ask for reads").
 *
 * The admin sees the result in the list and saves it with the save bar.
 *
 * @param {Object} params
 * @param {Array<{name: string, sideEffect?: string}>} params.actions - the actions to set up
 * @param {Object<string,string>} params.sideEffects - the side effect draft
 * @param {Object} params.approval - the approval draft
 * @returns {{sideEffects: Object<string,string>, approval: Object}}
 */
export function applyRecommended({ actions, sideEffects, approval }) {
  let nextEffects = { ...(sideEffects || {}) };
  let nextApproval = normalizeApproval({ ...normalizeApproval(approval), default: 'writes' });
  for (const action of Array.isArray(actions) ? actions : []) {
    const claimed = ADMIN_SIDE_EFFECTS.includes(action?.sideEffect) ? action.sideEffect : null;
    if (claimed) nextEffects = withSideEffects(nextEffects, [action.name], claimed);
    nextApproval = withActionMode(
      nextApproval,
      action.name,
      claimed === 'destructive' ? 'strict' : undefined
    );
  }
  return { sideEffects: nextEffects, approval: nextApproval };
}

/**
 * The body for `POST …/actions/_set-side-effects`: what changed against the
 * stored values (null removes the admin's value), or null when nothing did.
 *
 * @param {Object<string,string>} stored
 * @param {Object<string,string>} draft
 * @returns {Object<string,string|null>|null}
 */
export function sideEffectsPayload(stored, draft) {
  const out = {};
  for (const name of new Set([...Object.keys(stored || {}), ...Object.keys(draft || {})])) {
    const before = stored?.[name] ?? null;
    const after = draft?.[name] ?? null;
    if (before !== after) out[name] = after;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Whether a mode can be set on a single action. `never` cannot: the strictest
 * mode wins, so it would never loosen the integration's.
 *
 * @param {string} mode
 * @returns {boolean}
 */
export function isActionMode(mode) {
  return isApprovalMode(mode) && mode !== 'never';
}

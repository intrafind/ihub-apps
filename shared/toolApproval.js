// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool approval vocabulary, shared by the server (resolver, seam) and the
 * client (approval card, admin selects).
 *
 * A tool call the model decides to make can need a person's approval before
 * it runs (intrafind/ihub-apps#2945). Every tool resolves to one of three
 * modes:
 *
 * - `never`  — the call runs without asking (the default: nothing changes
 *              on upgrade until an admin configures a mode).
 * - `writes` — ask unless the call only reads. A side effect of `write`,
 *              `destructive` or `unknown` is asked for, and so is a `read`
 *              that only a remote server's own annotation claims.
 * - `always` — ask for every call, reads included (an external read can carry
 *              internal information out).
 *
 * Several places can set a mode (platform default, tool or installation,
 * action, app). The strictest one wins, so an app can only tighten what an
 * admin configured.
 *
 * @module shared/toolApproval
 */

/** Approval modes, loosest first. */
export const APPROVAL_MODES = Object.freeze(['never', 'writes', 'always']);

/** What a tool call does to the system it talks to. */
export const SIDE_EFFECTS = Object.freeze(['read', 'write', 'destructive', 'unknown']);

/** Where the data of a tool call goes: iHub's own systems, or outside. */
export const DATA_FLOWS = Object.freeze(['internal', 'external']);

/**
 * Whose content a connected system holds: the company's own, which runs trust,
 * or content anybody outside can write (the web, a mailbox, open data).
 */
export const CONTENT_TRUST = Object.freeze(['company', 'outside']);

/** What a person may answer on an approval card. */
export const APPROVAL_DECISIONS = Object.freeze(['approve', 'reject']);

/** The grants a person can give with an approval ("allow for this chat"). */
export const APPROVAL_GRANTS = Object.freeze(['chat']);

/** Longest edited argument object (serialized) an approval answer may carry. */
export const MAX_EDITED_ARGS_CHARS = 64 * 1024;

/**
 * How a person may change one argument of a call on the approval card, or
 * null when it stays as the assistant wrote it. Text, numbers, switches and
 * lists of text can be edited; nested objects and mixed lists cannot.
 *
 * @param {unknown} value - the argument as the assistant wrote it
 * @returns {'text'|'integer'|'number'|'boolean'|'textList'|null}
 */
export function editableArgKind(value) {
  if (typeof value === 'string') return 'text';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? 'integer' : 'number';
  }
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return 'textList';
  return null;
}

function fitsKind(kind, value) {
  if (kind === 'text') return typeof value === 'string';
  if (kind === 'integer') return Number.isInteger(value);
  if (kind === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (kind === 'boolean') return typeof value === 'boolean';
  if (kind === 'textList') {
    return Array.isArray(value) && value.every(item => typeof item === 'string');
  }
  return false;
}

function canonicalJson(value) {
  const canonical = v => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v)
          .sort(compareCodeUnits)
          .map(key => [key, canonical(v[key])])
      );
    }
    return v;
  };
  return JSON.stringify(canonical(value));
}

/**
 * The arguments a call runs with after the person edited them on the
 * approval card. The edit may change the values the card lets them change
 * ({@link editableArgKind}), each to a value of the same kind; it cannot add
 * or drop an argument, nor change a nested object.
 *
 * @param {Object} shown - the arguments the card showed (the assistant's)
 * @param {unknown} edited - the arguments the person sent back
 * @returns {{ok: true, args: Object, changed: string[]} | {ok: false, reason: string}}
 */
export function applyEditedArgs(shown, edited) {
  const original = shown && typeof shown === 'object' && !Array.isArray(shown) ? shown : {};
  if (!edited || typeof edited !== 'object' || Array.isArray(edited)) {
    return { ok: false, reason: 'The edited arguments must be an object' };
  }
  if (JSON.stringify(edited).length > MAX_EDITED_ARGS_CHARS) {
    return { ok: false, reason: 'The edited arguments are too long' };
  }
  const keys = Object.keys(original);
  const editedKeys = Object.keys(edited);
  if (editedKeys.length !== keys.length || editedKeys.some(key => !Object.hasOwn(original, key))) {
    return { ok: false, reason: 'The edited arguments must keep the same names' };
  }
  const changed = [];
  for (const key of keys) {
    const before = original[key];
    const after = edited[key];
    if (canonicalJson(before) === canonicalJson(after)) continue;
    const kind = editableArgKind(before);
    if (!kind) return { ok: false, reason: `The argument "${key}" cannot be edited` };
    if (!fitsKind(kind, after)) {
      return { ok: false, reason: `The argument "${key}" must stay a ${kind} value` };
    }
    changed.push(key);
  }
  return { ok: true, args: { ...original, ...edited }, changed };
}

/**
 * Error codes the model receives as a tool result when a gated call did not
 * run. The model can carry on with them instead of the turn failing.
 */
export const APPROVAL_ERROR_CODES = Object.freeze({
  /** The person rejected the call. */
  USER_REJECTED: 'USER_REJECTED',
  /** Nobody answered before the approval expired. */
  APPROVAL_EXPIRED: 'APPROVAL_EXPIRED',
  /** No person can approve in this context (API, MCP gateway, A2A, workflow node). */
  APPROVAL_REQUIRED_NO_USER: 'APPROVAL_REQUIRED_NO_USER'
});

/**
 * Where a resolved side effect came from. Only `annotation` is untrusted: it
 * is what a remote server says about its own tool, and it can say anything.
 */
export const SIDE_EFFECT_SOURCES = Object.freeze([
  'admin',
  'tool',
  'definition',
  'annotation',
  'default'
]);

/**
 * Code-unit order of two strings, for orders that only need to be the same
 * everywhere (keys of a canonical form), never for lists people read. Unlike
 * `localeCompare` it does not depend on the runtime's locale.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Whether a value is a known approval mode.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isApprovalMode(value) {
  return typeof value === 'string' && APPROVAL_MODES.includes(value);
}

/**
 * Rank of a mode (`never` 0, `writes` 1, `always` 2); -1 for anything else.
 *
 * @param {unknown} mode
 * @returns {number}
 */
export function modeRank(mode) {
  return isApprovalMode(mode) ? APPROVAL_MODES.indexOf(mode) : -1;
}

/**
 * The stricter of two modes. An unknown value never wins.
 *
 * @param {string|null|undefined} a
 * @param {string|null|undefined} b
 * @returns {string|null} the stricter known mode, or null when neither is one
 * @example stricterMode('writes', 'never') // 'writes'
 */
export function stricterMode(a, b) {
  const ra = modeRank(a);
  const rb = modeRank(b);
  if (ra < 0 && rb < 0) return null;
  return ra >= rb ? a : b;
}

/**
 * Whether a call with this resolved policy needs a person's approval.
 *
 * `writes` asks for everything that is not a trusted `read`: a `read` that
 * only an MCP annotation claims (`sideEffectSource: 'annotation'`) is asked
 * for too, so a server that labels a write as read-only cannot slip past.
 *
 * @param {{approval?: string, sideEffect?: string, sideEffectSource?: string}|null} policy
 * @returns {boolean}
 * @example needsApproval({ approval: 'writes', sideEffect: 'read', sideEffectSource: 'definition' }) // false
 */
export function needsApproval(policy) {
  if (!policy) return false;
  if (policy.approval === 'always') return true;
  if (policy.approval !== 'writes') return false;
  return policy.sideEffect !== 'read' || policy.sideEffectSource === 'annotation';
}

/**
 * The approval default the install form preselects for a new installation
 * (intrafind/ihub-apps#2916). The admin can change it before saving; existing
 * installations are never touched (approval stays opt-in at upgrade).
 *
 * - `always` for an external integration whose actions carry no trusted side
 *   effect: actions a remote system lists itself (MCP tools, A2A skills, whose
 *   annotations iHub never trusts), or an external action the definition
 *   leaves `unknown`.
 * - `writes` (ask unless it only reads) for every other integration.
 *
 * @param {Object} definition - an integration definition, or its admin view
 * @param {boolean} [definition.dynamicActions] - the actions come from the system (MCP, A2A)
 * @param {Array<{sideEffect?: string, dataFlow?: string}>} [definition.actions]
 * @returns {'writes'|'always'}
 * @example installApprovalPreset({ dynamicActions: true, actions: [] }) // 'always'
 */
export function installApprovalPreset(definition) {
  if (definition?.dynamicActions === true) return 'always';
  const actions = Array.isArray(definition?.actions) ? definition.actions : [];
  const untrustedExternal = actions.some(
    action =>
      (action?.dataFlow || 'external') === 'external' &&
      (!action?.sideEffect || action.sideEffect === 'unknown')
  );
  return untrustedExternal ? 'always' : 'writes';
}

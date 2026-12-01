// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a run that ended as "needs attention" asks of its owner, as the server
 * words it (#3777, #3782). The client draws the card from these fields and
 * infers nothing from a tool id or a state name.
 *
 * Today one reason exists: a call that may have changed something was in
 * flight when the server stopped, and its outcome is unknown
 * (`services/run/jobs/resume.js`, `UNKNOWN_OUTCOME`). The system never repeats
 * such a call; its owner decides:
 *
 * - **Leave as is** (first, and where the focus starts): nothing is repeated.
 * - **Run again…**: a new run in the same chat continues the transcript with
 *   the call again, under a new call id, and the call passes the approval like
 *   any other call (`POST /api/runs/{runId}/_run-again`).
 *
 * What the run needs is stored as ids (the job record, the run's summary, the
 * stored answer); the card reads the rest from the run's journal: the action
 * the call ran, the system it ran against and when it started, and its
 * arguments. The arguments go to the run's owner as recorded and to anyone
 * else redacted (`redactArgsForViewer`: by key name, and every link without its query).
 *
 * Every card carries `labelKey`, `params` and `text` (the English fallback):
 * the client shows `t(labelKey, { ...params, defaultValue: text })`.
 *
 * @module services/run/needsAttention
 */
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { redactApprovalArgs } from '../../utils/toolApproval.js';
import { UNKNOWN_OUTCOME_NEED } from './jobs/resume.js';

/** The reason codes a card can carry; each has its text in en and de (`needsAttention.reasons`). */
export const NEEDS_ATTENTION_CODES = Object.freeze(['UNKNOWN_OUTCOME']);

/** The actions a card can offer, in the order they are shown. */
export const NEEDS_ATTENTION_ACTIONS = Object.freeze(['leaveAsIs', 'runAgain']);

/** How a person can resolve what a run needs. */
export const ATTENTION_RESOLUTIONS = Object.freeze({ LEFT: 'left', RERUN: 'rerun' });

const MAX_TEXT = 200;
const REDACTED = '***REDACTED***';
const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
const BEARER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * A URL in a text without what can carry a secret: credentials, query and
 * fragment are replaced. Redaction by key name (`redactApprovalArgs`) cannot
 * see a token in a link (`?access_token=…`), so a viewer who is not the owner
 * gets every URL in this form.
 */
function withoutUrlSecrets(text) {
  return text
    .replace(URL_IN_TEXT, match => {
      try {
        const url = new URL(match);
        const hidden = url.username || url.password || url.search || url.hash;
        if (!hidden) return match;
        return `${url.protocol}//${url.host}${url.pathname}?${REDACTED}`;
      } catch {
        return REDACTED;
      }
    })
    .replace(BEARER, (_match, scheme) => `${scheme} ${REDACTED}`);
}

/** The arguments of a call as a viewer who is not the run's owner sees them. */
export function redactArgsForViewer(args) {
  const visit = value => {
    if (typeof value === 'string') return withoutUrlSecrets(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
    }
    return value;
  };
  return visit(redactApprovalArgs(args));
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_TEXT) : null;
}

/** The `tool/call` the journal recorded for a call id (its first record), or null. */
function recordedCall(events, callId) {
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === RUN_LOG_EVENTS.TOOL_CALL && String(event.data?.callId) === callId) {
      return event;
    }
  }
  return null;
}

/** The two actions of an unknown outcome, for a viewer who may choose. */
function unknownOutcomeActions() {
  return [
    {
      id: 'leaveAsIs',
      labelKey: 'needsAttention.actions.leaveAsIs',
      text: 'Leave as is',
      style: 'secondary'
    },
    {
      id: 'runAgain',
      labelKey: 'needsAttention.actions.runAgain',
      text: 'Run again…',
      style: 'primary',
      confirm: true
    }
  ];
}

/** What the person chose, as the card shows it; null while nobody chose. */
function resolutionOf(attention) {
  if (!attention?.resolution) return null;
  return {
    kind: attention.resolution,
    at: attention.resolvedAt || null,
    ...(attention.rerunRunId ? { runId: attention.rerunRunId } : {})
  };
}

/**
 * The card of a call whose outcome is unknown.
 *
 * @param {Object} need - `{ kind, callId, toolId, action }`
 * @param {Object[]} events - The run's journal (may be empty: it was deleted)
 * @param {Object} options
 * @param {boolean} options.owner - The viewer is the run's owner
 * @param {Object|null} options.resolution
 * @returns {Object}
 */
function unknownOutcomeCard(need, events, { owner, resolution }) {
  const callId = String(need.callId || need.id || '');
  const call = recordedCall(events, callId);
  const data = call?.data || {};
  const toolTitle = text(data.title) || text(data.name) || text(need.toolId) || 'an action';
  const target = text(data.integration);
  const at = typeof call?.ts === 'string' ? call.ts : null;
  const args = data.args && typeof data.args === 'object' ? data.args : null;
  const reasonText = `The server stopped while "${toolTitle}" was in progress. Whether it took effect is not known, so it was not repeated.`;
  const expected = target
    ? {
        labelKey: 'needsAttention.unknownOutcome.expected',
        params: { target },
        text: `Check in ${target} whether it took effect. Run it again only if it did not.`
      }
    : {
        labelKey: 'needsAttention.unknownOutcome.expectedNoTarget',
        params: {},
        text: 'Check whether it took effect. Run it again only if it did not.'
      };
  return {
    kind: UNKNOWN_OUTCOME_NEED,
    code: 'UNKNOWN_OUTCOME',
    callId,
    toolId: need.toolId || null,
    labelKey: 'needsAttention.reasons.UNKNOWN_OUTCOME',
    params: { action: toolTitle },
    text: reasonText,
    inFlight: {
      toolTitle,
      target,
      at,
      // As recorded for the owner; redacted for anybody else.
      ...(args ? { args: owner ? args : redactArgsForViewer(args) } : {})
    },
    expectedAction: expected,
    // Only the owner chooses, and only once.
    actions: owner && !resolution ? unknownOutcomeActions() : [],
    resolution
  };
}

/**
 * The cards of what a run needs from its owner.
 *
 * @param {Object} params
 * @param {Object|null} params.attention - The run summary's `attention`
 * @param {Object[]} [params.events] - The run's journal
 * @param {boolean} params.owner - The viewer is the owner (the run access intent `rerun`)
 * @returns {Object[]} One card per need; none for a run that needs nothing
 */
export function attentionCardsOf({ attention, events = [], owner }) {
  if (!attention || !Array.isArray(attention.needs)) return [];
  const resolution = resolutionOf(attention);
  return attention.needs
    .filter(need => need?.kind === UNKNOWN_OUTCOME_NEED)
    .map(need => unknownOutcomeCard(need, events, { owner: owner === true, resolution }));
}

/**
 * The need of a run's attention that names `callId`, or null.
 *
 * @param {Object|null} attention
 * @param {string} callId
 * @returns {Object|null}
 */
export function unknownOutcomeNeedOf(attention, callId) {
  if (!attention || !Array.isArray(attention.needs)) return null;
  return (
    attention.needs.find(
      need => need?.kind === UNKNOWN_OUTCOME_NEED && String(need.callId) === String(callId)
    ) || null
  );
}

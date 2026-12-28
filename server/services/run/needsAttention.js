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
 * - A message written instead: the model reads the call with a tool result
 *   that says its outcome is unknown ({@link unknownOutcomeMessages}), and the
 *   choice is resolved as `continued`.
 *
 * Only the owner is offered the actions; anyone else is told that only the
 * owner can choose (`needsAttention.notOwner`) instead of what to do.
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

/**
 * How what a run needs was resolved: the owner left it as it is, or ran the
 * call again (a new run started with it), or wrote a message in the chat
 * instead, and the model was told that the outcome is unknown.
 */
export const ATTENTION_RESOLUTIONS = Object.freeze({
  LEFT: 'left',
  RERUN: 'rerun',
  CONTINUED: 'continued'
});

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
function unknownOutcomeActions(continuesRun) {
  return [
    {
      id: 'leaveAsIs',
      labelKey: 'needsAttention.actions.leaveAsIs',
      text: 'Leave as is',
      style: 'secondary'
    },
    {
      id: 'runAgain',
      // A workflow run goes on from the step: the steps before it stay done.
      ...(continuesRun
        ? { labelKey: 'needsAttention.actions.continueRun', text: 'Continue the run…' }
        : { labelKey: 'needsAttention.actions.runAgain', text: 'Run again…' }),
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
 * @param {boolean} options.continuesRun - Running it again continues the run (a workflow)
 * @returns {Object}
 */
function unknownOutcomeCard(need, events, { owner, resolution, continuesRun }) {
  const callId = String(need.callId || need.id || '');
  const call = recordedCall(events, callId);
  const data = call?.data || {};
  const toolTitle = text(data.title) || text(data.name) || text(need.toolId) || 'an action';
  const target = text(data.integration);
  const at = typeof call?.ts === 'string' ? call.ts : null;
  const args = data.args && typeof data.args === 'object' ? data.args : null;
  const reasonText = `The server stopped while "${toolTitle}" was in progress. Whether it took effect is not known, so it was not repeated.`;
  // Somebody who is not the owner (an administrator) sees what happened, but
  // may not choose: the card says so instead of telling them what to do.
  const expected = !owner
    ? {
        labelKey: 'needsAttention.notOwner',
        params: {},
        text: 'Only the person this run belongs to can choose what happens next.'
      }
    : continuesRun
      ? target
        ? {
            labelKey: 'needsAttention.unknownOutcome.expectedContinue',
            params: { target },
            text: `Check in ${target} whether it took effect. Continue the run only if it did not.`
          }
        : {
            labelKey: 'needsAttention.unknownOutcome.expectedContinueNoTarget',
            params: {},
            text: 'Check whether it took effect. Continue the run only if it did not.'
          }
      : target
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
    // The client words the confirmation and the outcome by it.
    continuesRun,
    // Only the owner chooses, and only once.
    actions: owner && !resolution ? unknownOutcomeActions(continuesRun) : [],
    resolution
  };
}

/**
 * Whether "Run again" continues the run where it stopped: a run of the
 * version 2 workflow engine runs the step once more and goes on.
 *
 * @param {Object|null} summary - The run summary
 * @returns {boolean}
 */
export function continuesRunOf(summary) {
  return summary?.kind === 'workflow' && summary?.refs?.engine === 'v2';
}

/**
 * The cards of what a run needs from its owner.
 *
 * @param {Object} params
 * @param {Object|null} params.attention - The run summary's `attention`
 * @param {Object[]} [params.events] - The run's journal
 * @param {boolean} params.owner - The viewer is the owner (the run access intent `rerun`)
 * @param {boolean} [params.continuesRun=false] - Running it again continues the run where it
 *   stopped, the steps before it staying done (a run of the version 2 workflow engine)
 * @returns {Object[]} One card per need; none for a run that needs nothing
 */
export function attentionCardsOf({ attention, events = [], owner, continuesRun = false }) {
  if (!attention || !Array.isArray(attention.needs)) return [];
  const resolution = resolutionOf(attention);
  return attention.needs
    .filter(need => need?.kind === UNKNOWN_OUTCOME_NEED)
    .map(need =>
      unknownOutcomeCard(need, events, {
        owner: owner === true,
        resolution,
        continuesRun: continuesRun === true
      })
    );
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

/** The result the model reads for a call whose outcome is unknown. */
export const UNKNOWN_OUTCOME_RESULT = Object.freeze({
  status: 'unknown_outcome',
  code: 'UNKNOWN_OUTCOME',
  message:
    'The server stopped while this call was in progress. Whether it took effect is not known, and it was not repeated. ' +
    'Do not run it again unless the user has checked that it did not take effect and asks for it.'
});

/**
 * The run of a chat's previous answer when that answer stopped at a call
 * whose outcome is unknown: what a turn that sends a normal message instead
 * of choosing has to tell the model (#3777). Read from the stored history
 * (the answer keeps its run id and `error.needs`, ids only).
 *
 * @param {Object[]|null|undefined} history - The stored messages before the new one
 * @returns {{runId: string, needs: Object[]}|null}
 */
export function afterAttentionOf(history) {
  const last = Array.isArray(history)
    ? history.findLast(entry => entry?.role === 'assistant')
    : null;
  if (!last || typeof last.runId !== 'string' || !last.runId) return null;
  const needs = (Array.isArray(last.error?.needs) ? last.error.needs : []).filter(
    need => need?.kind === UNKNOWN_OUTCOME_NEED && typeof need.callId === 'string' && need.callId
  );
  if (needs.length === 0) return null;
  return {
    runId: last.runId,
    needs: needs.map(need => ({
      kind: need.kind,
      callId: need.callId,
      ...(typeof need.toolId === 'string' ? { toolId: need.toolId } : {})
    }))
  };
}

/**
 * What the model is told about the calls of a stopped run whose outcome is
 * unknown, when the person writes a message instead of choosing: the model's
 * call as the run recorded it (its name and arguments, from the journal) and
 * a tool result that says the outcome is unknown ({@link UNKNOWN_OUTCOME_RESULT}).
 *
 * A call pair needs the tool in the request (several providers refuse a tool
 * call for a tool they were not given): when the turn does not offer every
 * call's tool, or the journal no longer names a call, the model gets one
 * assistant note that says the same in words.
 *
 * @param {Object} params
 * @param {Object[]} [params.events] - The journal of the run that stopped (may be empty)
 * @param {Object[]|null} [params.needs] - `{ callId, toolId? }` of {@link afterAttentionOf}
 * @param {(name: string) => Object|null} [params.toolOf] - The tool the turn offers under a name
 * @returns {Object[]} Messages to put before the person's new message; none for no needs
 */
export function unknownOutcomeMessages({ events, needs, toolOf }) {
  const list = Array.isArray(needs) ? needs : [];
  if (list.length === 0) return [];
  const offered = typeof toolOf === 'function' ? toolOf : () => null;
  const calls = list.map(need => {
    const recorded = recordedCall(events, String(need.callId));
    const name = text(recorded?.data?.name) || text(need.toolId) || 'an action';
    const args =
      recorded?.data?.args && typeof recorded.data.args === 'object' ? recorded.data.args : {};
    return { id: String(need.callId), name, args, recorded: Boolean(recorded) };
  });
  if (calls.every(call => call.recorded && offered(call.name))) {
    return [
      {
        role: 'assistant',
        content: null,
        tool_calls: calls.map(call => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) }
        }))
      },
      ...calls.map(call => ({
        role: 'tool',
        tool_call_id: call.id,
        name: call.name,
        content: JSON.stringify(UNKNOWN_OUTCOME_RESULT)
      }))
    ];
  }
  const names = calls.map(call => `"${call.name}"`).join(', ');
  return [
    {
      role: 'assistant',
      content: `[I called ${names}. ${UNKNOWN_OUTCOME_RESULT.message}]`
    }
  ];
}

/**
 * Put `extra` right before the last user message of `messages` (the person's
 * new message), in place.
 *
 * @param {Object[]|null|undefined} messages
 * @param {Object[]|null|undefined} extra
 * @returns {Object[]|null|undefined} `messages`
 */
export function insertBeforeQuestion(messages, extra) {
  if (!Array.isArray(messages) || !Array.isArray(extra) || extra.length === 0) return messages;
  const at = messages.findLastIndex(message => message?.role === 'user');
  if (at < 0) return messages;
  messages.splice(at, 0, ...extra);
  return messages;
}

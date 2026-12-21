// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The to-do list of an agent run (slice G "G1b"): the agent's own notebook
 * for the steps of a task of many turns.
 *
 * - `todo_write` replaces the whole list (`agentTools.js`); the list lives in
 *   the run's transcript as the call's arguments, so the goal check and a
 *   later step read it like any other part of the conversation. It changes
 *   nothing outside the run and needs no approval.
 * - {@link todoSeam} sends the list the server checked as a `todo/updated`
 *   frame for the call that set it; the chat shows it as a checklist under
 *   that call and stores it with the answer's activity.
 * - The same seam reminds the agent of its list when items are open and
 *   {@link STALE_TODO_STEPS} model steps went by without an update; never on
 *   a step where the loop forces the final answer.
 *
 * In planned mode (G4) the approved plan takes the list's place.
 *
 * @module services/agents/todoList
 */
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { nudgeMessage } from '../loop/nudges.js';
import { TODO_WRITE_TOOL_ID } from './agentToolIds.js';

/** Items of a list at most. */
export const MAX_TODO_ITEMS = 30;

/** Characters of one item at most. */
export const MAX_TODO_TEXT = 200;

/** What an item can be. */
export const TODO_STATUSES = Object.freeze(['pending', 'in_progress', 'done']);

/** Model steps without an update, with items open, after which the agent is reminded. */
export const STALE_TODO_STEPS = 8;

/** The reminder of a list that was not kept up to date. */
export const STALE_TODO_NUDGE =
  '[system] Your to-do list has open items and you have not updated it for a while. ' +
  'Call todo_write with the whole list: mark what is finished as done and set the item you ' +
  'work on now to in_progress. Then go on.';

/** Plain text without control characters, at most `max` characters. */
function plain(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Check the list a call of `todo_write` sends.
 *
 * @param {unknown} items
 * @returns {{ok: true, items: Array<{text: string, status: string}>}|{ok: false, message: string}}
 */
export function normalizeTodos(items) {
  if (!Array.isArray(items)) return { ok: false, message: 'items must be a list.' };
  if (items.length > MAX_TODO_ITEMS) {
    return { ok: false, message: `A list has at most ${MAX_TODO_ITEMS} items.` };
  }
  const out = [];
  for (const item of items) {
    const text = plain(item?.text, MAX_TODO_TEXT);
    if (!text) return { ok: false, message: 'Every item needs a text.' };
    if (!TODO_STATUSES.includes(item?.status)) {
      return { ok: false, message: 'status must be pending, in_progress or done.' };
    }
    out.push({ text, status: item.status });
  }
  return { ok: true, items: out };
}

/** How many items of a list are not done. */
export function openCount(items) {
  return (Array.isArray(items) ? items : []).filter(item => item.status !== 'done').length;
}

/** The arguments of a call, parsed when they came as text. */
function argsOf(info) {
  const args = info?.args;
  if (args && typeof args === 'object') return args;
  if (typeof args === 'string') {
    try {
      return JSON.parse(args);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The last list a `todo_write` call in the transcript set: a run continued
 * after an approval or a restart starts from its transcript, and keeps
 * reminding the agent of the list it had.
 *
 * @param {Array<Object>} messages
 * @returns {Array<{text: string, status: string}>|null}
 */
export function lastTodosIn(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const calls = messages[i]?.role === 'assistant' ? messages[i].tool_calls : null;
    if (!Array.isArray(calls)) continue;
    for (let j = calls.length - 1; j >= 0; j -= 1) {
      if (calls[j]?.function?.name !== TODO_WRITE_TOOL_ID) continue;
      const checked = normalizeTodos(argsOf({ args: calls[j].function.arguments })?.items);
      if (checked.ok) return checked.items;
    }
  }
  return null;
}

/**
 * The seam of an agent run's to-do list.
 *
 * @param {Object} [options]
 * @param {number} [options.staleSteps] - steps without an update before the reminder
 * @returns {Object} The seam, plus `state()` (tests).
 */
export function todoSeam({ staleSteps = STALE_TODO_STEPS } = {}) {
  let items = null;
  let stepsSinceUpdate = 0;
  let seeded = false;

  return {
    name: 'todo',
    preStep(ctx) {
      // A continued run: the list it had is in the transcript it starts from.
      if (!seeded) {
        seeded = true;
        if (!items) items = lastTodosIn(ctx?.messages);
      }
      // The loop forces the final answer, or tells the model to wrap up
      // because the context is nearly full: no instruction to go on.
      if (ctx?.forceFinish === true || ctx?.compaction?.wrapUp === true) return;
      if (!items || openCount(items) === 0 || stepsSinceUpdate < staleSteps) return;
      stepsSinceUpdate = 0;
      ctx.messages.push(nudgeMessage(STALE_TODO_NUDGE));
    },
    stepEnd() {
      if (items) stepsSinceUpdate += 1;
    },
    postTool(ctx, info, outcome) {
      if (info?.toolId !== TODO_WRITE_TOOL_ID) return;
      if (outcome?.error || outcome?.rawResult?.error) return;
      const checked = normalizeTodos(argsOf(info)?.items);
      if (!checked.ok) return;
      items = checked.items;
      stepsSinceUpdate = 0;
      // The id the tool row has (`AgentLoop`): the provider's, or the call's
      // index when the provider gave none.
      if (!info.call) return;
      const callId = String(info.call.id || `${info.call.index}`);
      const data = {
        callId,
        step: Number.isInteger(info.iteration) ? info.iteration : 0,
        items
      };
      // Into the run's ledger too, so a reload, a re-attach or a restart shows
      // the list (`projectLedgerEvent`).
      if (ctx?.ledgerId && typeof ctx.runLog?.append === 'function') {
        try {
          ctx.runLog.append(ctx.ledgerId, RUN_LOG_EVENTS.TODO_LIST, data);
        } catch {
          // The live frame still goes out; the ledger is best effort here.
        }
      }
      ctx?.meta?.stream?.emit?.(SSE_V2_EVENTS.TODO_UPDATED, data);
    },
    state: () => ({ items, stepsSinceUpdate })
  };
}

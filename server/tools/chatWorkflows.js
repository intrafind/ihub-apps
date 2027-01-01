// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `chat_workflows_list` and `chat_workflows_read`: the workflow runs behind
 * earlier answers of the chat, so that a person can ask about them: what was
 * searched, what a step decided and why. See
 * `services/chat/chatContextTools.js`.
 *
 * The runs are the ones the stored answers name (`workflowRunIdOf`), never an
 * id the model makes up. What a run read and returned is its owner's alone
 * (`services/workflow/runExplanation.js`): in a chat that is read by somebody
 * else, the runs are named and nothing more.
 *
 * @module tools/chatWorkflows
 */
import {
  NO_STORED_CHAT,
  chatContextError,
  readableChat,
  turnsOf,
  workflowRunIdOf
} from '../services/chat/chatContextTools.js';
import {
  OVERVIEW_BYTES,
  bytesOf,
  explainRun,
  explainStep
} from '../services/workflow/runExplanation.js';
import { getLocalizedString } from '../utils/localize.js';

/** The runs a list tells in full; the older ones are only named. */
const MAX_LISTED_RUNS = 3;

/** A run is told only while this much of the size is left for it, else it is named. */
const MIN_RUN_BYTES = 8_000;

/** Bytes of a whole list: the runs told in full and the ones only named. */
const LIST_BYTES = 56_000;

const UNAVAILABLE = Object.freeze({
  FORBIDDEN: 'Only the person who started this run can see its details.',
  GONE: 'The details of this run are no longer kept.'
});

/** The workflow runs of the chat, newest first, with their turn. */
async function runsOfChat(params) {
  const readable = await readableChat({ chatId: params.chatId, user: params.user });
  if (!readable) return null;
  const { messages } = await readable.repository.getMessages(params.chatId);
  const turns = turnsOf(messages);
  const runs = [];
  (messages || []).forEach((message, index) => {
    const runId = workflowRunIdOf(message);
    if (runId) runs.push({ runId, turn: turns[index], result: message.activity.workflowResult });
  });
  return runs.reverse();
}

const unavailable = code => ({ unavailable: UNAVAILABLE[code] || UNAVAILABLE.GONE });

/**
 * The runs of a list, newest first, within the size of one answer. The newest
 * runs are told in full as long as there is room, the newest one first; the
 * others are named, and what does not even fit as a name is counted.
 *
 * @param {Array<{runId: string, turn: number, result?: Object}>} runs
 * @param {string} language
 * @param {(runId: string, maxBytes: number) => Promise<Object>} tell - {@link explainRun}
 * @returns {Promise<Object>} `{ runs, note?, moreRuns? }`
 */
export async function listedRuns(runs, language, tell) {
  const listed = [];
  let used = 0;
  let onlyNamed = false;
  for (const [index, { runId, turn, result }] of runs.entries()) {
    const named = {
      run: runId,
      turn,
      workflow: getLocalizedString(result?.workflowName, language)?.slice(0, 200) || undefined,
      status: result?.status
    };
    const left = OVERVIEW_BYTES - used;
    let entry = null;
    if (index < MAX_LISTED_RUNS && left >= MIN_RUN_BYTES) {
      const told = await tell(runId, left);
      entry = told.error ? { ...named, ...unavailable(told.error) } : { run: runId, turn, ...told };
      // The steps of a large run can take more than what is left.
      if (index > 0 && bytesOf(entry) > left) entry = null;
    }
    if (!entry) {
      onlyNamed = true;
      entry = named;
      if (used + bytesOf(entry) > LIST_BYTES) break;
    }
    listed.push(entry);
    used += bytesOf(entry);
  }
  return {
    runs: listed,
    ...(listed.length < runs.length ? { moreRuns: runs.length - listed.length } : {}),
    ...(onlyNamed
      ? { note: 'Older runs are only named: ask for one by its turn to see its steps.' }
      : {})
  };
}

/**
 * `chat_workflows_list`
 *
 * @param {{turn?: number, user: Object, chatId: string, language?: string}} params
 */
export async function list(params) {
  try {
    const runs = await runsOfChat(params);
    if (!runs) return NO_STORED_CHAT;
    const wanted = Number.isInteger(params.turn)
      ? runs.filter(run => run.turn === params.turn)
      : runs;
    const language = params.language || 'en';
    return {
      ...(await listedRuns(wanted, language, (runId, maxBytes) =>
        explainRun({ runId, user: params.user, language, maxBytes })
      )),
      ...(wanted.length === 0 ? { note: 'No workflow ran in this turn.' } : {})
    };
  } catch (error) {
    return chatContextError(error.message || 'The runs could not be listed.', 'LIST_FAILED');
  }
}

/**
 * `chat_workflows_read`
 *
 * @param {{step: string, run?: string, item?: number, user: Object, chatId: string,
 *   language?: string}} params
 */
export async function read(params) {
  try {
    const step = typeof params.step === 'string' ? params.step.trim() : '';
    if (!step) return chatContextError('step is required', 'INVALID_REF');
    const runs = await runsOfChat(params);
    if (!runs) return NO_STORED_CHAT;
    const wanted = typeof params.run === 'string' && params.run.trim() ? params.run.trim() : null;
    const run = wanted ? runs.find(candidate => candidate.runId === wanted) : runs[0];
    if (!run) {
      return chatContextError(
        'No workflow run of this chat has this id. List them with chat_workflows_list.',
        'RUN_NOT_FOUND'
      );
    }
    const told = await explainStep({
      runId: run.runId,
      user: params.user,
      step,
      item: Number.isInteger(params.item) && params.item > 0 ? params.item : null,
      language: params.language || 'en'
    });
    if (told.error === 'NO_STEP') {
      return {
        ...chatContextError(`The run has no step "${step}".`, 'STEP_NOT_FOUND'),
        steps: told.steps
      };
    }
    // What made the step itself fail is `stepError`.
    if (told.error) {
      return chatContextError(UNAVAILABLE[told.error] || UNAVAILABLE.GONE, 'RUN_UNAVAILABLE');
    }
    return { run: run.runId, turn: run.turn, ...told };
  } catch (error) {
    return chatContextError(error.message || 'The step could not be read.', 'READ_FAILED');
  }
}

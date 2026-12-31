// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The built-in actions of the workflow `parliamentary-answers`
 * (`docs/parliamentary-answers.md`). They split an inquiry, read the earlier
 * answers the search found, check a draft against them and write the report.
 * They only read, and no model works in them.
 *
 * @module services/parliamentaryAnswers/parliamentActions
 */
import { answerOfDocument } from './answerDocument.js';
import { materialOf } from './draftText.js';
import { actionError } from './parliamentTasks.js';
import { runInThread } from './parliamentThread.js';
import { reportOf } from './report.js';

export const PARLIAMENT_ACTIONS = Object.freeze([
  'parliament.split-inquiry',
  'parliament.read-answers',
  'parliament.check-draft',
  'parliament.report'
]);

/** The earlier answers one draft reads. */
const MAX_SOURCES = 5;

function stopWhenAsked(signal) {
  if (signal?.aborted) throw actionError('STEP_CANCELLED', 'The run was stopped');
}

/** The documents a model named by their ids, in its order; tolerant of any form around them. */
export function chosenDocuments(answer, documents) {
  const text = String(answer ?? '');
  const named = /"best"\s*:\s*\[([^\]]*)\]/.exec(text)?.[1] ?? text;
  return documents
    .map(document => ({ document, at: named.indexOf(JSON.stringify(document.id)) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ document }) => document);
}

async function readAnswers({ documents, chosen, question, inquiry, profile }, context) {
  const found = Array.isArray(documents) ? documents : [];
  const first = chosenDocuments(chosen, found);
  const order = [...first, ...found.filter(document => !first.includes(document))];
  const sources = [];
  let unreadable = 0;
  let failure = null;
  for (const document of order) {
    if (sources.length === MAX_SOURCES) break;
    // A source that cannot be read is passed over, but not a whole list of them.
    if (unreadable === MAX_SOURCES) break;
    stopWhenAsked(context.signal);
    let answer = null;
    try {
      const read = await context.loadText(
        { ...document, load: { source: 'ifinder', profile: profile || null } },
        context
      );
      answer = answerOfDocument(read);
    } catch (error) {
      stopWhenAsked(context.signal);
      failure = error;
    }
    if (answer) sources.push({ id: `S${sources.length + 1}`, ...answer });
    else unreadable += 1;
  }
  // Nothing could be loaded: that is a failure, not a question without an earlier answer.
  if (sources.length === 0 && failure) throw failure;
  return {
    question,
    sources,
    unreadable,
    material: materialOf({ question, inquiry, sources })
  };
}

/**
 * @param {string} action - One of {@link PARLIAMENT_ACTIONS}.
 * @param {Object} args
 * @param {{loadText: Function, user: Object, executionId: string, signal?: AbortSignal}} context
 * @returns {Promise<{result: Object, text: string}>}
 */
export async function runParliamentAction(action, args, context) {
  stopWhenAsked(context.signal);
  switch (action) {
    case 'parliament.split-inquiry':
      return { result: await runInThread('split', args, context), text: '' };
    case 'parliament.read-answers': {
      const result = await readAnswers(args, context);
      return { result, text: result.material };
    }
    case 'parliament.check-draft':
      return { result: await runInThread('check', args, context), text: '' };
    case 'parliament.report': {
      const answers = (args.answers ?? []).map(entry => entry?.result ?? entry).filter(Boolean);
      const text = reportOf({ inquiry: args.inquiry, answers });
      return { result: { questions: args.inquiry.questions.length, drafts: answers.length }, text };
    }
    default:
      throw actionError('ACTION_NOT_AVAILABLE', `The action ${action} does not exist`);
  }
}

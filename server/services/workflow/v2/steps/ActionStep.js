// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Action step (#3774): calls one action of an installed integration with
 * the arguments the workflow writes (`with`), without a model. The action
 * runs on the run service (`RunService.runAction`) as the person the run acts
 * for: their grant of the installation applies, and stored credentials sign
 * the call.
 *
 * When the action's approval policy asks for a person, the step asks the
 * person the run belongs to first ("Run this action?") and waits; a yes runs
 * the step again with the approval, a no fails it (or, with
 * `onError: 'empty'`, goes on without a result).
 *
 * In a test run (`test`) the step asks before every action that is not a
 * trusted read, whatever its policy says: a person who tries out a workflow
 * sees the exact arguments before anything is changed in another system.
 *
 * The built-in actions need no integration and only read:
 * `memory.read-section` reads one section of the notes of the person's memory
 * scope and is empty text when there are none; the `parliament.*` actions
 * belong to the workflow `parliamentary-answers`
 * (`parliamentaryAnswers/parliamentActions.js`).
 *
 * Output: `{ result, text }`; `text` is the result when that is text, else
 * its JSON. With `onError: 'empty'` a failed call gives `{ result: null,
 * text: '', error }` instead of failing the run.
 *
 * @module services/workflow/v2/steps/ActionStep
 */
import { valuesOf } from './AgentStep.js';
import { loadDocumentText } from './FindDocumentsStep.js';
import { stepError, stepPrincipal } from './modelStep.js';
import {
  PARLIAMENT_ACTIONS,
  runParliamentAction
} from '../../../parliamentaryAnswers/parliamentActions.js';
import { isIntegrationAuthRequired } from '../../../integrations/auth/integrationAuthRequired.js';

/** The built-in actions, which no integration provides. */
export const BUILT_IN_ACTIONS = Object.freeze(['memory.read-section', ...PARLIAMENT_ACTIONS]);

/** The longest text of a result a later step reads. */
export const MAX_ACTION_TEXT_CHARS = 200_000;

/** The result as text a later step reads. */
export function textOfResult(result) {
  if (result === undefined || result === null) return '';
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  return text.length > MAX_ACTION_TEXT_CHARS
    ? `${text.slice(0, MAX_ACTION_TEXT_CHARS)}\n[cut]`
    : text;
}

/**
 * One section of a markdown text: the lines under the heading named `section`
 * (any level, case ignored) up to the next heading of the same or a higher
 * level. Without a section, the whole text.
 *
 * @param {string} body
 * @param {string} [section]
 * @returns {string}
 */
export function sectionOf(body, section) {
  const text = String(body || '');
  const wanted = String(section ?? '')
    .trim()
    .toLowerCase();
  if (!wanted) return text.trim();
  const lines = text.split('\n');
  let level = 0;
  const out = [];
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (level > 0) {
      if (heading && heading[1].length <= level) break;
      out.push(line);
    } else if (heading && heading[2].trim().toLowerCase() === wanted) {
      level = heading[1].length;
    }
  }
  return out.join('\n').trim();
}

/** Longer inputs come after the short ones on the card. The longest mail address has 254 characters. */
const SHORT_INPUT_CHARS = 400;

/** The most characters of the inputs a card shows. */
const SHOWN_INPUT_CHARS = 4000;

/**
 * The inputs as the card shows them. A long text is cut, so the short ones
 * (a mailbox, a recipient) come first and are never cut away with it.
 */
function shownInputs(args) {
  const entries = Object.entries(args || {});
  if (entries.length === 0) return '';
  const isLong = ([, value]) => (JSON.stringify(value) ?? '').length > SHORT_INPUT_CHARS;
  const ordered = [...entries.filter(entry => !isLong(entry)), ...entries.filter(isLong)];
  const text = JSON.stringify(Object.fromEntries(ordered), null, 2);
  // What the card leaves out is named: the person approves all of it.
  const more = text.length - SHOWN_INPUT_CHARS;
  return `\n\n${text.slice(0, SHOWN_INPUT_CHARS)}${more > 0 ? `\n… (+${more})` : ''}`;
}

/** The question that asks the run's person to approve the call. */
export function approvalPrompt(title, args, language = 'en') {
  const shown = shownInputs(args);
  const de = language === 'de';
  return {
    message: de
      ? `Soll der Workflow die Aktion „${title}“ ausführen?${shown}`
      : `Should the workflow run the action "${title}"?${shown}`,
    inputType: 'single_select',
    options: [
      // The card is the confirmation: no second dialog.
      { value: 'yes', label: de ? 'Ausführen' : 'Run it' },
      { value: 'no', label: de ? 'Nicht ausführen' : "Don't run it" }
    ]
  };
}

/** Whether a person's answer to {@link approvalPrompt} approves the call. */
export function approves(answer) {
  const value = answer && typeof answer === 'object' ? answer.value : answer;
  return value === 'yes' || value === true;
}

/**
 * Make the Action step with the services it runs on (tests pass their own).
 *
 * @param {Object} [deps]
 * @param {{runAction: Function}} [deps.runService]
 * @param {{resolveMemoryScope: Function, readMemory: Function}} [deps.memory]
 * @param {Function} [deps.loadText] - Loads a document's text (`createTextLoader`).
 * @returns {Function}
 */
export function createActionStep({
  runService = null,
  memory = null,
  loadText = loadDocumentText
} = {}) {
  async function readSection(user, args) {
    const service = memory ?? (await import('../../../memory/memoryService.js'));
    const scope = await service.resolveMemoryScope(user);
    if (!scope) return '';
    const document = await service.readMemory(scope);
    return sectionOf(document?.body, args.section);
  }

  return async function runActionStep({
    step,
    scope,
    user,
    executionId,
    callId,
    keyCallId = null,
    approval = null,
    withoutAsking = false,
    test = false,
    language = 'en',
    signal
  }) {
    if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
    // The defaults the person saw on the card stay those of the approved call.
    const args = { ...valuesOf(step.with, scope), ...approval?.filled };
    const failed = error => {
      if (step.onError !== 'empty') throw error;
      return {
        output: { result: null, text: '', error: { code: error.code, message: error.message } }
      };
    };

    if (step.action === 'memory.read-section') {
      try {
        const text = await readSection(user, args);
        return { output: { result: text, text } };
      } catch (error) {
        return failed(
          stepError('STEP_ACTION_FAILED', `The memory could not be read: ${error.message}`)
        );
      }
    }

    if (PARLIAMENT_ACTIONS.includes(step.action)) {
      const principal = stepPrincipal(user, 'An Action step');
      try {
        const { result, text } = await runParliamentAction(step.action, args, {
          loadText,
          user: principal,
          executionId,
          signal
        });
        // The result holds earlier answers: later steps read it, not a copy of it as text.
        return { output: { result, text } };
      } catch (error) {
        if (error.code === 'STEP_CANCELLED') throw error;
        return failed(stepError(error.code || 'STEP_ACTION_FAILED', error.message));
      }
    }

    // A person said no: the action is not called.
    if (approval && !approves(approval.answer)) {
      return failed(stepError('STEP_ACTION_NOT_APPROVED', 'The action was not approved'));
    }
    const principal = stepPrincipal(user, 'An Action step');
    const service = runService ?? (await import('../../../run/RunService.js')).runService;
    let answer;
    try {
      answer = await service.runAction(executionId, {
        stepId: step.id,
        principal,
        action: step.action,
        args,
        approved: Boolean(approval),
        ...(withoutAsking ? { withoutAsking: true } : {}),
        ...(test ? { confirmWrites: true } : {}),
        language,
        // "Run again" of a call whose outcome is unknown keeps the first call's key.
        ...(callId ? { idempotencyKey: `${executionId}:${keyCallId || callId}` } : {}),
        signal
      });
    } catch (error) {
      return failed(
        stepError(error.code || 'STEP_ACTION_FAILED', `The action failed: ${error.message}`)
      );
    }
    if (answer?.status === 'approval') {
      const { title, filled } = answer;
      return {
        wait: {
          kind: 'approval',
          prompt: approvalPrompt(title, { ...args, ...filled }, language),
          ...(filled ? { filled } : {})
        }
      };
    }
    if (answer?.status !== 'ok') {
      return failed(
        stepError(
          answer?.error?.code || 'STEP_ACTION_FAILED',
          answer?.error?.message || 'The action could not run'
        )
      );
    }
    // The person has not signed in to the system (or has to again): nothing ran.
    if (isIntegrationAuthRequired(answer.result)) {
      return failed(
        stepError(
          'STEP_ACTION_NOT_CONNECTED',
          `The action needs a sign-in under Settings → Integrations: ${String(answer.result.message || 'connect the account')}`
        )
      );
    }
    // An integration reports a failure it caught as `{ error: true, message }`.
    if (answer.result && typeof answer.result === 'object' && answer.result.error === true) {
      return failed(
        stepError(
          'STEP_ACTION_FAILED',
          `The action failed: ${String(answer.result.message || 'no reason given')}`
        )
      );
    }
    return {
      output: { result: answer.result ?? null, text: textOfResult(answer.result) },
      evidence: {
        action: step.action,
        ...(approval ? { approvedIn: approval.interactionId ?? null } : {}),
        // What the action returned comes from outside: a later step is held to it.
        ...(answer.tainted === true ? { tainted: true } : {})
      }
    };
  };
}

/** The Action step on the server's run service. */
export const runActionStep = createActionStep();

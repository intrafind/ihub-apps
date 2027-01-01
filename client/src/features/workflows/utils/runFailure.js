// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a person reads when a run failed or did not start: what happened and
 * what to do next, by the code the server sends. Its own English message and
 * the message of the HTTP client are never the first thing they read.
 *
 * @module features/workflows/utils/runFailure
 */

/** A text per failure code of a run (`failure.code`). */
function messageOfCode(t, code) {
  switch (code) {
    case 'RATE_LIMITED':
      return t(
        'workflows.failure.modelBusy',
        'The AI model has too many requests at the moment. Wait a few minutes, then resume the run.'
      );
    case 'NETWORK':
      return t(
        'workflows.failure.modelUnreachable',
        'The AI model could not be reached. Try again in a few minutes. If it happens again, tell your administrator.'
      );
    case 'AUTH_FAILED':
      return t(
        'workflows.failure.modelSignIn',
        'iHub could not sign in to the AI model. Your administrator can fix this.'
      );
    case 'INVALID_REQUEST':
      return t(
        'workflows.failure.modelRequest',
        'The AI model did not accept the request of this step. Try another model in the workflow, or tell your administrator.'
      );
    case 'MODEL_NOT_FOUND':
      return t(
        'workflows.failure.modelMissing',
        'The AI model of this step does not exist any more. Choose another model in the workflow, or tell your administrator.'
      );
    case 'CONTEXT_WINDOW_EXCEEDED':
      return t(
        'workflows.failure.tooLong',
        'The text was too long for the AI model. Use fewer or shorter documents, or a model that takes longer texts.'
      );
    case 'CONTENT_POLICY':
      return t(
        'workflows.failure.refused',
        'The AI model refused the request because of its content rules.'
      );
    case 'GUARDRAIL_BLOCKED':
      return t(
        'workflows.failure.guardrail',
        'A safety rule of your organization stopped this step.'
      );
    case 'QUOTA_EXCEEDED':
      return t(
        'workflows.failure.quota',
        'Your usage limit is used up. Resume the run when it is available again.'
      );
    case 'TIMEOUT':
    case 'STEP_TIMED_OUT':
      return t(
        'workflows.failure.timedOut',
        'The step took too long and was stopped. Resume the run, or use fewer documents.'
      );
    case 'STEP_OUTPUT_INVALID':
      return t(
        'workflows.failure.badAnswer',
        'The AI model did not answer in the form this step needs. Resume the run to ask it again.'
      );
    case 'EMPTY_RESPONSE':
      return t(
        'workflows.failure.emptyAnswer',
        'The AI model gave no answer. Resume the run to ask it again.'
      );
    case 'STEP_INPUT_MISSING':
      return t(
        'workflows.failure.inputMissing',
        'Something this step needs was empty: an input of the run, or the result of an earlier step.'
      );
    case 'STEP_SOURCE_FORBIDDEN':
      return t(
        'workflows.failure.sourceForbidden',
        'You may not read one of the sources of this step.'
      );
    case 'STEP_SOURCE_GONE':
      return t('workflows.failure.sourceGone', 'A source of this step does not exist any more.');
    case 'STEP_ACTION_NOT_APPROVED':
      return t('workflows.failure.notApproved', 'The action was not approved, so the run stopped.');
    case 'STEP_PAUSE_LOST':
      return t(
        'workflows.failure.pauseLost',
        'What this step had done before it asked is no longer stored, so the approved action was not run. Resume the run to start the step again.'
      );
    case 'STEP_ACTION_NOT_CONNECTED':
      return t(
        'workflows.failure.notConnected',
        'This step needs your sign-in to another system. Sign in under Settings → Integrations, then resume the run.'
      );
    case 'ACTION_NOT_AVAILABLE':
      return t(
        'workflows.failure.actionMissing',
        'The action of this step is not installed, or you may not use it. Your administrator can help.'
      );
    case 'LOOP_TOO_LARGE':
      return t(
        'workflows.failure.tooMany',
        'There were more items than this workflow may work through in one run.'
      );
    case 'WORKFLOW_TIME_LIMIT':
      return t(
        'workflows.failure.runTooLong',
        'The run took longer than this workflow allows and was stopped. Resume the run to go on from where it was, or ask for a longer limit in the workflow.'
      );
    case 'WORKFLOW_DEFINITION_MISSING':
      return t(
        'workflows.failure.definitionMissing',
        'The steps of this run are no longer stored. Start the workflow again.'
      );
    default:
      return null;
  }
}

/** A text per category (`failure.category`), for a code without one of its own. */
function messageOfCategory(t, category) {
  switch (category) {
    case 'input':
      return t(
        'workflows.failure.category.input',
        'A file, project or search this step needs could not be read.'
      );
    case 'model_unavailable':
      return t(
        'workflows.failure.category.modelUnavailable',
        'The AI model was busy or could not be reached. Try again in a few minutes.'
      );
    case 'model':
      return t(
        'workflows.failure.category.model',
        'The AI model could not finish this step. Resume the run to try again.'
      );
    case 'no_access':
      return t(
        'workflows.failure.category.noAccess',
        'You do not have a right or a sign-in this step needs. Your administrator can help.'
      );
    case 'tool':
      return t('workflows.failure.category.tool', 'Another system or a tool reported a problem.');
    case 'limit':
      return t('workflows.failure.category.limit', 'A limit or a time limit was reached.');
    case 'server':
      return t(
        'workflows.failure.category.server',
        'The server stopped while this run was working. Resume the run to go on.'
      );
    default:
      return t(
        'workflows.failure.category.step',
        'This step could not be finished. The message from the server says more.'
      );
  }
}

/**
 * Why a run failed, in words.
 *
 * @param {{code?: string, category?: string}|null|undefined} failure - From the execution.
 * @param {Function} t - i18next `t`.
 * @returns {string}
 */
export function runFailureMessage(failure, t) {
  return messageOfCode(t, failure?.code) ?? messageOfCategory(t, failure?.category);
}

/** The problem body of a failed call, whichever way the error reached the page. */
const problemOf = error => error?.originalError?.response?.data ?? error?.response?.data ?? null;

const responseOf = error => error?.originalError?.response ?? error?.response ?? null;

/**
 * Why a run did not start, for the start dialog and the buttons of a run.
 *
 * The server's own sentence is shown only for a request it refused for a
 * reason of its own (an input, a source); never for a server error, and never
 * the text of the HTTP client.
 *
 * @param {Error} error
 * @param {Function} t - i18next `t`.
 * @param {{again?: boolean}} [options] - `again`: a run that should go on or run again.
 * @returns {string}
 */
export function startFailureMessage(error, t, { again = false } = {}) {
  const response = responseOf(error);
  const cause = error?.originalError ?? error;
  if (!response && (cause?.isAxiosError || cause?.request)) {
    return t(
      'workflows.startFailure.offline',
      'The server could not be reached. Check your connection and try again.'
    );
  }
  const problem = problemOf(error);
  switch (problem?.code) {
    case 'FORBIDDEN':
      return t(
        'workflows.startFailure.forbidden',
        'You may not run this workflow. Ask your administrator for access.'
      );
    case 'NOT_FOUND':
      return t(
        'workflows.startFailure.notFound',
        'This workflow does not exist any more, or it was switched off.'
      );
    case 'WORKFLOW_FORMAT_UNSUPPORTED':
      return t(
        'workflows.startFailure.format',
        'This workflow was built for an earlier version and has to be rebuilt first.'
      );
    case 'RUN_QUEUE_FULL':
      return t(
        'workflows.startFailure.queue',
        'Too many of your runs are waiting. Wait until one is finished, then start again.'
      );
    case 'RATE_LIMITED':
      return t(
        'workflows.startFailure.tooFast',
        'You started many runs in a short time. Wait a moment, then try again.'
      );
    case 'PAYLOAD_TOO_LARGE':
      return t(
        'workflows.startFailure.tooLarge',
        'The files are too large. Use fewer or smaller files.'
      );
    case 'SERVICE_UNAVAILABLE':
      return t(
        'workflows.startFailure.unavailable',
        'The server cannot start runs at the moment. Try again in a few minutes.'
      );
    default:
      if (response?.status < 500 && typeof problem?.detail === 'string' && problem.detail) {
        return problem.detail;
      }
      return again
        ? t(
            'workflows.startFailure.again',
            'The run could not be started again. Try again. If it happens again, tell your administrator.'
          )
        : t(
            'workflows.startFailure.generic',
            'The workflow could not be started. Try again. If it happens again, tell your administrator.'
          );
  }
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The host of the model work of a workflow step (#3772): a segment of the
 * controlling run, a sub-agent of it, or an answer in the shape of a schema.
 *
 * Nobody can answer a step (`interactions: 'none'`): a call that needs
 * approval and a question to a person are refused, as for a run without a
 * client (`HeadlessHost.js`), whose collection of tool calls and files this
 * host keeps. What the step gets back is its answer text, its sources and
 * its usage; the workflow engine keeps that as the step's output.
 *
 * One host serves one step.
 *
 * @module services/run/hosts/StepHost
 */

import { HeadlessHost } from './HeadlessHost.js';

/** The host of a step's model work. */
export class StepHost extends HeadlessHost {
  constructor(options = {}) {
    super(options);
    this.kind = 'step';
  }

  /**
   * A step whose model work did not start or did not finish.
   *
   * @param {Object} params
   * @param {string} params.runId
   * @param {{message: string, code?: string}} params.error
   * @returns {Object}
   */
  failed({ runId, error }) {
    return {
      status: 'error',
      runId,
      error: {
        message: error?.message || 'The step could not run',
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.providerCode ? { providerCode: error.providerCode } : {}),
        ...(error?.status ? { status: error.status } : {})
      },
      text: null,
      toolCalls: this.toolCalls
    };
  }

  /**
   * A step whose model answered.
   *
   * @param {Object} params - As {@link HeadlessHost#completed}.
   * @returns {Object}
   */
  completed(params) {
    const done = super.completed(params);
    // The step's answer is what the model answered last, without the notes it
    // wrote between tool calls ("Now let me verify …"): a later step or the
    // workflow's result reads it. The whole text when the last answer is empty.
    // ponytail: an answer written before a final tool call and followed by a
    // short closing line hands on that line; join the answer turns if that shows up.
    const last = params.result?.answerText;
    return {
      ...done,
      text: typeof last === 'string' && last.trim() ? last : done.finalMessage?.content || ''
    };
  }
}

export default StepHost;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The host of the model work of a workflow step (#3772): a segment of the
 * controlling run, a sub-agent of it, or an answer in the shape of a schema.
 *
 * The person the workflow acts for answers a step (`interactions: 'owner'`): a
 * call that needs approval ends the work with `status: 'approval'`, and the
 * workflow asks its person and waits. After the answer the work goes on with
 * the call that was held (`RunService.runSegment`, `resume`). A question of the
 * model to the user is refused: a workflow asks with its own step. The
 * collection of tool calls and files is the one of a run without a client
 * (`HeadlessHost.js`). What the step gets back is its answer text, its sources
 * and its usage; the workflow engine keeps that as the step's output.
 *
 * One host serves one step.
 *
 * @module services/run/hosts/StepHost
 */

import { HeadlessHost } from './HeadlessHost.js';
import { approvalSeam, oneShotGrant } from '../../loop/seams/approvalSeam.js';
import { storedSourceSet } from '../../../../shared/sources/index.js';
import { mayWaiveApproval, resolveToolApproval } from '../../../utils/toolApproval.js';

/** The host of a step's model work. */
export class StepHost extends HeadlessHost {
  /**
   * @param {Object} [options] - As {@link HeadlessHost}, and:
   * @param {{callId: string, args: Object}|null} [options.approvedCall] - The call a person
   *   approved: it runs once, with exactly these arguments.
   * @param {boolean} [options.withoutAsking] - The person the run acts for lets it change other
   *   systems without asking (`triggers[].withoutAsking`).
   */
  constructor({ approvedCall = null, withoutAsking = false, ...options } = {}) {
    super(options);
    this.kind = 'step';
    this.interactions = 'owner';
    this.approvedCall = approvedCall;
    this.withoutAsking = withoutAsking === true;
    /** The call that waits for a person, once one was held. */
    this.held = null;
  }

  /**
   * How the calls of the step that need a person are decided: the approved one
   * and those the person waived go through, any other is held.
   *
   * @returns {Object} For `seamProfiles.build`.
   */
  gates() {
    const { approvedCall, withoutAsking } = this;
    const approved = oneShotGrant(approvedCall);
    const waived = policy => withoutAsking && mayWaiveApproval(policy);
    const hold = async (info, _ctx, policy) => {
      this.held = {
        call: { id: String(info.call.id), name: info.call.function.name, args: info.args || {} },
        toolDef: info.toolDef,
        parked: policy?.parked === true
      };
      return { kind: 'approval' };
    };
    return {
      approvalGate: approvalSeam({
        resolvePolicy: toolDef => resolveToolApproval(toolDef, null, null),
        isGranted: (info, _ctx, policy) => approved(info) || waived(policy),
        grantedAs: (_info, _ctx, policy) => (waived(policy) ? 'without_asking' : 'approved'),
        raise: hold
      }),
      approval: { approvedCall },
      taintRaise: hold,
      taintConsent: async (_run, trust) => waived(trust)
    };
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
   * A step with a call that waits for a person.
   *
   * @param {Object} params
   * @param {string} params.runId
   * @param {Object} params.result - The loop's result.
   * @returns {Object}
   */
  paused({ runId, result }) {
    const { toolDef, ...held } = this.held;
    return {
      status: 'approval',
      runId,
      held,
      toolDef,
      messages: result.messages,
      sources: storedSourceSet(result.sources),
      usage: result.usage,
      toolCalls: this.toolCalls,
      generatedFiles: this.generatedFiles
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

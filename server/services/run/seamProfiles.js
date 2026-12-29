// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The seams of a run, in their order.
 *
 * The order is not a detail: the approval seam is always the first, so a call
 * that needs a person's approval is decided before any other seam announces it,
 * runs it (passthrough) or records it (the host's seams). A host adds its own
 * seams after it and never in front of it: the seams that project a tool call
 * onto the host's stream (`host.projectionSeams`) right after the approval, the
 * rest (`host.seams`) at the end.
 *
 * Who can answer the interactions of a run (`interactions`):
 *
 * - `none`: nobody (the MCP gateway, an A2A task, an app turn of the
 *   inference API). A call that needs approval is refused
 *   (`APPROVAL_REQUIRED_NO_USER`) and never becomes a pending approval, and a
 *   question to the user is refused instead of pausing the run.
 * - `person`: the person in the chat. A question pauses the run; a call that
 *   needs approval raises the approval card, unless the person's client cannot
 *   draw it or the turn is not stored (`bindings.approval.headless`), and then
 *   it is refused as above.
 * - `owner`: the owner of a scheduled task, or the person a workflow acts for,
 *   later. A question is refused; the approval seam is the run's own
 *   (`bindings.approvalGate`), which lets the run wait for the owner.
 * - `parent`: the person in the chat of the run's parent, for a sub-agent
 *   (`delegation/childInteractions.js`). The run brings both its approval
 *   seam (`bindings.approvalGate`) and its question seam
 *   (`bindings.questionGate`): they wait for the person in place instead of
 *   pausing the run.
 *
 * The taint gate (`seams/taintGate.js`) comes before the approval seam: in a
 * run that is tainted, unattended and woken by an event no person typed, an
 * external write or a destructive call waits for a person before any grant
 * is consulted. It asks with the approval of the person in the chat
 * (`person`), or the one the run brings (`bindings.taintRaise`); where nobody
 * can be asked the call is refused and never runs.
 *
 * The plan approval (`agents/planApproval.js`) follows it in the chat of an
 * agent whose plans need approval: the plan is checked and shown on a card of
 * its own, before the approval seam would ask about `plan_set` as a tool.
 *
 * Order: taint gate, plan approval, approval, the host's projection seams, question,
 * passthrough, image lift, the output contract (if any), the host's seams.
 *
 * @module services/run/seamProfiles
 */

import { approvalSeam, imageLiftSeam, passthroughSeam, questionSeam } from '../loop/seams/index.js';
import { oneShotGrant } from '../loop/seams/approvalSeam.js';
import { planApprovalSeam } from '../agents/planApproval.js';
import { taintGate } from './seams/taintGate.js';
import {
  chatApprovalOptions,
  chatPassthroughOptions,
  chatQuestionOptions
} from '../chat/chatSeams.js';

/** Who can answer the interactions of a run. */
export const INTERACTIONS = Object.freeze(['none', 'person', 'owner', 'parent']);

/**
 * The seam that holds an agent's plan for the person in the chat
 * (`agents/planApproval.js`): only for an agent whose plans need approval, and
 * only where the person can answer in the chat. Anywhere else the plan's run
 * asks by itself.
 *
 * @param {Object} params
 * @param {string} params.chatId
 * @param {Object} params.app
 * @param {Object} params.user
 * @param {string} [params.language]
 * @param {Object} params.approval - The chat's approval state (`bindings.approval`).
 * @param {Function} params.buildLogData
 * @param {Function} params.logInteraction
 * @returns {Object|null}
 */
export function planApprovalFor({
  chatId,
  app,
  user,
  language,
  approval,
  buildLogData,
  logInteraction
}) {
  if (app?.plannedMode?.approvalRequired !== true || approval?.headless === true) return null;
  const { headless: _headless, ...extra } = approval || {};
  const { raise } = chatApprovalOptions({
    chatId,
    app,
    headless: false,
    buildLogData,
    logInteraction,
    ...extra
  });
  const { onRefused } = chatPassthroughOptions({ chatId, user, app, buildLogData, logInteraction });
  return planApprovalSeam({
    chatId,
    app,
    user,
    language,
    raise,
    isApproved: oneShotGrant(approval?.approvedCall ?? null),
    onRefused
  });
}

/** The approval seam the interactions of the run call for. */
function approvalFor(interactions, bindings) {
  const {
    chatId,
    app,
    platform = null,
    buildLogData,
    logInteraction,
    approval = {},
    approvalGate = null
  } = bindings;
  if (interactions === 'owner' || interactions === 'parent') {
    if (!approvalGate) {
      throw new Error('A run whose owner answers its approvals brings its approval seam');
    }
    return approvalGate;
  }
  const { headless = false, ...extra } = approval;
  const options = chatApprovalOptions({
    chatId,
    app,
    platform,
    headless: interactions === 'none' || headless === true,
    buildLogData,
    logInteraction,
    ...extra
  });
  // Nobody can approve here: a gated call is refused (APPROVAL_REQUIRED_NO_USER), never parked.
  return interactions === 'none'
    ? approvalSeam({ ...options, fallback: 'deny' })
    : approvalSeam(options);
}

/**
 * The taint gate of the run: it asks the person in the chat, or the way the
 * run brings, and refuses where nobody can be asked.
 */
function taintGateFor(interactions, bindings) {
  const {
    run,
    approval = {},
    taintRaise = null,
    taintApproved = null,
    taintConsent = null
  } = bindings;
  const options = chatApprovalOptions({
    chatId: bindings.chatId,
    app: bindings.app,
    platform: bindings.platform ?? null,
    headless: true,
    buildLogData: bindings.buildLogData,
    logInteraction: bindings.logInteraction,
    ...approval
  });
  const asksInChat = interactions === 'person' && approval.headless !== true;
  let raise = typeof taintRaise === 'function' ? taintRaise : null;
  if (asksInChat) raise = options.raise;
  return taintGate({
    run,
    raise,
    approvedCall: approval.approvedCall ?? null,
    approvedAction: taintApproved,
    ...(taintConsent ? { hasConsent: taintConsent } : {}),
    ...(typeof bindings.logInteraction === 'function' && typeof bindings.buildLogData === 'function'
      ? { onDenied: options.onDenied }
      : {})
  });
}

/**
 * The ordered seams of a run.
 *
 * @param {Object} params
 * @param {'none'|'person'|'owner'|'parent'} params.interactions - who can answer an approval or a question
 * @param {Object|null} [params.structuredOutput] - the run's output contract seam, if any
 * @param {{seams?: (bindings: Object) => Array<Object>,
 *   projectionSeams?: (bindings: Object) => Array<Object>}} params.host - the host; its
 *   projection seams follow the approval seam, its other seams come last
 * @param {Object} params.bindings - what the seams act on:
 * @param {string} params.bindings.chatId
 * @param {Object} params.bindings.app
 * @param {Object} params.bindings.principal - the identity the run acts as
 * @param {Readonly<Object>} params.bindings.run - the run context
 * @param {Object} [params.bindings.platform]
 * @param {Array} [params.bindings.userFileData]
 * @param {Object} [params.bindings.integrationScopes]
 * @param {Function} params.bindings.buildLogData
 * @param {Function} params.bindings.logInteraction
 * @param {Object} params.bindings.toolRunner
 * @param {string} [params.bindings.origin='subagent'] - the caller, for the runner's log and the
 *   audit log of a refused call
 * @param {Object} [params.bindings.approval] - the chat's approval state: `grants`,
 *   `approvedCall`, `interactionService`, `runLog`, and `headless` when the person cannot
 *   approve (`person` only)
 * @param {Object} [params.bindings.approvalGate] - the approval seam of a run whose owner
 *   answers (`owner`), or whose parent's chat does (`parent`)
 * @param {Object} [params.bindings.questionGate] - the question seam of a run whose parent's
 *   chat answers (`parent` only)
 * @param {Function} [params.bindings.taintRaise] - raise the approval of a call the taint
 *   gate parks, for a run whose owner answers (`owner`, `parent`); without it such a call
 *   is refused
 * @param {{toolId: string, args: Object}|null} [params.bindings.taintApproved] - the parked
 *   call a person approved, for a run that continues after the answer instead of resuming
 *   the paused call (a scheduled run): it passes once with exactly these arguments
 * @param {(run: Object, trust: Object) => Promise<boolean>} [params.bindings.taintConsent] -
 *   whether a call the taint gate would park may run without asking; by default the consent
 *   of the run's agent
 * @param {Object} [params.bindings.question] - `getCount`, `incrementCount`,
 *   `interactionService` of the chat's clarification counter
 * @param {{chatStored?: boolean, streaming?: boolean}} [params.bindings.passthrough]
 * @returns {Array<Object>} the seams, taint gate and approvals first
 */
export function build({ interactions, structuredOutput = null, host, bindings }) {
  if (!INTERACTIONS.includes(interactions)) {
    throw new Error(`Unknown interactions "${interactions}"`);
  }
  const {
    chatId,
    app,
    principal,
    run,
    userFileData,
    integrationScopes = {},
    buildLogData,
    logInteraction,
    toolRunner,
    language,
    origin = 'subagent',
    question = {},
    questionGate = null,
    passthrough = {}
  } = bindings;
  if (interactions === 'parent' && !questionGate) {
    throw new Error('A run whose parent chat answers its questions brings its question seam');
  }
  const hostBindings = { chatId, principal, run };
  const listOf = seams => (Array.isArray(seams) ? seams.filter(Boolean) : []);
  const projection =
    typeof host?.projectionSeams === 'function' ? listOf(host.projectionSeams(hostBindings)) : [];
  const seams = [
    taintGateFor(interactions, bindings),
    ...(interactions === 'person'
      ? listOf([
          planApprovalFor({
            chatId,
            app,
            user: principal,
            language,
            approval: bindings.approval,
            buildLogData,
            logInteraction
          })
        ])
      : []),
    approvalFor(interactions, bindings),
    ...projection,
    interactions === 'parent'
      ? questionGate
      : questionSeam(
          chatQuestionOptions({
            chatId,
            appId: app?.id,
            buildLogData,
            logInteraction,
            headless: interactions !== 'person',
            getCount: question.getCount || (() => 0),
            incrementCount: question.incrementCount || (() => 1),
            ...(question.interactionService
              ? { interactionService: question.interactionService }
              : {})
          })
        ),
    passthroughSeam(
      chatPassthroughOptions({
        chatId,
        ...(passthrough.chatStored === undefined ? {} : { chatStored: passthrough.chatStored }),
        user: principal,
        app,
        integrationScopes,
        userFileData,
        streaming: passthrough.streaming === true,
        buildLogData,
        logInteraction,
        toolRunner,
        origin,
        run,
        language
      })
    ),
    imageLiftSeam,
    ...(structuredOutput ? [structuredOutput] : [])
  ];
  const hostSeams = typeof host?.seams === 'function' ? listOf(host.seams(hostBindings)) : [];
  return [...seams, ...hostSeams];
}

export default { build, INTERACTIONS };

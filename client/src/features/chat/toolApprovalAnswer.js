// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an approval card's decision becomes (#2945): the outcome the card
 * shows and the `approvalResponse` the next chat message carries.
 *
 * @module features/chat/toolApprovalAnswer
 */

/**
 * @param {Object} answer - from `ApprovalCard`'s `onDecide`
 * @param {string} answer.interactionId
 * @param {'approve'|'reject'|'changes'} answer.decision - `changes`: an agent's plan goes back
 * @param {'chat'} [answer.grant] - allow the tool for the rest of the chat (approve only)
 * @param {Object} [answer.args] - the arguments as the person edited them (approve only)
 * @param {string} [answer.feedback] - what to change in the plan (changes only): it is the text of
 *   the next message
 * @returns {{outcome: 'approved'|'approvedForChat'|'rejected'|'changes', feedback?: string,
 *   approvalResponse: {interactionId: string, decision: string, grant?: 'chat', args?: Object}}|null}
 *   null for an answer that is not one
 * @example toolApprovalAnswer({ interactionId: 'a-1', decision: 'approve', grant: 'chat' })
 *   // { outcome: 'approvedForChat', approvalResponse: { interactionId: 'a-1', decision: 'approve', grant: 'chat' } }
 */
export function toolApprovalAnswer(answer) {
  const interactionId = typeof answer?.interactionId === 'string' ? answer.interactionId : '';
  const decision = answer?.decision;
  if (!interactionId) return null;
  if (decision === 'changes') {
    const feedback = typeof answer.feedback === 'string' ? answer.feedback.trim() : '';
    if (!feedback) return null;
    return { outcome: 'changes', feedback, approvalResponse: { interactionId, decision } };
  }
  if (decision !== 'approve' && decision !== 'reject') return null;
  const forChat = decision === 'approve' && answer?.grant === 'chat';
  let outcome = 'approved';
  if (decision === 'reject') outcome = 'rejected';
  else if (forChat) outcome = 'approvedForChat';
  const args =
    decision === 'approve' &&
    answer?.args &&
    typeof answer.args === 'object' &&
    !Array.isArray(answer.args)
      ? answer.args
      : null;
  return {
    outcome,
    approvalResponse: {
      interactionId,
      decision,
      ...(forChat ? { grant: 'chat' } : {}),
      ...(args ? { args } : {})
    }
  };
}

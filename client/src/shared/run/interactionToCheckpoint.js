// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Projection of an SSE v2 `interaction` (contracts/interaction.js) onto the
 * workflow `checkpoint` shape that `HumanCheckpoint.jsx` renders:
 *
 *   { id, nodeId, nodeName, type, message, title, options, inputSchema,
 *     showData, displayData, expiresAt, timeout, createdAt,
 *     inputType, placeholder, allowSkip, validation }   // free-text questions
 *
 * Shared by the chat projection (`features/chat/runToMessage.js`) and the
 * workflow projection (`features/workflows/workflowRunProjection.js`) so both
 * surfaces rebuild exactly the same checkpoint from the same interaction.
 *
 * @module shared/run/interactionToCheckpoint
 */

/** interaction.kind → checkpoint.type */
const KIND_TO_CHECKPOINT_TYPE = Object.freeze({
  approval: 'approval',
  review: 'review',
  question: 'input'
});

/**
 * True when an interaction pauses a workflow until a person answers: a
 * `human` node checkpoint, or the question of an Ask a person step of the new
 * engine (`source.workflowStep`), as opposed to a chat `ask_user`
 * clarification.
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isCheckpointInteraction(interaction) {
  return !!(
    (interaction?.source?.checkpointId || interaction?.source?.workflowStep?.stepId) &&
    !isMcpElicitationInteraction(interaction) &&
    !isSubAgentInteraction(interaction)
  );
}

/**
 * True when an interaction is a question an MCP server asked in the middle of
 * a tool call (MCP elicitation): answered with its own form card while the
 * turn keeps running, not with the next chat message.
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isMcpElicitationInteraction(interaction) {
  return !!interaction?.source?.mcpElicitation;
}

/**
 * True when a sub-agent raised the interaction in its parent's chat
 * (`source.subAgent`, set by the server): answered on its own card while the
 * parent's answer keeps running, not with the next chat message.
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isSubAgentInteraction(interaction) {
  return !!interaction?.source?.subAgent;
}

/**
 * True when an interaction is a chat clarification question (`ask_user`).
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isClarificationInteraction(interaction) {
  return !!(
    interaction &&
    interaction.kind === 'question' &&
    interaction.prompt &&
    !isCheckpointInteraction(interaction) &&
    !isMcpElicitationInteraction(interaction) &&
    !isSubAgentInteraction(interaction)
  );
}

/**
 * True when an interaction is a chat tool approval (#2945): a model's tool
 * call waiting for the user's Approve / Reject — not a workflow checkpoint
 * and not a scheduled run's approval (those are `origin: 'policy'`).
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isToolApprovalInteraction(interaction) {
  return !!(
    interaction?.kind === 'approval' &&
    interaction.origin === 'tool' &&
    interaction.source?.chatId &&
    !isCheckpointInteraction(interaction) &&
    !isSubAgentInteraction(interaction)
  );
}

/**
 * True when a checkpoint is a question to answer (free text, number, date,
 * options…) rather than an approval / review decision — both the legacy
 * `input` type and the `question` type a node's `ask_user` produces.
 *
 * @param {Object|null} checkpoint
 * @returns {boolean}
 */
export function isQuestionCheckpoint(checkpoint) {
  return !!checkpoint && (checkpoint.type === 'input' || checkpoint.type === 'question');
}

/**
 * Rebuild the legacy checkpoint object from an interaction.
 *
 * @param {Object} interaction - SSE v2 interaction
 * @returns {Object|null} checkpoint or null when the interaction is not one
 */
export function interactionToCheckpoint(interaction) {
  if (!interaction) return null;
  const prompt = interaction.prompt || {};
  const source = interaction.source || {};
  const policy = interaction.policy || {};
  return {
    id: source.checkpointId || interaction.id,
    nodeId: source.nodeId,
    ...(source.nodeName ? { nodeName: source.nodeName } : {}),
    type: KIND_TO_CHECKPOINT_TYPE[interaction.kind] || 'approval',
    message: prompt.message,
    // Free-text questions (ask_user inside a workflow / agent node) state their
    // widget; approval / review checkpoints keep the legacy shape.
    ...(interaction.kind === 'question' && prompt.inputType ? { inputType: prompt.inputType } : {}),
    ...(prompt.draft !== undefined ? { draft: prompt.draft } : {}),
    ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
    ...(prompt.allowSkip ? { allowSkip: true } : {}),
    ...(prompt.allowOther ? { allowOther: true } : {}),
    ...(prompt.validation ? { validation: prompt.validation } : {}),
    ...(prompt.title !== undefined ? { title: prompt.title } : {}),
    ...(prompt.options !== undefined ? { options: prompt.options } : {}),
    inputSchema: prompt.inputSchema ?? null,
    showData: prompt.showData ?? null,
    ...(prompt.displayData !== undefined ? { displayData: prompt.displayData } : {}),
    expiresAt: policy.expiresAt ?? null,
    timeout: policy.timeoutMs ?? null,
    // Who answers when it is not the run's person (Ask a person with approvers).
    ...(Array.isArray(policy.approverGroups) && policy.approverGroups.length > 0
      ? { approverGroups: policy.approverGroups }
      : {}),
    ...(interaction.createdAt ? { createdAt: interaction.createdAt } : {})
  };
}

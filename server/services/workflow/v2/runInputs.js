// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The start data of an earlier run, to start its workflow again with the
 * same inputs (#4654).
 *
 * @module services/workflow/v2/runInputs
 */
import { skillFileTypeOf } from '../../../../shared/workflowFiles.js';
import { isPlanWorkflowId } from '../../agents/planMode.js';
import { runArtifactScope } from './resultArtifacts.js';

/**
 * Whether a run can be started once more from its own start data: a run that
 * started from a chat read that chat, a test ran an unsaved workflow, and an
 * agent's plan belongs to the agent.
 *
 * @param {Object} state
 * @returns {boolean}
 */
export function isRepeatableRun(state) {
  const data = state?.data || {};
  return (
    !data._chatId &&
    !data._chat &&
    data._workflow?.test !== true &&
    !isPlanWorkflowId(state?.workflowId)
  );
}

/**
 * The inputs of a run without the server's own entries. A file whose original
 * the run kept for its steps (`runFiles.js`) brings it along.
 *
 * @param {Object} state
 * @param {{isAvailable?: Function, list: Function, get: Function}|null} store - The artifacts.
 * @returns {Promise<Object>}
 */
export async function startInputsOf(state, store) {
  const scope = runArtifactScope(state.executionId);
  let kept = null;
  const withOriginal = async entry => {
    const name = entry?.fileName || entry?.name;
    if (!name || !skillFileTypeOf(name) || !store?.isAvailable?.()) return entry;
    kept ??= await store.list(scope);
    // Newest first: the input was stored before any file a step made.
    const found = kept.filter(artifact => artifact.name === name).at(-1);
    const artifact = found ? await store.get(scope, found.id) : null;
    if (!artifact) return entry;
    return { ...entry, original: Buffer.from(artifact.data).toString('base64') };
  };
  const inputs = {};
  for (const [key, value] of Object.entries(state?.data || {})) {
    if (key.startsWith('_')) continue;
    if (Array.isArray(value)) inputs[key] = await Promise.all(value.map(withOriginal));
    else if (value && typeof value === 'object') inputs[key] = await withOriginal(value);
    else inputs[key] = value;
  }
  return inputs;
}

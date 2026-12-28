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
  const originals = state?.data?._originals || {};
  let kept = null;
  /** The kept file by its id; by its name for a run from before the ids were kept. */
  const originalIdOf = async (entry, input, position) => {
    if (state?.data?._originals) return originals[input]?.[position] || null;
    const name = entry?.fileName || entry?.name;
    if (!name || !skillFileTypeOf(name)) return null;
    kept ??= await store.list(scope);
    // Newest first: the input was stored before any file a step made.
    return kept.filter(artifact => artifact.name === name).at(-1)?.id || null;
  };
  const withOriginal = async (entry, input, position) => {
    if (!entry || typeof entry !== 'object' || !store?.isAvailable?.()) return entry;
    const id = await originalIdOf(entry, input, position);
    const artifact = id ? await store.get(scope, id) : null;
    if (!artifact) return entry;
    return { ...entry, original: Buffer.from(artifact.data).toString('base64') };
  };
  const inputs = {};
  for (const [key, value] of Object.entries(state?.data || {})) {
    if (key.startsWith('_')) continue;
    if (Array.isArray(value)) {
      inputs[key] = await Promise.all(value.map((entry, at) => withOriginal(entry, key, at)));
    } else if (value && typeof value === 'object') inputs[key] = await withOriginal(value, key, 0);
    else inputs[key] = value;
  }
  return inputs;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The step registry of the new workflow engine (#3774): exactly ten step
 * kinds. It is separate from the node executors of the legacy engine
 * (`../../executors/index.js`): a version 2 workflow can use only these
 * kinds, and a legacy workflow only the old node types.
 *
 * The executors of the kinds arrive in later pull requests; until a kind has
 * one, a workflow that uses it can be saved but not run.
 *
 * @module services/workflow/v2/steps
 */

/**
 * @typedef {Object} StepKind
 * @property {string} kind - The `kind` stored in the workflow file.
 * @property {{en: string, de: string}} title - Its name in the editor and on the run page.
 * @property {boolean} model - Whether the step calls a model (it may name one).
 * @property {boolean} loopBody - Whether the step may sit inside a For each.
 */

/** @type {ReadonlyArray<StepKind>} */
const KINDS = Object.freeze(
  [
    { kind: 'start', title: { en: 'Start', de: 'Start' }, model: false, loopBody: false },
    {
      kind: 'agent-step',
      title: { en: 'Agent step', de: 'Agentenschritt' },
      model: true,
      loopBody: true
    },
    {
      kind: 'find-documents',
      title: { en: 'Find documents', de: 'Dokumente finden' },
      model: true,
      loopBody: true
    },
    {
      kind: 'extract',
      title: { en: 'Extract data', de: 'Daten extrahieren' },
      model: true,
      loopBody: true
    },
    {
      kind: 'for-each',
      title: { en: 'For each', de: 'Für jedes Element' },
      model: false,
      loopBody: false
    },
    { kind: 'check', title: { en: 'Check', de: 'Prüfen' }, model: true, loopBody: true },
    {
      kind: 'ask-person',
      title: { en: 'Ask a person', de: 'Person fragen' },
      model: false,
      loopBody: true
    },
    { kind: 'branch', title: { en: 'Branch', de: 'Verzweigung' }, model: false, loopBody: true },
    { kind: 'action', title: { en: 'Action', de: 'Aktion' }, model: false, loopBody: true },
    {
      kind: 'write-result',
      title: { en: 'Write result', de: 'Ergebnis schreiben' },
      model: false,
      loopBody: true
    }
  ].map(Object.freeze)
);

/** The ten step kinds, in the order the editor offers them. */
export const STEP_KINDS = Object.freeze(KINDS.map(entry => entry.kind));

const BY_KIND = new Map(KINDS.map(entry => [entry.kind, entry]));

/**
 * Whether a kind is one of the ten.
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isStepKind(kind) {
  return typeof kind === 'string' && BY_KIND.has(kind);
}

/**
 * The registry entry of a kind, or null.
 *
 * @param {string} kind
 * @returns {StepKind|null}
 */
export function getStepKind(kind) {
  return BY_KIND.get(kind) || null;
}

/** Every registry entry, in editor order. */
export function listStepKinds() {
  return KINDS;
}

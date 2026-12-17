// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Checks a workflow must pass before it is saved, beyond its schema: settings
 * the schema accepts but no run can get past.
 *
 * Only the save routes (`POST /api/workflows`, `PUT /api/workflows/{id}`)
 * apply them. Loading a stored workflow does not, so a file that already
 * holds such a step still loads and can be fixed in the editor.
 *
 * @module services/workflow/workflowSaveChecks
 */

/** A step's name for a message: its English name, any name, or its id. */
function stepLabel(node) {
  const name = node?.name;
  if (typeof name === 'string' && name.trim()) return name;
  if (name && typeof name === 'object') {
    const text = name.en || Object.values(name).find(v => typeof v === 'string' && v.trim());
    if (text) return text;
  }
  return node?.id || 'unnamed';
}

/**
 * "Ask a Person" (`human`) steps with an empty `options` list (AX-B4). The
 * person is offered no button, the answer form cannot be sent, and the run
 * waits until it is cancelled or times out. A step without `options` is fine:
 * the engine offers a single "Continue" then.
 *
 * @param {Object} workflow - A workflow definition that passed the schema.
 * @returns {Array<{path: string, code: string, message: string}>} One issue per
 *   such step, `path` pointing at its `options` (`nodes.3.config.options`).
 *
 * @example
 * findUnanswerableHumanSteps({ nodes: [{ id: 'ok', type: 'human', name: { en: 'Approve' }, config: { options: [] } }] });
 * // → [{ path: 'nodes.0.config.options', code: 'too_small', message: 'Step "Approve" …' }]
 */
export function findUnanswerableHumanSteps(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  const issues = [];
  nodes.forEach((node, index) => {
    if (node?.type !== 'human') return;
    const options = node.config?.options;
    if (!Array.isArray(options) || options.length > 0) return;
    issues.push({
      path: `nodes.${index}.config.options`,
      code: 'too_small',
      message: `Step "${stepLabel(node)}" (Ask a Person) needs at least one option. Without one, nobody can answer it and the run waits until it is cancelled.`
    });
  });
  return issues;
}

/** How many nodes of each type a legacy workflow has. */
function nodeTypeCounts(workflow) {
  const counts = new Map();
  for (const node of Array.isArray(workflow?.nodes) ? workflow.nodes : []) {
    if (typeof node?.type === 'string') counts.set(node.type, (counts.get(node.type) || 0) + 1);
  }
  return counts;
}

/**
 * The old node types a save would add to a legacy workflow (#3774). Old node
 * types can no longer be added: a legacy workflow may keep, change and remove
 * its nodes, but no type may have more nodes than the stored file has. A new
 * legacy workflow adds every node it has. A version 2 workflow adds none.
 *
 * Nodes are counted per type, so a node may change its id, but a node cannot
 * change into a type the file has fewer of.
 *
 * @param {Object|null} stored - The workflow as stored, or null for a new one.
 * @param {Object} incoming - The workflow to save; it passed the schema.
 * @returns {string[]} The types that grew, sorted; empty when none did.
 *
 * @example
 * legacyNodeTypesAdded({ nodes: [{ type: 'start' }] }, { nodes: [{ type: 'start' }, { type: 'prompt' }] });
 * // → ['prompt']
 */
export function legacyNodeTypesAdded(stored, incoming) {
  if (incoming?.schemaVersion === 2 || !Array.isArray(incoming?.nodes)) return [];
  const before = stored?.schemaVersion === 2 ? new Map() : nodeTypeCounts(stored);
  const grown = [];
  for (const [type, count] of nodeTypeCounts(incoming)) {
    if (count > (before.get(type) || 0)) grown.push(type);
  }
  return grown.sort((a, b) => a.localeCompare(b));
}

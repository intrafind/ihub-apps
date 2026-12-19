// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A personal workflow as the step editor sends it, as it is stored, and as
 * the engine runs it.
 *
 * The editor sends a version 2 workflow (`{ name, description, steps, … }`).
 * What is stored is its content: `name`, `description` and `definition`
 * (`config`, `steps`, `results`, `delegation`). The keys the server owns
 * (`id`, `version`, `enabled`, `schemaVersion`) and the drawing of the flow
 * editor (`layout`, an admin tool) are dropped; settings only admins use
 * (projects, groups, chat use, triggers) are refused.
 *
 * The engine gets the stored content back as a complete version 2 workflow
 * with the personal workflow's id, checked by the same schema as an admin
 * workflow.
 *
 * @module services/userWorkflows/userWorkflowDefinition
 */
import { workflowConfigSchema } from '../../validators/workflowConfigSchema.js';

/** Keys of a workflow that only admins may set. */
export const ADMIN_ONLY_KEYS = Object.freeze([
  'projects',
  'allowedGroups',
  'chatIntegration',
  'triggers',
  'canvas',
  'status',
  'nodes',
  'edges'
]);

/** Keys of the definition: what the engine runs. */
const DEFINITION_KEYS = Object.freeze(['config', 'steps', 'results', 'delegation']);

/** The version every personal workflow runs as; its revision is kept beside it. */
const ENGINE_VERSION = '1.0.0';

/**
 * The content of a workflow the editor sent.
 *
 * @param {Object} workflow - The body's `workflow`.
 * @returns {{content: {name: Object, description: Object, definition: Object}|null,
 *   refused: string[]}} `refused` names the admin-only keys the workflow sets.
 */
export function contentFromWorkflow(workflow = {}) {
  const refused = ADMIN_ONLY_KEYS.filter(key => workflow[key] !== undefined);
  if (refused.length) return { content: null, refused };
  const definition = {};
  for (const key of DEFINITION_KEYS) {
    if (workflow[key] !== undefined) definition[key] = workflow[key];
  }
  return {
    content: {
      name: workflow.name,
      description: workflow.description ?? {},
      definition
    },
    refused: []
  };
}

/**
 * The workflow the engine runs: the stored content as a complete version 2
 * workflow.
 *
 * @param {string} id - The personal workflow's id.
 * @param {{name: Object, description: Object, definition: Object}} content
 * @returns {Object}
 */
export function engineWorkflowOf(id, content) {
  return {
    id,
    name: content.name,
    description: content.description ?? {},
    version: ENGINE_VERSION,
    enabled: true,
    schemaVersion: 2,
    ...structuredClone(content.definition || {})
  };
}

/**
 * The paths of the steps that name approver groups (`approvers`), in the
 * workflow's steps and nested step lists.
 *
 * @param {Object} workflow
 * @returns {string[]}
 */
function askingGroups(workflow) {
  const found = [];
  const visit = (value, path) => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, `${path}.${index}`));
    } else if (value && typeof value === 'object') {
      if (value.kind === 'ask-person' && Array.isArray(value.approvers)) {
        found.push(`${path}.approvers`.replace(/^\./, ''));
      }
      for (const [key, entry] of Object.entries(value)) {
        if (entry && typeof entry === 'object') visit(entry, `${path}.${key}`);
      }
    }
  };
  visit(workflow?.steps, 'steps');
  return found;
}

/**
 * Check the content with the workflow schema.
 *
 * @param {string} id - The id the workflow has or will have.
 * @param {Object} content - As {@link contentFromWorkflow} made it.
 * @returns {{ok: true, workflow: Object} | {ok: false,
 *   errors: Array<{path: string, code: string, message: string}>}}
 */
export function validateContent(id, content) {
  const parsed = workflowConfigSchema.safeParse(engineWorkflowOf(id, content));
  if (parsed.success) {
    // Who answers is the person's own: a personal workflow does not put its
    // questions into another group's approvals queue.
    const asking = askingGroups(parsed.data);
    if (asking.length > 0) {
      return {
        ok: false,
        errors: asking.map(path => ({
          path,
          code: 'custom',
          message: 'A personal workflow cannot ask a group. Leave "Who answers" empty.'
        }))
      };
    }
    return { ok: true, workflow: parsed.data };
  }
  return {
    ok: false,
    errors: parsed.error.issues.map(issue => ({
      path: issue.path.join('.'),
      code: issue.code,
      message: issue.message
    }))
  };
}

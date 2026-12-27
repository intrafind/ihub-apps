// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isFeatureEnabled } from '../featureRegistry.js';
import { VIEW_SLIDES_TOOL } from './documents/pptx/pptxToolDefinitions.js';
import { CREATE_PPTX_SCRIPT_TOOL } from './documents/pptxScript/pptxScriptToolDefinitions.js';
import { TRANSLATE_DOCUMENT_TOOL } from './translation/translateDocumentToolDefinition.js';

/**
 * System skills whose tools belong to a Preview feature: such a skill is
 * offered to no one while its feature is off, as its instructions would point
 * the model at a tool it does not get.
 */

/** The feature each gated system-skill tool needs, by tool id. */
const FEATURE_OF_TOOL = new Map(
  [CREATE_PPTX_SCRIPT_TOOL, TRANSLATE_DOCUMENT_TOOL].map(definition => [
    definition.id,
    definition.requiresFeature
  ])
);

/** Tools that only help another tool of the skill: they never make a skill worth offering. */
const HELPERS = new Set([VIEW_SLIDES_TOOL.id]);

/**
 * Whether a skill is offered with the given feature flags: any skill but a
 * system skill whose every tool needs a feature that is off.
 *
 * @param {{ isSystem?: boolean, providedTools?: string[] }} skill
 * @param {Object} features - Saved feature flags (`features.json`).
 * @returns {boolean}
 */
export function skillOffered(skill, features = {}) {
  const provided = Array.isArray(skill?.providedTools) ? skill.providedTools : [];
  const tools = provided.filter(id => !HELPERS.has(id));
  if (!skill?.isSystem || !tools.length) return true;
  const needed = tools.map(id => FEATURE_OF_TOOL.get(id));
  if (needed.some(feature => !feature)) return true;
  return needed.some(feature => isFeatureEnabled(feature, features));
}

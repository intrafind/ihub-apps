// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isInteractiveTool } from '../../utils/toolSelection.js';

/**
 * A tool as the pickers list it: ids, names and descriptions, no settings.
 *
 * @param {Object} tool - From `loadTools`.
 * @param {Object} [options]
 * @param {boolean} [options.withParameters=false] - Add the tool's `parameters`, the JSON schema
 *   of what it takes, so a form can show one field for each.
 * @returns {{id: string, name: string, description: string, integration?: {instanceId: string,
 *   label: string, action: string}, interactive?: true, parameters?: Object}}
 */
export function toolCatalogEntry(tool, { withParameters = false } = {}) {
  const integration = tool._integration
    ? {
        instanceId: tool._integration.instanceId,
        label: tool._integration.instanceLabel,
        action: tool._integration.action
      }
    : null;
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    ...(integration ? { integration } : {}),
    ...(isInteractiveTool(tool) ? { interactive: true } : {}),
    ...(withParameters && tool.parameters ? { parameters: tool.parameters } : {})
  };
}

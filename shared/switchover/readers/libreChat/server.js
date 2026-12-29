// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { pointer } from '../../ledger.js';
import { lost, manual, settleMany } from './fates.js';
import { settleSettings } from './settings.js';
import { baseName, isEmpty, isObject, isText, listOf } from './values.js';

/**
 * The settings of the server, `librechat.yaml`.
 *
 * @module shared/switchover/readers/libreChat/server
 */

const SERVER_FILE = /^librechat[^/]*\.ya?ml$/i;

/** The parts of the file that hold something for an app. */
const TELLING = ['modelSpecs', 'mcpServers', 'endpoints'];

/** The server file by its name, or under another name by its list of model specifications. */
export function serverFileOf(files, path) {
  if (!/\.ya?ml$/i.test(path)) return undefined;
  const root = files.yaml(path);
  if (!isObject(root)) return undefined;
  const isNamed = SERVER_FILE.test(baseName(path));
  return isNamed || Array.isArray(root.modelSpecs?.list) ? root : undefined;
}

/** Whether this file is enough to know that the upload comes from LibreChat. */
export const isTellingServerFile = (files, path) =>
  TELLING.some(key => isObject(serverFileOf(files, path)?.[key]));

/** Settings of the whole server in librechat.yaml. An admin of iHub makes them there. */
const SERVER_SETTINGS =
  'version cache endpoints interface registration balance transactions speech ocr actions mcpSettings mcpAppSandbox fileConfig fileStrategy fileStrategies fileListLimit fileSearchMaxLength fileTrashRetentionDays fileTrashPurgeIntervalHours fileTrashPurgeLeaseHours rateLimits webSearch memory summarization secureImageLinks imageOutputType includedTools filteredTools turnstile telemetry langfuse cloudfront skillSync skillDeletion server roleCache agentPlugins clientLimits projects toolCallPreviews credentials envDestinations nameChange emailChange backgroundSignIn twoFactor passkeys passwordHashing timeouts imageEdit violationLog messages concurrency config sessionHandoff sessionHandoffReceiptDays protectedSearch persistence audit permissions configCache authorOrderCache meiliRetention githubCompare marketplace integrations conversationImports conversationList fileTrashWriteConcurrency fileTrashBatchSize spreadsheetParsing filters outputProtection messageFilter openapi'.split(
    ' '
  );

/** The settings that can hold a key or the sign-in to another service: each value decides if it is shown. */
const CAN_HOLD_KEYS = new Set(
  'endpoints speech ocr mcpSettings mcpAppSandbox webSearch memory turnstile telemetry langfuse cloudfront skillSync server agentPlugins credentials envDestinations passwordHashing config protectedSearch persistence marketplace integrations githubCompare openapi'.split(
    ' '
  )
);

/** librechat.yaml: addresses of MCP servers, and a list of what else the server offered. */
export function readServerFile(context, path, root) {
  const { ledger, of } = context;
  ledger.addDocument(path, root);
  context.hasServerFile = true;
  if (isObject(root.mcpServers)) {
    for (const [name, value] of Object.entries(root.mcpServers)) {
      if (isObject(value))
        of.mcp.push({ kind: 'mcp', path, value, at: pointer('mcpServers', name) });
    }
  }
  listOf(root.modelSpecs?.list).forEach((value, index) => {
    if (isObject(value)) context.modelSpecs.push({ path, value, index, root });
  });
  if (isObject(root.modelSpecs)) {
    settleMany(
      context,
      null,
      { path, at: '/modelSpecs' },
      Object.keys(root.modelSpecs)
        .filter(key => key !== 'list')
        .map(key => pointer(key)),
      lost(
        say`Settings of the model menu`,
        say`They decide what the model menu of LibreChat shows.`
      )
    );
  }
  for (const key of SERVER_SETTINGS) {
    if (isEmpty(root[key])) continue;
    const names =
      key === 'endpoints' && isObject(root[key])
        ? [
            ...Object.keys(root[key]).filter(name => !['custom', 'agents', 'all'].includes(name)),
            ...listOf(root[key].custom).map(entry => entry?.name)
          ].filter(isText)
        : [];
    const fate = manual(
      say`Setting "${key}" of the LibreChat server`,
      say`It holds for the whole server, not for one assistant.${
        names.length > 0 ? say` Providers of models: ${names.join(', ')}.` : ''
      } An admin sets it up in iHub if people need it.`
    );
    if (CAN_HOLD_KEYS.has(key)) {
      settleSettings(context, null, { path, at: '' }, pointer(key), fate);
    } else ledger.settle(path, pointer(key), fate);
  }
}

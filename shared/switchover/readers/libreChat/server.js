// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { leavesOf, pointer } from '../../ledger.js';
import { lost, manual, settle, settleMany } from './fates.js';
import { isEmpty, isObject, isText, listOf, textOf } from './values.js';

/**
 * The settings of the server, `librechat.yaml`.
 *
 * @module shared/switchover/readers/libreChat/server
 */

export const SERVER_FILE = /^librechat[^/]*\.ya?ml$/i;

/** Settings of the whole server in librechat.yaml. An admin of iHub makes them there. */
const SERVER_SETTINGS =
  'version cache endpoints interface registration balance transactions speech ocr actions mcpSettings mcpAppSandbox fileConfig fileStrategy fileStrategies fileListLimit fileSearchMaxLength fileTrashRetentionDays fileTrashPurgeIntervalHours fileTrashPurgeLeaseHours rateLimits webSearch memory summarization secureImageLinks imageOutputType includedTools filteredTools turnstile telemetry langfuse cloudfront skillSync skillDeletion server roleCache agentPlugins clientLimits projects toolCallPreviews credentials envDestinations nameChange emailChange backgroundSignIn twoFactor passkeys passwordHashing timeouts imageEdit violationLog messages concurrency config'.split(
    ' '
  );

/** The settings that can hold a key or the sign-in to another service. The values of all others are shown. */
const CAN_HOLD_KEYS = new Set(
  'endpoints speech ocr mcpSettings mcpAppSandbox webSearch memory turnstile telemetry langfuse cloudfront skillSync server agentPlugins credentials envDestinations passwordHashing config'.split(
    ' '
  )
);

/** librechat.yaml: addresses of MCP servers, and a list of what else the server offered. */
export function readServerFile(context, path, root) {
  const { ledger, of } = context;
  ledger.addDocument(path, root);
  if (isObject(root.mcpServers)) {
    for (const [name, value] of Object.entries(root.mcpServers)) {
      if (isObject(value))
        of.mcp.push({ kind: 'mcp', path, value, at: pointer('mcpServers', name) });
    }
  }
  listOf(root.modelSpecs?.list).forEach((spec, index) => {
    if (isObject(spec)) readModelSpec(context, path, spec, index);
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
            ...Object.keys(root[key]).filter(name => name !== 'custom'),
            ...listOf(root[key].custom).map(entry => entry?.name)
          ].filter(isText)
        : [];
    ledger.settle(path, pointer(key), {
      ...manual(
        say`Setting "${key}" of the LibreChat server`,
        say`It holds for the whole server, not for one assistant.${
          names.length > 0 ? say` Providers of models: ${names.join(', ')}.` : ''
        } An admin sets it up in iHub if people need it.`
      ),
      secret: CAN_HOLD_KEYS.has(key)
    });
  }
}

/** An entry of the model menu: a preset of the admin, with instructions of its own at times. */
function readModelSpec(context, path, spec, index) {
  const { ledger } = context;
  const label = isObject(spec.label) ? Object.values(spec.label)[0] : spec.label;
  const what = say`Model specification ${textOf(label) || textOf(spec.name) || index + 1}`;
  const record = { path, at: pointer('modelSpecs', 'list', index) };
  const preset = isObject(spec.preset) ? spec.preset : {};
  if (isText(spec.name)) context.specs.set(spec.name, what);
  for (const key of ['promptPrefix', 'instructions', 'system', 'greeting']) {
    settle(
      context,
      null,
      record,
      pointer('preset', key),
      manual(
        key === 'greeting' ? say`${what}: greeting (${key})` : say`${what}: instructions (${key})`,
        say`It has a text of its own. Create an app with it if people need it.`
      )
    );
  }
  settle(
    context,
    null,
    record,
    '/conversation_starters',
    manual(say`${what}: conversation starters`, say`Add them to the app you create for it.`)
  );
  const rest = Object.keys(spec).flatMap(key =>
    key === 'preset' ? Object.keys(preset).map(name => pointer(key, name)) : [pointer(key)]
  );
  settleMany(
    context,
    null,
    record,
    rest.filter(at => leavesOf(ledger.valueAt(path, record.at + at)).length > 0),
    lost(
      what,
      isText(preset.agent_id)
        ? say`An entry of the model menu that opens an agent. Agents are imported by themselves.`
        : say`An entry of the model menu, set up by an admin. It is not imported.`
    )
  );
}

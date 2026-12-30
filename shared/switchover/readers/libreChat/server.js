// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { leavesOf, pointer } from '../../ledger.js';
import { lost, manual, settleMany } from './fates.js';
import { listed } from '../support.js';
import { isVariableName } from '../../secrets.js';
import { isHarmless, settleSettings } from './settings.js';
import { baseName, isEmpty, isObject, isText, listOf, textOf } from './values.js';

/**
 * The settings of the server, `librechat.yaml`.
 *
 * @module shared/switchover/readers/libreChat/server
 */

const SERVER_FILE = /^librechat[^/]*\.ya?ml$/i;

/** The parts of the file that hold something for an app. */
const TELLING = ['modelSpecs', 'mcpServers', 'endpoints'];

/** `modelSpecs:` without anything below it, and its `list` beside it. */
const isBareList = root =>
  'modelSpecs' in root && isEmpty(root.modelSpecs) && Array.isArray(root.list);

/** The server file by its name, or under another name by its list of model specifications. */
/** What an entry of the model menu holds in its `preset`. */
const IN_PRESET = ['promptPrefix', 'endpoint', 'agent_id', 'modelLabel', 'maxContextTokens'];

/** An entry of the model menu, also when its `preset` came out empty. */
const isSpec = value =>
  isObject(value) &&
  (isObject(value.preset) || ('preset' in value && isEmpty(value.preset)) || isFlat(value));
/** Its `preset` and what belongs in it stand side by side. */
const isFlat = value =>
  isObject(value) && !isObject(value.preset) && IN_PRESET.some(key => !isEmpty(value[key]));

/**
 * Entries of the model menu that broken indentation has put where LibreChat does not look: a list
 * of them in another place, or entries of the right list whose `preset` is empty.
 *
 * @returns {{at: string, value: unknown, count: number}[]}
 */
function misplacedSpecs(root) {
  const found = [];
  const visit = (value, at, depth) => {
    if (depth > 4 || value === null || typeof value !== 'object') return;
    if (at === '/modelSpecs/list') {
      listOf(value).forEach((entry, index) => {
        if (isFlat(entry)) found.push({ at: at + pointer(index), value: entry, count: 1 });
      });
      return;
    }
    const isList = Array.isArray(value) && value.some(isSpec) && value.every(isObject);
    if (isList && value.some(entry => 'preset' in entry || isText(entry.promptPrefix))) {
      found.push({ at, value, count: value.length });
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, at + pointer(key), depth + 1);
  };
  visit(root, '', 0);
  // A `preset` that ended up beside the list it belongs to.
  const above = [
    ['', root],
    ['/modelSpecs', root.modelSpecs]
  ];
  for (const [at, value] of above) {
    if (isObject(value?.preset)) found.push({ at: `${at}/preset`, value: value.preset, count: 0 });
  }
  return found;
}

/** One line for all of them: what is wrong, where they belong, and what they hold. */
function settleMisplaced({ ledger }, path, places) {
  const names = places
    .flatMap(({ value }) => (Array.isArray(value) ? value : [value]))
    .map(entry => textOf(entry.label) || textOf(entry.name))
    .filter(isText);
  const lists = places.map(({ at }) => at.slice(1).replaceAll('/', ' › '));
  const why = joined([
    say`The indentation of this file is broken, so entries of the model menu stand at the wrong level: ${listed(lists, 5)}. LibreChat expects them below "modelSpecs", in "list", each with its settings in "preset", two spaces further in for each level.`,
    names.length > 0 && say`Entries: ${listed(names, 20)}.`,
    say`No app was made from them. Correct the indentation and import the file again.`
  ]);
  for (const { at } of places) {
    ledger.settle(path, at, {
      ...lost(say`Model menu at the wrong level`, why),
      group: 'misplaced',
      secret: (where, value) => !isHarmless(where, value) && !isInstructions(where)
    });
  }
}

/** A text of an assistant, which an admin may want to copy. The ledger hides keys in it. */
const isInstructions = at => /\/(promptPrefix|instructions|system|greeting)$/.test(at);

export function serverFileOf(files, path) {
  if (!/\.ya?ml$/i.test(path)) return undefined;
  const root = files.yaml(path);
  if (!isObject(root)) return undefined;
  const isNamed = SERVER_FILE.test(baseName(path));
  return isNamed || Array.isArray(root.modelSpecs?.list) || isBareList(root) ? root : undefined;
}

/** Whether this file is enough to know that the upload comes from LibreChat. */
export function isTellingServerFile(files, path) {
  const root = serverFileOf(files, path);
  if (!root) return false;
  return TELLING.some(key => isObject(root[key])) || misplacedSpecs(root).length > 0;
}

/** What to say when a file called `librechat.yaml` is no YAML at all. */
export function hintOnServerFile(files) {
  const path = files.paths.find(
    one =>
      SERVER_FILE.test(baseName(one)) && !isObject(files.yaml(one)) && files.text(one).trim() !== ''
  );
  return path
    ? say`${path} is not valid YAML, most likely because its indentation is broken. Each level needs two more spaces than the one above it. Correct it, for example with a YAML checker, and import it again.`
    : '';
}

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

/** The name of a variable of the server: short words in capital letters. */
const VARIABLE = /\$\{([A-Z]{1,16}\d{0,2}(?:_[A-Z]{1,16}\d{0,2}|_\d{1,2}){0,7})(?=[}:])/g;

/** The last word of names that `isVariableName` does not know. */
const ENDS_A_NAME =
  /_(BASE|BASEURL|PATH|FOLDER|DIR|MODELS?|PORT|PROXY|VERSION|DEPLOYMENT|INSTANCE|RESOURCE|TENANT|DOMAIN|SUBDOMAIN|ID|SERVER|DB|DATABASE|INDEX|PROJECT|ORG|ORGANIZATION|LOCATION|ZONE|ENV|MODE|LEVEL|TIMEOUT|SENDER|FROM)$|^(PROXY|PORT|DOMAIN|SUBDOMAIN|ID|HOST|REGION)$/;

/** What `${WIKI_TOKEN}` stands for is in no export: LibreChat reads it from its `.env` file. */
function noteVariables(ledger, path, root) {
  const texts = leavesOf(root)
    .map(([, value]) => value)
    .filter(isText);
  const isName = name => isVariableName(name) || ENDS_A_NAME.test(name);
  const all = [
    ...new Set(texts.flatMap(text => [...text.matchAll(VARIABLE)].map(([, name]) => name)))
  ];
  if (all.length === 0) return;
  // A key can stand there by mistake, so only what reads like a name is shown.
  const names = all.filter(isName);
  const others = all.length - names.length;
  if (others > 0) {
    ledger.note({
      file: path,
      what: say`Variables of the LibreChat server without a clear name: ${others}`,
      outcome: 'manual',
      why: say`This report hides them, because a key may stand where the name of a variable belongs. Look for "\${" in the file.`
    });
  }
  if (names.length === 0) return;
  ledger.note({
    file: path,
    what: say`Variables of the LibreChat server`,
    outcome: 'manual',
    why: say`The values of these variables stand in the ".env" file of the server, not in this file: ${listed(names)}. An admin enters those iHub needs, such as keys and addresses, in the provider or the integration.`
  });
}

/** Providers LibreChat knows by itself and that need no more than a key, by the name in the file. */
const BUILT_IN = 'openAI azureOpenAI google anthropic bedrock assistants azureAssistants'.split(
  ' '
);

/** Providers the model menu names and `endpoints` does not set up. */
function noteBuiltInProviders(ledger, path, root) {
  const inFile = new Set(Object.keys(isObject(root.endpoints) ? root.endpoints : {}));
  const named = new Set(
    listOf(root.modelSpecs?.list).map(spec => textOf(isObject(spec) ? spec.preset?.endpoint : ''))
  );
  const missing = BUILT_IN.filter(name => named.has(name) && !inFile.has(name));
  if (missing.length === 0) return;
  ledger.note({
    file: path,
    what: say`Providers the model menu uses without settings here: ${listed(missing)}`,
    outcome: 'manual',
    why: say`This file has no entry for them under "endpoints". Their keys, and often their address and their models, stand in the ".env" file of the server. An admin connects the same providers in iHub.`
  });
}

/** librechat.yaml: addresses of MCP servers, and a list of what else the server offered. */
export function readServerFile(context, path, root) {
  const { ledger, of } = context;
  ledger.addDocument(path, root);
  context.hasServerFile = true;
  noteVariables(ledger, path, root);
  noteBuiltInProviders(ledger, path, root);
  if (isObject(root.mcpServers)) {
    for (const [name, value] of Object.entries(root.mcpServers)) {
      if (isObject(value))
        of.mcp.push({ kind: 'mcp', path, value, at: pointer('mcpServers', name) });
    }
  }
  const misplaced = misplacedSpecs(root);
  const isMisplaced = index => misplaced.some(({ at }) => at === `/modelSpecs/list/${index}`);
  if (misplaced.length > 0) settleMisplaced(context, path, misplaced);
  listOf(root.modelSpecs?.list).forEach((value, index) => {
    if (isObject(value) && !isMisplaced(index))
      context.modelSpecs.push({ path, value, index, root });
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
            // `allowedAddresses` and the like are lists, no providers.
            ...Object.keys(root[key]).filter(
              name => !['custom', 'agents', 'all'].includes(name) && !Array.isArray(root[key][name])
            ),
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

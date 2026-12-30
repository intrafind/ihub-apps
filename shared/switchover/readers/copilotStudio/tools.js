// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { leavesOf, plainText, pointer, segmentsOf } from '../../ledger.js';
import { attempt, isHollow, listed, nameLeftovers } from '../support.js';
import { fate, info } from './agent.js';
import { each, enter, findPath, idOf, isObject, textOf } from './load.js';
import { secretsIn } from './masking.js';
import {
  addressAsWritten,
  loadVariables,
  noteVariables,
  whereIsAddress,
  withVariables
} from './variables.js';
import { baseUrlOf, connectorToOpenApi, operationsOf, parametersOf } from './swagger.js';

/**
 * Tools of an agent (`TaskDialog`) and what they need: custom connectors,
 * connection references, flows and AI Builder prompts.
 *
 * @module shared/switchover/readers/copilotStudio/tools
 */

const MCP_PROTOCOL = 'x-ms-agentic-protocol';
const SECRET_NAME = /secret|password|passwd|api[-_ ]?key|token|authorization/i;

/** `/providers/Microsoft.PowerApps/apis/shared_msnweather` → `msnweather`. */
const productOf = connectorId =>
  plainText(connectorId)
    .split('/')
    .pop()
    .replace(/^shared_/i, '')
    .toLowerCase();

/**
 * Connectors, connection references, flows and prompts of a root, as maps the
 * tools look things up in.
 */
export function loadSurroundings(context, root) {
  Object.assign(root, {
    connectors: new Map(),
    references: new Map(),
    flows: new Map(),
    prompts: new Map(),
    customizations: null
  });
  const path = findPath(root, 'customizations.xml') || findPath(root, 'Other/Customizations.xml');
  const parsed = path && enter(context, path, value => prepareCustomizations(context, value));
  const top = parsed?.ImportExportXml;
  if (isObject(top)) {
    root.customizations = { file: path, value: top };
    for (const [connector, at] of each(
      top.Connectors?.Connector,
      '/ImportExportXml/Connectors/Connector'
    )) {
      const missing = [];
      const file = field => {
        const named = textOf(connector[field]);
        if (!named) return undefined;
        const found = findPath(root, named);
        if (!found) missing.push(named);
        return found;
      };
      const definition = file('openapidefinition');
      const entry = {
        name: textOf(connector.displayname) || textOf(connector.name),
        internal: textOf(connector.name),
        entry: [path, at],
        definition,
        document: definition && enter(context, definition),
        parameters: file('connectionparameters'),
        policies: file('policytemplateinstances'),
        icon: file('iconblob'),
        code: file('customcodeblobcontent'),
        missing,
        used: new Set()
      };
      entry.code ??= scriptOf(root, entry);
      if (entry.parameters) enterParameters(context, entry.parameters);
      if (entry.policies) enter(context, entry.policies);
      root.connectors.set(idOf(connector.connectorid), entry);
    }
    const inTop = '/ImportExportXml/connectionreferences/connectionreference';
    for (const [reference, at] of each(top.connectionreferences?.connectionreference, inTop)) {
      root.references.set(String(reference['@connectionreferencelogicalname']).toLowerCase(), {
        product: productOf(textOf(reference.connectorid)),
        custom: idOf(textOf(reference.customconnectorid?.connectorid)),
        at: [path, at]
      });
    }
    for (const [flow, at] of each(top.Workflows?.Workflow, '/ImportExportXml/Workflows/Workflow')) {
      root.flows.set(idOf(flow['@WorkflowId']), {
        name: flow['@Name'] || '',
        entry: [path, at],
        isOff: textOf(flow.StateCode) === '0',
        file: findPath(root, textOf(flow.JsonFileName) || '?'),
        steps: findPath(root, textOf(flow.XamlFileName) || '?'),
        named: textOf(flow.JsonFileName) || textOf(flow.XamlFileName)
      });
    }
    for (const [model, at] of each(top.AIModels?.AIModel, '/ImportExportXml/AIModels/AIModel')) {
      root.prompts.set(idOf(textOf(model.msdyn_aimodelid)), {
        name: textOf(model.msdyn_name),
        value: model,
        at: [path, at]
      });
    }
  }
  root.variables = loadVariables(context, root);
  // Flow files are named `<Name>-<ID>.json`; the customizations can lack them.
  for (const file of root.paths) {
    const match = /(?:^|\/)([^/]*?)-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/i.exec(
      file
    );
    if (!match || !/(^|\/)workflows\//i.test(file)) continue;
    const id = idOf(match[2]);
    const known = root.flows.get(id);
    if (known) known.file ||= file;
    else root.flows.set(id, { name: match[1], file });
  }
  if (root.workspace) loadFolders(context, root);
  for (const connector of root.connectors.values()) {
    const written = isObject(connector.document) ? addressAsWritten(connector.document) : '';
    Object.assign(connector, withVariables(connector.document, root.variables), { written });
    connector.variables = root.variables;
  }
  for (const file of root.connectionFiles ?? []) {
    const value = context.ledger.has(file) ? context.ledger.valueAt(file) : null;
    for (const [reference] of each(value?.connectionReferences, '/connectionReferences')) {
      const name = reference?.connectionReferenceLogicalName;
      if (name) {
        root.references.set(String(name).toLowerCase(), {
          product: productOf(reference.connectorId),
          custom: ''
        });
      }
    }
  }
}

const GUID_AT_END = /-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** What stands in the folders `connectors/`, `workflows/` and `prompts/` of a workspace. */
function loadFolders(context, root) {
  const inFolder = name => {
    const folders = new Map();
    for (const path of root.paths) {
      const [, folder, item, file] =
        new RegExp(`^((?:[^/]+/)*?${name}/([^/]+)/)([^/]+)$`, 'i').exec(
          path.slice(root.prefix.length)
        ) ?? [];
      if (!folder) continue;
      const entry = folders.get(folder) ?? { item, files: new Map() };
      entry.files.set(file.toLowerCase(), path);
      folders.set(folder, entry);
    }
    return [...folders.values()];
  };
  const metadataOf = files => {
    const file =
      files.get('metadata.yml') ?? files.get('metadata.yaml') ?? files.get('metadata.json');
    const value = file && enter(context, file);
    return { file, value: isObject(value) ? value : {} };
  };

  for (const { item, files } of inFolder('connectors')) {
    const definition = files.get('openapidefinition.json');
    const metadata = metadataOf(files);
    if (!definition && !metadata.file) continue;
    const entry = {
      name: plainText(metadata.value.displayname) || plainText(metadata.value.name) || item,
      internal: plainText(metadata.value.name) || item.replace(GUID_AT_END, ''),
      apiName: productOf(metadata.value.connectorinternalid),
      entry: metadata.file && [metadata.file, ''],
      definition,
      document: definition && enter(context, definition),
      parameters: files.get('connectionparameters.json'),
      policies: files.get('policytemplateinstances.json'),
      icon: [...files].find(([name]) => name.startsWith('iconblob.'))?.[1],
      code: [...files].find(([name]) => /\.csx?$/.test(name))?.[1],
      missing: definition ? [] : [`${item}/openapidefinition.json`],
      used: new Set()
    };
    if (entry.parameters) enterParameters(context, entry.parameters);
    if (entry.policies) enter(context, entry.policies);
    const id = plainText(metadata.value.connectorid) || GUID_AT_END.exec(item)?.[1] || item;
    root.connectors.set(idOf(id), entry);
  }

  for (const { item, files } of inFolder('workflows')) {
    const file = files.get('workflow.json');
    const metadata = metadataOf(files);
    if (!file && !metadata.file) continue;
    const id = plainText(metadata.value.workflowId) || GUID_AT_END.exec(item)?.[1] || item;
    root.flows.set(idOf(id), {
      name: plainText(metadata.value.name) || item,
      entry: metadata.file && [metadata.file, ''],
      isOff: metadata.value.stateCode === 0,
      file
    });
  }

  for (const { item, files } of inFolder('prompts')) {
    const file = files.get('prompt.json');
    const metadata = metadataOf(files);
    const value = file && enter(context, file);
    if (!isObject(value)) continue;
    const id = plainText(metadata.value.aIModelId) || GUID_AT_END.exec(item)?.[1] || item;
    root.prompts.set(idOf(id), {
      name: plainText(metadata.value.name) || plainText(value.name) || item,
      value,
      at: [file, ''],
      metadata: metadata.file,
      isFile: true
    });
  }
}

/** The name a file such as `Connector/new_tickets_script.csx` shares with the others of its connector. */
export const connectorStem = path =>
  path
    .slice(path.lastIndexOf('/') + 1)
    .replace(/(_(script|openapidefinition|connectionparameters))?\.\w+$/i, '')
    .toLowerCase();

/** The ways to sign in to a connector. The file is the list itself, without its name. */
function enterParameters(context, file) {
  enter(context, file);
  context.ledger.nameRoot(file, 'connectionParameters');
}

const scriptOf = (root, { definition, parameters }) =>
  root.paths.find(
    path =>
      /(^|\/)connectors?\/[^/]+\.csx?$/i.test(path) &&
      [definition, parameters].some(file => file && connectorStem(file) === connectorStem(path))
  );

/** Hosts nobody can have: a connector has to name one, also when its code answers by itself. */
const PLACEHOLDER_HOST =
  /^(www\.|api\.)?(example|contoso)(\.\w+)?$|(^|\.)(invalid|test|local|localhost)$|placeholder|^127\./i;

/**
 * Whether the program code of a connector is the MCP server itself, not only
 * something between the agent and a server elsewhere.
 */
function isServerCode(context, { code, document }) {
  if (!code) return false;
  if (/tools\/list|jsonrpc/i.test(context.files.text(code))) return true;
  const [host] = baseUrlOf(document)
    .replace(/^\w+:\/\//, '')
    .split(/[/:]/);
  return (
    PLACEHOLDER_HOST.test(host) ||
    /\b(inside|within|in) (the|this) connector\b/i.test(plainText(document.info?.description))
  );
}

/** The configuration of an AI Builder prompt is JSON inside the XML. */
function prepareCustomizations({ files }, value) {
  for (const [model] of each(value?.ImportExportXml?.AIModels?.AIModel, '')) {
    for (const [configuration] of each(model.AIConfigurations?.AIConfiguration, '')) {
      const text = configuration.msdyn_customconfiguration;
      if (typeof text !== 'string' || !text.startsWith('{')) continue;
      try {
        const parsed = files.parseYaml(text);
        if (isObject(parsed)) configuration.msdyn_customconfiguration = parsed;
      } catch {
        // Not JSON: it stays the text it is.
      }
    }
  }
  return value;
}

/** `new_5Frooms`, `new_rooms` and `new-5frooms` are one name; `5F` is an escaped `_`. */
const plain = text => String(text).toLowerCase().replace(/_/g, '-').replace(/-5f/g, '-');

/**
 * The custom connector a connection stands for, or `null` for one of
 * Microsoft's. A tool names the connection, the connector, or both.
 */
export function connectorOf(root, connectionReference, connectorId = '') {
  const name = plainText(connectionReference);
  const product = productOf(connectorId) || /shared_([\w-]+)/i.exec(name)?.[1].toLowerCase() || '';
  const reference =
    root.references.get(name.toLowerCase()) || (product ? { product, custom: '' } : null);
  if (!reference) return { reference: null, connector: null };
  // The longest name that fits: "tickets" is no "tickets-archive".
  const [named] = [...root.connectors.values()]
    .filter(
      ({ internal }) => internal && `${plain(reference.product)}-`.startsWith(`${plain(internal)}-`)
    )
    .sort((a, b) => b.internal.length - a.internal.length);
  const connector =
    root.connectors.get(reference.custom) ||
    root.connectors.get(idOf(connectorId)) ||
    [...root.connectors.values()].find(({ apiName }) => apiName && apiName === reference.product) ||
    named;
  return { reference, connector: connector || null };
}

const isMcpOperation = ([, , operation]) => Boolean(operation[MCP_PROTOCOL]);

/** The operation of a connector with this ID. */
export function operationIn(connector, operationId) {
  if (!connector || !isObject(connector.document) || !operationId) return undefined;
  return operationsOf(connector.document).find(([, , entry]) => entry.operationId === operationId);
}

/** The operation that is the MCP server. A tool of a newer agent does not name it. */
export function mcpOperationIn(connector, operationId) {
  if (!connector || !isObject(connector.document)) return undefined;
  const all = operationsOf(connector.document).filter(isMcpOperation);
  return all.find(([, , entry]) => entry.operationId === operationId) ?? all[0];
}

/** The product a tool runs on, in words, when its definition is not in the export. */
function describeConnection(reference, connectionReference) {
  if (reference?.product) return say`"${reference.product}"`;
  const match = /shared_([a-z0-9-]+)/i.exec(plainText(connectionReference));
  return match ? `"${match[1]}"` : say`an unknown service`;
}

export const toolName = part => part.data.value.modelDisplayName || part.name || part.schema;

/**
 * One tool. `assistant` is the agent, or the child agent that owns it.
 *
 * @returns {boolean} Whether this kind of tool is known.
 */
export function readTool(context, root, assistant, part) {
  const { value } = part.data;
  const action = isObject(value.action) ? value.action : {};
  const { kind } = action;
  const what = say`Tool "${toolName(part)}"`;
  if (part.off) {
    info(context, assistant, [part.data.file, ''], what, say`Switched off.`);
    return true;
  }
  if (kind === 'InvokeExternalAgentTaskAction' || kind === 'InvokeConnectorTaskAction') {
    const { reference, connector } = connectorOf(root, action.connectionReference);
    const operation = operationIn(
      connector,
      action.operationDetails?.operationId || action.operationId
    );
    if (operation && isMcpOperation(operation)) {
      readMcpTool(context, assistant, part, connector, operation);
      return true;
    }
    if (operation && kind === 'InvokeConnectorTaskAction') {
      readConnectorTool(context, assistant, part, connector, operation);
      return true;
    }
    lose(context, assistant, part, whyNotReached(action, reference, connector));
    return true;
  }
  if (kind === 'InvokeConnectedAgentTaskAction') {
    readConnectedAgent(context, assistant, part, action);
    return true;
  }
  if (kind === 'InvokeAIBuilderModelTaskAction') {
    const prompt = root.prompts.get(idOf(action.aIModelId));
    if (prompt?.key) {
      addHelper(context, assistant, prompt.name, prompt.key, [part.data.file, ''], what);
      return true;
    }
    lose(
      context,
      assistant,
      part,
      say`It ran an AI Builder prompt that is not in this export. Copy the text of the prompt from Copilot Studio.`
    );
    return true;
  }
  if (kind === 'InvokeFlowTaskAction') {
    const flow = root.flows.get(idOf(action.flowId));
    if (flow) flow.owner ||= assistant.key;
    lose(
      context,
      assistant,
      part,
      flow
        ? say`It ran the Power Automate flow "${flow.name}". iHub cannot run flows.`
        : say`It ran a Power Automate flow that is not in this export. iHub cannot run flows.`
    );
    return true;
  }
  const reasons = {
    InvokeSkillTaskAction: say`It called a Bot Framework skill. iHub cannot.`,
    InvokeComputerUsingAgentTaskAction: say`It operated a computer. An iHub app cannot.`,
    InvokeAIPluginTaskAction: say`It called an AI plugin of Microsoft. iHub cannot.`,
    InvokeClientTaskAction: say`It ran in the app the agent was built into. iHub cannot.`
  };
  if (!reasons[kind]) return false;
  lose(context, assistant, part, reasons[kind]);
  return true;
}

function lose(context, assistant, part, why) {
  const { value } = part.data;
  fate(context, assistant, [part.data.file, ''], say`Tool "${toolName(part)}"`, 'lost', why, {
    secret: secretsIn(value)
  });
}

export function whyNotReached(action, reference, connector) {
  const product = describeConnection(reference, action.connectionReference);
  if (connector && action.operationDetails?.kind === 'ActivityProtocolMetadata') {
    return say`It talked to another agent through the custom connector "${connector.name}". An iHub app cannot do this.`;
  }
  if (connector && isObject(connector.document)) {
    return say`It used the custom connector "${connector.name}", but the description of this connector does not hold the action the tool names.`;
  }
  if (connector) {
    return say`It used the custom connector "${connector.name}", but the export holds no usable description of it.`;
  }
  // Names of custom connectors hold an escaped `_`, those of Microsoft never do.
  if (/[-_]5f/i.test(reference?.product ?? '')) {
    return say`It used the custom connector ${product}, which is not in this export. Export the solution that holds it as well.`;
  }
  const mcp = action.operationDetails?.kind === 'ModelContextProtocolMetadata';
  if (mcp) {
    return say`It used the MCP server ${product} of a Microsoft connector. The export does not hold its address. If you know it, add the server in iHub under Integrations.`;
  }
  const operation = plainText(action.operationId || action.operationDetails?.operationId);
  return say`It used the Microsoft connector ${product}${operation ? ` (${operation})` : ''}. Such a connector runs only inside Power Platform. Look for an iHub integration for this service.`;
}

export function addHelper(context, assistant, name, key, [file, at], what) {
  const index = assistant.helpers.length;
  assistant.helpers.push({ name, key });
  context.ledger.claim(file, at, {
    assistant: assistant.key,
    slot: `helper:${index}`,
    what,
    reference: true
  });
}

function readConnectedAgent(context, assistant, part, action) {
  const key = context.agentKeys.get(String(action.botSchemaName));
  addHelper(
    context,
    assistant,
    toolName(part),
    key,
    [part.data.file, ''],
    say`Other agent "${toolName(part)}"`
  );
}

/** What every tool can have beside its action. */
function readToolExtras(context, assistant, part, what) {
  const { file, value } = part.data;
  const place = path => [file, path];
  if (isObject(value.confirmation)) {
    fate(
      context,
      assistant,
      place('/confirmation'),
      say`${what}: asks before it runs`,
      'manual',
      say`Set the approval of this tool to "always" in the integration.`
    );
  }
  fate(
    context,
    assistant,
    place('/response'),
    say`${what}: fixed answer`,
    'lost',
    say`Copilot Studio wrote the answer after this tool from a template. In iHub the model writes it.`
  );
  if ('triggerCondition' in value) {
    fate(
      context,
      assistant,
      place('/triggerCondition'),
      say`${what}: when it may run`,
      'changed',
      value.triggerCondition === false
        ? say`It ran only when the instructions or a topic called it by name. In iHub the model may use it whenever it fits.`
        : say`It ran only under a condition. In iHub the model may use it whenever it fits.`
    );
  }
  for (const key of ['outputs', 'outputMode']) {
    fate(
      context,
      assistant,
      place(`/${key}`),
      say`${what}: which parts of the result count`,
      'changed',
      say`In iHub the model gets the whole result.`
    );
  }
  const mode = value.action?.connectionProperties?.mode;
  fate(
    context,
    assistant,
    place('/action/connectionProperties/mode'),
    say`${what}: whose rights it uses`,
    'manual',
    mode === 'Invoker'
      ? say`Each person used it with their own sign-in. In iHub, set this up again when you connect the integration.`
      : say`Everyone used it with the sign-in of the maker of the agent. In iHub, connect it with an account that everyone may share.`
  );
  for (const key of ['name', 'usageDescription', 'kind']) {
    info(
      context,
      assistant,
      place(`/action/connectionProperties/${key}`),
      say`Name of the connection`
    );
  }
  for (const path of ['/kind', '/action/kind', '/action/operationDetails/kind']) {
    info(context, assistant, place(path), say`Kind of record`);
  }
}

// ---------------------------------------------------------------------------
// MCP servers

/** Where the tools of newer agents say what they run on. */
const NEW_FIELDS = ['/displayName', '/connectorId', '/connectionReference', '/operationId'];

/** @returns {boolean} Whether there is an integration for it now. */
export function readMcpTool(context, assistant, part, connector, [path, method, operation]) {
  const { ledger } = context;
  const { file, value } = part.data;
  const { document, definition } = connector;
  const what = say`MCP server "${toolName(part)}"`;
  const isCode = isServerCode(context, connector);
  if (isCode || connector.isOpen) {
    connector.isServer = isCode;
    const why = !isCode
      ? joined([
          whereIsAddress(connector, connector.variables),
          say`So there is no integration for it yet. Add the server under Admin → Integrations once you know its address.`
        ])
      : say`This MCP server is program code inside the connector "${connector.name}". The code runs only in Power Platform, and the address in the connector (${baseUrlOf(document) || say`none`}) may lead nowhere. So there is no integration for it. Ask the people who wrote the code to offer it as an MCP server that iHub can reach, then add that under Admin → Integrations.`;
    fate(context, assistant, [file, ''], what, 'lost', why);
    for (const own of [definition, connector.parameters]) {
      if (!own) continue;
      const name = say`Connector "${connector.name}"`;
      // An admin who adds the server by hand needs its path. The ledger knows the
      // names of the ways to sign in, also in the file with the parameters.
      const secret = own === definition ? secretsIn(context.ledger.valueAt(own)) : false;
      fate(context, assistant, [own, ''], name, 'lost', why, { secret });
    }
    readConnectorRest(context, assistant, connector, what, isCode ? 'none' : 'said');
    return false;
  }
  const index = assistant.mcpServers.length;
  const slot = `mcp:${index}`;
  const auth = connectorAuth(connector, context);
  assistant.mcpServers.push({
    name: toolName(part),
    url: `${baseUrlOf(document)}${path}`,
    auth,
    ...(/^mcp-sse/.test(operation[MCP_PROTOCOL]) && { transport: 'sse' })
  });
  const claim = (from, at) =>
    ledger.claim(from, at, { assistant: assistant.key, slot, what, reference: true });

  readToolExtras(context, assistant, part, what);
  const details = value.action?.operationDetails;
  if (details?.tools?.kind === 'UseSpecificTools') {
    fate(
      context,
      assistant,
      [file, '/action/operationDetails/tools'],
      say`${what}: chosen tools only`,
      'manual',
      say`The agent used only: ${[details.tools.tools].flat().filter(Boolean).join(', ') || say`none`}. Pick the same ones in iHub.`
    );
  } else {
    info(
      context,
      assistant,
      [file, '/action/operationDetails/tools'],
      say`Uses all tools of the server`
    );
  }
  for (const key of ['knownTools', 'toolsLastRefreshedAt', 'dynamicInputSchema']) {
    info(
      context,
      assistant,
      [file, `/action/operationDetails/${key}`],
      say`${what}: its tools as last seen`,
      say`iHub asks the server for them.`
    );
  }
  for (const at of ['/modelDescription', '/description']) {
    fate(
      context,
      assistant,
      [file, at],
      say`${what}: when to use it`,
      'lost',
      say`iHub shows the model the descriptions of the single tools of the server, not one for the server. Add the hint to the instructions if the model needs it.`
    );
  }
  claim(file, '/modelDisplayName');
  claim(file, '/action/connectionReference');
  claim(file, '/action/operationDetails/operationId');
  for (const at of NEW_FIELDS) claim(file, at);
  claim(file, '/action/operationId');

  const operationAt = `/paths${pointer(path, method)}`;
  for (const at of [
    '/host',
    '/basePath',
    '/schemes',
    '/servers',
    `${operationAt}/${MCP_PROTOCOL}`
  ]) {
    claim(definition, at);
  }
  for (const at of [
    ...['/swagger', '/openapi', '/info'],
    ...['summary', 'description', 'operationId', 'responses'].map(key => `${operationAt}/${key}`)
  ]) {
    info(context, assistant, [definition, at], say`${what}: technical description`);
  }
  if (!/^mcp-(streamable|sse)/.test(operation[MCP_PROTOCOL])) {
    ledger.note({
      assistant: assistant.key,
      what: say`${what}: way of connecting`,
      outcome: 'manual',
      file: definition,
      why: say`The server speaks ${operation[MCP_PROTOCOL]}. iHub tries "streamable HTTP"; change the transport of the integration if it does not connect.`
    });
  }
  readConnectorSignIn(context, assistant, connector, null, what);
  readConnectorRest(context, assistant, connector, what);
  return true;
}

// ---------------------------------------------------------------------------
// Custom connectors: every tool is one operation of the connector's API

export function readConnectorTool(
  context,
  assistant,
  part,
  connector,
  [path, method, operation],
  { asks = isObject(part.data.value.confirmation) } = {}
) {
  const { ledger } = context;
  const { file, value } = part.data;
  let entry = assistant.connectorActions.find(item => item.connector === connector);
  if (!entry) {
    entry = { connector, index: assistant.actions.length, tools: [] };
    assistant.connectorActions.push(entry);
    assistant.actions.push({ name: connector.name, openapi: null, auth: { type: 'unknown' } });
  }
  connector.used.add(operation.operationId);
  const tool = {
    operationId: operation.operationId,
    path,
    method,
    // The export chooses the names, `__proto__` among them.
    fixed: Object.create(null),
    hints: Object.create(null),
    asks
  };
  entry.tools.push(tool);
  const what = say`Tool "${toolName(part)}"`;
  const claim = at =>
    ledger.claim(file, at, {
      assistant: assistant.key,
      slot: `action:${entry.index}`,
      what,
      reference: true
    });

  readToolExtras(context, assistant, part, what);
  tool.description = value.modelDescription || value.description || part.description;
  claim('/modelDisplayName');
  claim('/modelDescription');
  claim('/description');
  for (const at of NEW_FIELDS) claim(at);
  claim('/action/connectionReference');
  claim('/action/operationId');
  for (const key of ['dynamicInputSchema', 'dynamicOutputSchema', 'aIPluginOperationExportKey']) {
    info(context, assistant, [file, `/action/${key}`], say`${what}: technical description`);
  }

  const known = new Set(inputsOf(connector.document, operation, connector.document.paths[path]));
  each(value.inputs, '/inputs').forEach(([input, at]) => {
    const name = input?.propertyName;
    if (!name) return;
    const settle = (outcome, why, more) =>
      fate(context, assistant, [file, at], say`${what}, input "${name}"`, outcome, why, more);
    if (input.kind === 'ManualTaskInput') {
      const text = typeof input.value === 'string' ? input.value : JSON.stringify(input.value);
      if (SECRET_NAME.test(name)) {
        settle(
          'manual',
          say`This input had a fixed value that looks like a secret. Enter it as the sign-in of the integration.`,
          { secret: true }
        );
      } else if (String(text).startsWith('=')) {
        settle(
          'lost',
          say`Copilot Studio worked this value out with a formula. In iHub the model fills it in.`
        );
      } else if (known.has(name)) {
        tool.fixed[name] = input.value;
        claim(at);
      } else {
        settle(
          'manual',
          say`This input had a fixed value. In iHub the model fills it in; add the value to the instructions.`
        );
      }
      return;
    }
    if (input.kind === 'AutomaticTaskInput') {
      if (input.description && known.has(name)) {
        tool.hints[name] = input.description;
        claim(`${at}/description`);
      }
      claim(`${at}/propertyName`);
      claim(`${at}/kind`);
      settle(
        'lost',
        say`How the agent asked for a missing value. In iHub the model asks in its own words.`
      );
    }
  });
}

/** Names of the inputs of an operation that iHub shows to the model one by one. */
function inputsOf(document, operation, item) {
  const parameters = [...parametersOf(item), ...parametersOf(operation)];
  const body =
    parameters.find(parameter => parameter?.in === 'body')?.schema ||
    operation.requestBody?.content?.['application/json']?.schema;
  return [
    ...parameters.filter(parameter => parameter?.in !== 'body').map(parameter => parameter?.name),
    ...Object.keys(body?.properties || {})
  ].filter(Boolean);
}

/** After all tools are read: one API description per connector, cut to what the agent used. */
export function finishConnectors(context, assistant) {
  for (const action of [...assistant.connectorActions]) {
    const { connector } = action;
    const what = say`Connector "${connector.name}"`;
    const places = [connector.definition, connector.parameters]
      .filter(Boolean)
      .map(file => [file, '']);
    const done = attempt(context, { places, what, assistant: assistant.key }, () => {
      finishConnector(context, assistant, action);
      return true;
    });
    // Without a description there is no integration, and its line says so.
    if (!done) {
      connector.taken = true;
      assistant.actions[action.index].openapi = null;
    }
  }
}

function finishConnector(context, assistant, { connector, index, tools }) {
  const { ledger } = context;
  const slot = `action:${index}`;
  const what = say`Connector "${connector.name}"`;
  const wanted = new Set(tools.map(tool => tool.operationId));
  const { document, unusable } = connectorToOpenApi(connector.document, wanted);
  for (const tool of tools) applyTool(document, tool);
  assistant.actions[index].openapi = document;
  assistant.actions[index].auth = connectorAuth(connector, context);
  assistant.actions[index].asksFirst = tools.some(tool => tool.asks);
  for (const operationId of unusable) {
    ledger.note({
      assistant: assistant.key,
      what: say`${what}: ${operationId}`,
      file: connector.definition,
      why: say`This operation sends a form or a file. An iHub integration sends JSON only.`
    });
  }

  for (const [path, method, operation] of operationsOf(connector.document)) {
    if (connector.used.has(operation.operationId)) continue;
    info(
      context,
      null,
      [connector.definition, `/paths${pointer(path, method)}`],
      say`${what}: operations no agent used`,
      say`Left out, so that the app can do no more than the agent.`
    );
  }
  const kept = wanted.size === 1 ? say`the one operation` : say`the ${wanted.size} operations`;
  assistant.actions[index].why = connector.document.openapi
    ? say`Cut to ${kept} the agent used.`
    : say`Rewritten as OpenAPI 3, the form iHub reads, with ${kept} the agent used.`;
  readConnectorSignIn(context, assistant, connector, slot, what);
  ledger.claim(connector.definition, '', {
    assistant: assistant.key,
    slot,
    what,
    reference: true
  });
  readConnectorRest(context, assistant, connector, what);
}

/** The description, hints and fixed values of a tool, written into its operation. */
function applyTool(document, tool) {
  const item = Object.hasOwn(document.paths, tool.path) && document.paths[tool.path];
  const operation = item && item[tool.method];
  if (!operation) return;
  if (tool.description) operation.description = tool.description;
  const body = operation.requestBody?.content?.['application/json'];
  const patch = (name, change) => {
    const parameter = parametersOf(operation).find(item => item.name === name);
    if (parameter) {
      if (!isObject(parameter.schema)) parameter.schema = {};
      change(parameter.schema, parameter);
    } else {
      const fields = body?.schema?.properties;
      if (isObject(fields) && Object.hasOwn(fields, name) && isObject(fields[name])) {
        change(fields[name]);
      }
    }
  };
  for (const [name, hint] of Object.entries(tool.hints)) {
    patch(name, (schema, parameter) => {
      (parameter || schema).description = hint;
    });
  }
  for (const [name, value] of Object.entries(tool.fixed)) {
    patch(name, schema => {
      const typed = /^(integer|number)$/.test(schema.type) && value !== '' ? Number(value) : value;
      schema.default = typed;
      schema.enum = [typed];
    });
  }
}

/** How a connector signs in, from its API description and its connection parameters. */
function connectorAuth({ document, parameters }, { ledger }) {
  const schemes = document.securityDefinitions || document.components?.securitySchemes;
  const [scheme] = Object.values(isObject(schemes) ? schemes : {});
  if (scheme?.type === 'apiKey' && (scheme.in === 'header' || scheme.in === 'query')) {
    return { type: scheme.in, header: scheme.name };
  }
  if (scheme?.type === 'basic') return { type: 'basic' };
  if (scheme?.type === 'http' && /^(basic|bearer)$/i.test(scheme.scheme)) {
    return { type: String(scheme.scheme).toLowerCase() };
  }
  if (scheme?.type === 'oauth2' || scheme?.type === 'openIdConnect') return { type: 'oauth-user' };
  const fields = parameters ? ledger.valueAt(parameters) : null;
  const kinds = Object.entries(isObject(fields) ? fields : {});
  if (kinds.some(([, field]) => /^oauth/i.test(field?.type || ''))) return { type: 'oauth-user' };
  const names = kinds.map(([name]) => name.toLowerCase());
  if (names.includes('username') && names.includes('password')) return { type: 'basic' };
  if (kinds.some(([, field]) => /^secure/i.test(field?.type || ''))) return { type: 'unknown' };
  return { type: scheme ? 'unknown' : 'none' };
}

/** Addresses, scopes and IDs of a sign-in with OAuth, wherever a connector keeps them. */
function oauthSettings(values) {
  const known =
    /^(authorizationUrl|tokenUrl|refreshUrl|openIdConnectUrl|scopes?|clientId|identityProvider|redirectUrl|redirectMode|resourceUri|tenantId)$/i;
  const found = values.flatMap(value =>
    leavesOf(value ?? null).flatMap(([below, leaf]) => {
      const keys = below.split('/').slice(1);
      const at = keys.findIndex(key => known.test(key));
      // In `scopes` of OpenAPI the keys are what counts, the values only describe them.
      const isName = at >= 0 && /^scopes?$/i.test(keys[at]) && !/^\d*$/.test(keys[at + 1] ?? '');
      const text = isName ? keys[at + 1].replace(/~1/g, '/').replace(/~0/g, '~') : plainText(leaf);
      return at >= 0 && text !== '' ? [`${keys[at]}: ${text}`] : [];
    })
  );
  return [...new Set(found)];
}

/** Which values of a file of a connector are hidden. The parameters are a list without its name. */
const secretsOf = ({ ledger }, connector, file) =>
  secretsIn(ledger.valueAt(file), file === connector.parameters ? 'connectionParameters' : '');

function readConnectorSignIn(context, assistant, connector, slot, what) {
  const { ledger } = context;
  const places = [
    [connector.definition, '/securityDefinitions'],
    [connector.definition, '/security'],
    [connector.definition, '/components/securitySchemes'],
    ...(connector.parameters ? [[connector.parameters, '']] : [])
  ];
  const settings = oauthSettings(places.map(([file, at]) => ledger.valueAt(file, at)));
  if (settings.length > 0) {
    ledger.note({
      assistant: assistant?.key ?? null,
      what: say`Sign-in of ${connector.name}: OAuth settings`,
      outcome: 'manual',
      file: connector.definition,
      why: say`Whoever connects this service needs them again: ${listed(settings)}. The client secret is in no export.`
    });
  }
  if (connector.signedIn && slot && connectorAuth(connector, context).type !== 'none') {
    ledger.note({
      assistant: assistant.key,
      what: say`Sign-in of ${connector.name}`,
      outcome: 'manual',
      file: connector.definition,
      why: say`The export uses this connector more than once. Each integration has a connection of its own, so an administrator enters the sign-in for this one too.`
    });
  }
  connector.signedIn = true;
  for (const [file, at] of places) {
    const value = ledger.valueAt(file, at);
    if (value === undefined || value === null || Object.keys(value).length === 0) continue;
    if (slot) {
      ledger.claim(file, at, {
        assistant: assistant.key,
        slot: `${slot}:auth`,
        what: say`Sign-in of ${connector.name}`,
        reference: true
      });
    } else {
      fate(
        context,
        assistant,
        [file, at],
        say`${what}: sign-in`,
        'manual',
        say`The server asks for a sign-in. Exports never hold it, so an administrator has to enter it when connecting the server.`,
        { secret: secretsOf(context, connector, file) }
      );
    }
  }
}

/** `integration`: `made`, `none`, or `said` when a line says already where its address stands. */
function readConnectorRest(context, assistant, connector, what, integration = 'made') {
  connector.taken = true;
  connector.owner ||= assistant;
  if (connector.definition)
    noteVariables(context, assistant, connector, connector.variables, what, integration);
  const { ledger } = context;
  if (connector.policies) {
    fate(
      context,
      assistant,
      [connector.policies, ''],
      say`${what}: rules that change its requests`,
      'lost',
      say`The connector rewrote requests, for example their address or a header. iHub sends them as described; check whether the tool still works.`,
      { secret: secretsIn(ledger.valueAt(connector.policies)) }
    );
  }
  if (connector.missing.length > 0) {
    ledger.note({
      assistant: assistant?.key ?? null,
      what: say`${what}: missing files`,
      file: connector.entry?.[0] ?? '',
      why: say`The export names these files of the connector, but they are not in it: ${listed(connector.missing)}. Export the connector again if you need them.`
    });
  }
  if (connector.icon && !ledger.has(connector.icon)) {
    ledger.addFile(connector.icon, context.files.bytes(connector.icon));
    info(context, assistant, [connector.icon, ''], say`${what}: picture`);
  }
  for (const key of connector.definition ? ['consumes', 'produces'] : []) {
    info(
      context,
      assistant,
      [connector.definition, `/${key}`],
      say`Connector "${connector.name}": formats of its data`,
      say`iHub sends and reads JSON.`
    );
  }
  if (connector.entry) {
    info(context, assistant, connector.entry, say`${what}: entry in the solution`);
  }
}

/** The first part of an agent that names a connector or one of its connections. */
function userOf(context, root, connector) {
  const names = [plain(connector.internal)];
  for (const [name] of root.references) {
    if (connectorOf(root, name).connector === connector) names.push(plain(name));
  }
  return root.components.find(part => {
    if (!part.source || part.off) return false;
    const text = plain(context.files.text(part.source));
    return names.some(name => name && text.includes(name));
  });
}

/** Connectors no tool took: the API is there, but no agent used it in a way iHub can take over. */
export function settleUnusedConnectors(context, root) {
  for (const connector of root.connectors.values()) {
    if (connector.taken) continue;
    const what = say`Connector "${connector.name}"`;
    const files = [connector.definition, connector.parameters].filter(Boolean);
    attempt(context, { places: files.map(file => [file, '']), what }, () =>
      settleUnusedConnector(context, root, connector, what)
    );
  }
}

function settleUnusedConnector(context, root, connector, what) {
  const user = userOf(context, root, connector);
  const assistant = user?.assistant ?? null;
  const why = user
    ? say`"${user.name || user.schema}" uses it, but not in a way this importer can take over. It is not moved. If the app needs the service, add an integration under Admin → Integrations.`
    : say`No agent of this export uses it as a tool; a topic or a flow may. It is not moved.`;
  for (const file of [connector.definition, connector.parameters]) {
    if (!file) continue;
    fate(context, assistant, [file, ''], what, 'lost', why, {
      secret: secretsOf(context, connector, file)
    });
  }
  readConnectorRest(context, assistant, connector, what, 'none');
}

// ---------------------------------------------------------------------------
// Flows and AI Builder prompts

export function readFlows(context, root) {
  for (const flow of root.flows.values()) {
    const what = say`Flow "${flow.name}"`;
    const places = [flow.file, flow.steps].filter(Boolean).map(file => [file, '']);
    attempt(context, { places, what, assistant: flow.owner ?? null }, () =>
      readFlow(context, flow, what)
    );
  }
}

function readFlow(context, flow, what) {
  const { files, ledger } = context;
  const assistant = flow.owner ? { key: flow.owner } : null;
  const state = flow.isOff
    ? say`It was switched off when the agent was exported.`
    : say`It keeps running in Power Automate as long as you have that.`;
  if (flow.file && !ledger.has(flow.file)) {
    const value = enter(context, flow.file);
    const definition = value?.properties?.definition ?? value?.definition;
    const steps = Object.keys(definition?.actions || {}).map(name => name.replace(/_/g, ' '));
    const shown = steps.slice(0, 4).join(', ');
    const why = say`A Power Automate flow${steps.length > 0 ? ` (${shown}${steps.length > 4 ? ', …' : ''})` : ''}. iHub cannot run it. ${state}`;
    fate(context, assistant, [flow.file, ''], what, 'lost', why, { secret: secretsIn(value) });
  }
  if (flow.steps && !ledger.has(flow.steps)) {
    ledger.addFile(flow.steps, files.bytes(flow.steps));
    const why = say`An older workflow of Dataverse. iHub cannot run it. ${flow.isOff ? state : say`It keeps running in Power Platform as long as you have that.`}`;
    fate(context, assistant, [flow.steps, ''], what, 'lost', why);
  }
  if (!flow.file && !flow.steps) {
    ledger.note({
      assistant: assistant?.key ?? null,
      what,
      file: flow.entry?.[0],
      why: flow.named
        ? say`The solution names the file ${flow.named} of this workflow, but it is not in the ZIP. iHub cannot run it in any case.`
        : say`The solution names this workflow but does not hold it in a form this importer reads. iHub cannot run it.`
    });
  }
  if (flow.entry) info(context, assistant, flow.entry, say`${what}: entry in the solution`);
}

/** The same rule as `toIhub` has for the names of input fields. */
const fieldName = (text, index) =>
  String(text)
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^[^A-Za-z_]+/, '') || `field_${index + 1}`;

/** Fields of a model and its versions that say nothing about what the prompt does. */
const AI_BUILDER_FACTS =
  /^(msdyn_(\w+id|name|(major|minor)iterationnumber|modelrundataspecification|modeldata|type|templateversion|trainedmodelaiconfigurationpareid)|statecode|statuscode|iscustomizable|@.*)$/i;

/** Every AI Builder prompt becomes an assistant: a form with its inputs, and its text. */
export function readPrompts(context, root, newAssistant) {
  for (const [id, prompt] of root.prompts) {
    const what = say`Prompt "${prompt.name}"`;
    attempt(context, { places: [prompt.at], what }, () =>
      prompt.isFile
        ? readPromptFile(context, id, prompt, newAssistant)
        : readPromptEntry(context, id, prompt, newAssistant)
    );
  }
}

/** A prompt of a workspace: `prompt.json`, with `{{input}}` in its text. */
function readPromptFile(context, id, prompt, newAssistant) {
  const { ledger } = context;
  const { value } = prompt;
  const [file] = prompt.at;
  const assistant = newAssistant(`prompt/${id}`, {
    name: prompt.name,
    description: 'A prompt of AI Builder'
  });
  prompt.key = assistant.key;
  nameLeftovers(ledger, file, '', assistant);
  const pieces = plainText(value.instruction)
    .split(/(\{\{[^{}]+\}\})/)
    .map(text => {
      const [, name] = /^\{\{([^{}]+)\}\}$/.exec(text) ?? [];
      return name ? { type: 'inputVariable', id: name.trim() } : { type: 'literal', text };
    });
  readPrompt(context, assistant, file, {
    pieces,
    textAt: '/instruction',
    inputs: each(value.inputs, '/inputs'),
    model: value.model,
    modelAt: '/model',
    parameters: value.modelParameters,
    parametersAt: '/modelParameters',
    output: value.output,
    outputAt: '/output',
    data: '/data'
  });
  ledger.claim(file, '/name', { assistant: assistant.key, slot: 'name', what: say`Name` });
  info(context, assistant, [file, '/version'], say`Version of the format`);
  if (prompt.metadata) {
    info(context, assistant, [prompt.metadata, ''], say`Bookkeeping of AI Builder`);
  }
  settlePromptRest(context, assistant, file, '', value);
}

const PROMPT_PARTS = {
  formulas: [
    say`Formulas of the prompt`,
    say`The prompt worked these values out with Power Fx. iHub has no such formulas. Write what they meant into the instructions.`
  ],
  settings: [
    say`Limits of the prompt`,
    say`They say, for example, how many rows of a table the prompt read. iHub has no counterpart.`
  ]
};

/** What a prompt holds beside its text, inputs and model: one line for each kind of thing. */
function settlePromptRest(context, assistant, file, at, configuration) {
  for (const [key, value] of Object.entries(isObject(configuration) ? configuration : {})) {
    if (isHollow(value)) continue;
    const place = [file, at + pointer(key)];
    const secret = secretsIn(context.ledger.valueAt(file));
    if (Object.hasOwn(PROMPT_PARTS, key)) {
      const [what, why] = PROMPT_PARTS[key];
      fate(context, assistant, place, what, 'lost', why, { secret });
      continue;
    }
    const entry = /example/i.test(key)
      ? fate(context, assistant, place, say`Examples of the prompt`, 'lost', EXAMPLES, { secret })
      : fate(
          context,
          assistant,
          place,
          say`Setting "${key}" of the prompt`,
          'lost',
          say`This importer does not know this part of the export.`,
          { secret }
        );
    if (entry && entry.why !== EXAMPLES) entry.unknown = true;
  }
}

const EXAMPLES = say`They showed the model what a good answer looks like. Add them to the instructions of the app if they still matter.`;

function readPromptEntry(context, id, prompt, newAssistant) {
  const [file, at] = prompt.at;
  const configurations = each(
    prompt.value.AIConfigurations?.AIConfiguration,
    `${at}/AIConfigurations/AIConfiguration`
  );
  const active = idOf(textOf(prompt.value.msdyn_activerunconfigurationid));
  const withText = configurations.filter(([entry]) =>
    Array.isArray(entry.msdyn_customconfiguration?.prompt)
  );
  const chosen =
    withText.find(([entry]) => idOf(textOf(entry.msdyn_aiconfigurationid)) === active) ||
    withText[0];
  if (!chosen) {
    fate(
      context,
      null,
      prompt.at,
      say`AI model "${prompt.name}"`,
      'lost',
      say`A model of AI Builder that is not a prompt. iHub cannot run it.`
    );
    return;
  }
  const assistant = newAssistant(`prompt/${id}`, {
    name: prompt.name,
    description: 'A prompt of AI Builder'
  });
  prompt.key = assistant.key;
  nameLeftovers(context.ledger, file, at, assistant);
  const inAt = `${chosen[1]}/msdyn_customconfiguration`;
  const configuration = chosen[0].msdyn_customconfiguration;
  readPrompt(context, assistant, file, {
    pieces: configuration.prompt,
    textAt: `${inAt}/prompt`,
    inputs: each(configuration.definitions?.inputs, `${inAt}/definitions/inputs`),
    model: configuration.modelParameters?.modelType,
    modelAt: `${inAt}/modelParameters/modelType`,
    parameters: configuration.modelParameters,
    parametersAt: `${inAt}/modelParameters`,
    output: configuration.definitions?.output,
    outputAt: `${inAt}/definitions/output`,
    data: `${inAt}/definitions/data`
  });
  info(context, assistant, [file, `${inAt}/version`], say`Version of the format`);
  settlePromptRest(context, assistant, file, `${inAt}/definitions`, configuration.definitions);
  settlePromptRest(context, assistant, file, inAt, configuration);
  context.ledger.claim(file, `${at}/msdyn_name`, {
    assistant: assistant.key,
    slot: 'name',
    what: say`Name`
  });
  for (const [, configurationAt] of configurations) {
    if (configurationAt === chosen[1]) continue;
    info(
      context,
      assistant,
      [file, configurationAt],
      say`Other version of the prompt`,
      say`It was not in use.`
    );
  }
  for (const key of Object.keys(chosen[0])) {
    if (key === 'msdyn_customconfiguration' || !AI_BUILDER_FACTS.test(key)) continue;
    info(context, assistant, [file, `${chosen[1]}${pointer(key)}`], say`Bookkeeping of AI Builder`);
  }
  for (const key of Object.keys(prompt.value)) {
    if (!AI_BUILDER_FACTS.test(key)) continue;
    info(context, assistant, [file, `${at}${pointer(key)}`], say`Bookkeeping of AI Builder`);
  }
}

/** What a piece of a prompt points at, such as a table and a column: `table: rooms, column: name`. */
const wordsIn = piece =>
  leavesOf(isObject(piece) ? piece : {})
    .filter(([at, value]) => at !== '/type' && at !== '/id' && plainText(value).trim() !== '')
    .slice(0, 10)
    .map(([at, value]) => `${segmentsOf(at).at(-1)}: ${plainText(value).slice(0, 80)}`)
    .join(', ');

/** The text, inputs, model and form of answer of a prompt, wherever its format keeps them. */
function readPrompt(context, assistant, file, prompt) {
  const { ledger } = context;
  const { inputs } = prompt;
  const names = new Map();
  inputs.forEach(([input], index) => {
    let name = fieldName(input?.id ?? input?.text, index);
    while ([...names.values()].includes(name)) name += '_2';
    names.set(input?.id, name);
  });
  const missing = [];
  const text = prompt.pieces
    .map(piece => {
      if (piece?.type === 'literal') return piece.text ?? '';
      if (piece?.type === 'inputVariable' && names.has(piece.id))
        return `{{${names.get(piece.id)}}}`;
      missing.push([piece?.type || say`unknown`, wordsIn(piece)]);
      return '';
    })
    .join('');
  assistant.instructions = text;
  const whole = ledger.valueAt(file, prompt.textAt);
  if (typeof whole === 'string' && whole !== text) {
    assistant.rewritten = say`The inputs in this text have the names iHub allows. All other text moved word for word.`;
  }
  ledger.claim(file, prompt.textAt, {
    assistant: assistant.key,
    slot: 'instructions',
    what: say`Text of the prompt`,
    expect: text
  });
  for (const [type, holds] of missing) {
    ledger.note({
      assistant: assistant.key,
      what: say`Piece of the prompt (${type})`,
      file,
      why: holds
        ? say`The prompt held a piece that is neither text nor an input. It is missing in iHub: ${holds}.`
        : say`The prompt held a piece that is neither text nor an input. It is missing in iHub.`
    });
  }

  assistant.variables = inputs.map(([input], index) => ({
    name: names.get(input?.id) || `field_${index + 1}`,
    label: input?.text || input?.id,
    type: 'string',
    required: true,
    why: say`An input of the prompt. Now a field that people fill in when they start the app.`
  }));
  assistant.startsWithForm = inputs.length > 0;
  inputs.forEach(([input, inputAt], index) => {
    for (const key of ['id', 'text']) {
      ledger.claim(file, `${inputAt}/${key}`, {
        assistant: assistant.key,
        slot: `variable:${index}`,
        what: say`Input "${input?.text || input?.id}"`,
        reference: true
      });
    }
    info(context, assistant, [file, `${inputAt}/quickTestValue`], say`Value used for testing`);
    if (input?.type === 'text')
      info(context, assistant, [file, `${inputAt}/type`], say`Kind of input`);
    else {
      fate(
        context,
        assistant,
        [file, `${inputAt}/type`],
        say`Input "${input?.text || input?.id}" of type ${input?.type}`,
        'lost',
        say`The field in iHub takes text. Attach files and pictures to the chat instead.`
      );
    }
  });

  if (typeof prompt.model === 'string') {
    assistant.model = prompt.model;
    ledger.claim(file, prompt.modelAt, {
      assistant: assistant.key,
      slot: 'model',
      what: say`Model`,
      reference: true
    });
  }
  const temperature = prompt.parameters?.gptParameters?.temperature;
  if (typeof temperature === 'number') {
    assistant.temperature = temperature;
    ledger.claim(file, `${prompt.parametersAt}/gptParameters/temperature`, {
      assistant: assistant.key,
      slot: 'temperature',
      what: say`Temperature`,
      reference: true
    });
  }
  const { output, outputAt } = prompt;
  const formats = [output?.formats].flat().filter(Boolean);
  if (formats.every(format => format === 'text')) {
    info(context, assistant, [file, `${outputAt}/formats`], say`Answers with text`);
  } else {
    fate(
      context,
      assistant,
      [file, `${outputAt}/formats`],
      say`Form of the answer: ${formats.map(format => plainText(format)).join(', ')}`,
      'manual',
      say`The prompt answered in a fixed form. Set the output format of the app in iHub.`
    );
  }
  for (const key of Object.keys(isObject(output) ? output : {})) {
    if (!/example/i.test(key)) continue;
    const place = [file, outputAt + pointer(key)];
    fate(context, assistant, place, say`Examples of the prompt`, 'lost', EXAMPLES);
  }
  fate(
    context,
    assistant,
    [file, outputAt],
    say`Fields of the answer`,
    'manual',
    say`The answers of the prompt had these fields. Set the output format of the app in iHub.`
  );
  fate(
    context,
    assistant,
    [file, prompt.data],
    say`Tables the prompt read from`,
    'lost',
    say`The prompt looked things up in Dataverse. iHub has no access to it.`
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { leavesOf, plainText } from '../../ledger.js';
import { addressWithoutKey } from '../../secrets.js';
import { listed } from '../support.js';
import { fate, info } from './agent.js';
import { idOf, kindOf } from './load.js';
import { secretsIn } from './masking.js';
import {
  addHelper,
  connectorOf,
  mcpOperationIn,
  operationIn,
  readConnectorTool,
  readMcpTool,
  toolName,
  whyNotReached
} from './tools.js';

/**
 * Parts of agents on the Microsoft Copilot harness (since 2026). They have
 * kinds of their own: `McpTool`, `ConnectorTool`, `ConnectedAgentTool`,
 * `AgentHook` and `IQCapability`. Each is one line of the report.
 *
 * @module shared/switchover/readers/copilotStudio/capabilities
 */

/** Whether a permission mode makes the tool wait for a person. */
const asksFirst = mode =>
  /ask|confirm|approv|prompt|consent/i.test(mode) && !/never|not|dont|without|auto/i.test(mode);

/** What is said of a tool that is in iHub now. What else it holds stays "not recognised". */
function settlePermission(context, assistant, part, what) {
  const mode = part.data.value.toolPermissionMode;
  fate(
    context,
    assistant,
    [part.data.file, '/toolPermissionMode'],
    say`${what}: permission "${mode}"`,
    'manual',
    asksFirst(plainText(mode))
      ? say`Set the approval of this tool to "always" in the integration.`
      : say`Copilot Studio used the tool under this permission. Set in the integration which of its actions need the approval of a person.`
  );
}

function readMcp(context, root, assistant, part) {
  const { file, value } = part.data;
  const { reference, connector } = connectorOf(root, value.connectionReference, value.connectorId);
  const operation = mcpOperationIn(connector, value.operationId);
  if (operation) {
    if (!readMcpTool(context, assistant, part, connector, operation)) return;
    settlePermission(context, assistant, part, say`MCP server "${toolName(part)}"`);
    return;
  }
  const address = leavesOf(value)
    .map(([, leaf]) => leaf)
    .find(leaf => typeof leaf === 'string' && /^https?:\/\//i.test(leaf));
  const action = {
    connectionReference: value.connectionReference,
    operationDetails: { kind: 'ModelContextProtocolMetadata' }
  };
  fate(
    context,
    assistant,
    [file, ''],
    say`MCP server "${toolName(part)}"`,
    'lost',
    address
      ? say`It used an MCP server. The export names the address ${addressWithoutKey(address)}. If that is the server, add it in iHub under Integrations.`
      : whyNotReached(action, reference, connector)
  );
}

function readConnector(context, root, assistant, part) {
  const { file, value } = part.data;
  const { reference, connector } = connectorOf(root, value.connectionReference, value.connectorId);
  const operation = operationIn(connector, value.operationId);
  if (operation) {
    readConnectorTool(context, assistant, part, connector, operation, {
      asks: asksFirst(plainText(value.toolPermissionMode))
    });
    settlePermission(context, assistant, part, say`Tool "${toolName(part)}"`);
    return;
  }
  fate(
    context,
    assistant,
    [file, ''],
    say`Tool "${toolName(part)}"`,
    'lost',
    whyNotReached(value, reference, connector)
  );
}

/** A tool that runs a flow: the same line as a flow in an older agent. */
function readWorkflow(context, root, assistant, part) {
  const { file, value } = part.data;
  const flow = root.flows.get(idOf(value.workflowId));
  if (flow) flow.owner ||= assistant.key;
  fate(
    context,
    assistant,
    [file, ''],
    say`Tool "${toolName(part)}"`,
    'lost',
    flow
      ? say`It ran the Power Automate flow "${flow.name}". iHub cannot run flows.`
      : say`It ran a Power Automate flow that is not in this export. iHub cannot run flows.`,
    { secret: secretsIn(value) }
  );
}

function readConnectedAgent(context, assistant, part) {
  const names = leavesOf(part.data.value).map(([, value]) => value);
  const schema = names.find(name => typeof name === 'string' && context.agentKeys.has(name));
  addHelper(
    context,
    assistant,
    toolName(part),
    context.agentKeys.get(schema),
    [part.data.file, ''],
    say`Other agent "${toolName(part)}"`
  );
}

/** The event of a hook in words, and what to do instead. */
const EVENTS = [
  [
    /^pre_?tool/i,
    say`before a tool runs`,
    say`If it blocked calls, set the approval of these tools to "always" in the integration, or enforce the rule in the connected system.`
  ],
  [
    /^post_?tool.*fail|tool_?(use_?)?(failure|error)/i,
    say`after a tool failed`,
    say`If it told the agent what to do then, add that to the instructions.`
  ],
  [
    /^post_?tool/i,
    say`after a tool ran`,
    say`If it hid parts of a result, make sure that the connected system does not send them.`
  ],
  [
    /start/i,
    say`at the start of a chat`,
    say`If it gave the agent facts, add them to the instructions.`
  ],
  [
    /prompt/i,
    say`when someone sends a message`,
    say`If it changed or checked what people write, add a rule to the instructions.`
  ],
  [/error/i, say`after an error`, '']
];

function readHook(context, root, assistant, part) {
  const { file, value } = part.data;
  const what = say`Hook "${part.name || part.schema}"`;
  // The product writes `event.kind`, `event.filteredTools` and `action.workflowId`.
  const event = plainText(value.event?.kind ?? value.event);
  const [, when, advice] = EVENTS.find(([pattern]) => pattern.test(event)) ?? [];
  const flow = root.flows.get(idOf(value.action?.workflowId ?? value.workflowId));
  const tools = leavesOf(value.event?.filteredTools ?? value.filteredTools ?? [])
    .map(([, name]) => name)
    .filter(name => typeof name === 'string' && name);
  const names = tools.map(name => root.nameOf(name) || name);
  fate(
    context,
    assistant,
    [file, ''],
    say`${what} (${when || event || say`this importer did not find when it runs`})`,
    'lost',
    joined([
      flow
        ? say`It ran the workflow "${flow.name}" by itself.`
        : say`It ran a workflow of Power Platform by itself. This importer did not find which one.`,
      names.length > 0 && say`Only for these tools: ${listed(names)}.`,
      say`An iHub app runs nothing by itself at this point.`,
      advice
    ])
  );
}

function readIq(context, assistant, part) {
  const { file, value } = part.data;
  const what = say`Microsoft IQ "${part.name || part.schema}"`;
  if (value.enabled === false || value.isEnabled === false) {
    info(context, assistant, [file, ''], what, say`Switched off.`);
    return;
  }
  fate(
    context,
    assistant,
    [file, ''],
    what,
    'lost',
    say`It gave the agent knowledge from Microsoft services, such as mails, meetings and files in Microsoft 365. iHub has no access to it. Add the documents that matter to the project of the app.`
  );
}

const READERS = {
  McpTool: readMcp,
  ConnectorTool: readConnector,
  WorkflowTool: readWorkflow,
  ConnectedAgentTool: (context, _root, assistant, part) =>
    readConnectedAgent(context, assistant, part),
  AgentHook: readHook,
  IQCapability: (context, _root, assistant, part) => readIq(context, assistant, part)
};

const NAMES = {
  McpTool: name => say`MCP server "${name}"`,
  ConnectorTool: name => say`Tool "${name}"`,
  WorkflowTool: name => say`Tool "${name}"`,
  ConnectedAgentTool: name => say`Other agent "${name}"`,
  AgentHook: name => say`Hook "${name}"`,
  IQCapability: name => say`Microsoft IQ "${name}"`
};

/** @returns {boolean} Whether the part is one of these. */
export function readCapability(context, root, assistant, part) {
  const kind = kindOf(part);
  if (!Object.hasOwn(READERS, kind)) return false;
  if (part.off) {
    const what = NAMES[kind](toolName(part));
    info(context, assistant, [part.data.file, ''], what, say`Switched off.`);
  } else READERS[kind](context, root, assistant, part);
  return true;
}

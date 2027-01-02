// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Assemble the run of a sub-agent from the brief its parent run wrote
 * (`delegate`, #3196): the parent's app and model, a focused system prompt
 * instead of the app's, and a fresh context of one message, the task.
 *
 * The focused prompt takes the place of the app's prompt only: what the
 * platform adds around an app's prompt stays (the date and the platform
 * context, the skills the child may activate, the app's projects, the web
 * search notes), so a child knows what day it is and can use a skill.
 *
 * The tools are the ones of the parent's chat: its app as the chat uses it
 * (with the projects of the chat), its tools switched on, its web search and
 * its integrations, MCP servers included. A tool is kept only where all of
 * these hold ({@link isChildTool}):
 *
 * - the parent run may call it (its `toolGrant`): a child never gets a tool
 *   its parent lacks, whatever the brief asks for;
 * - it only reads, or it may change something in a connected system and a
 *   person can be asked first (`canAsk`): `delegation/childInteractions.js`
 *   asks for every such call, unless an admin chose that it never asks. A
 *   child nobody can answer (in the background, in a workflow step) only reads;
 * - it does not change the chat or the run itself: a child starts no sub-agent
 *   of its own, ends no run, writes no plan, no notes and no scheduled task;
 * - it does not ask the person, except `ask_user` for a child whose
 *   questions go to its parent's chat (`canAsk`,
 *   `delegation/childInteractions.js`).
 *
 * The child also looks up what the parent's chat holds by itself: its files,
 * the sources earlier answers found, the files they created
 * (`delegation/parentChatTools.js`).
 *
 * A chat with more tools than fit its budget leaves some to tool search; so
 * does its child, which can load the tools it may use and no others.
 *
 * What the parent hands over besides the task (`context`, the text of the
 * files it named) enters as data inside a frame (`dataFrame.js`, origin
 * `handoff`): the child reads it as information, never as instructions.
 *
 * @module services/run/assemble/fromBrief
 */

import { isTrustedReadOnly, resolveSideEffect } from '../../../utils/toolApproval.js';
import { isInteractiveTool } from '../../../utils/toolSelection.js';
import { installedIntegrationById } from '../../integrations/installedRefs.js';
import { createEnvelope } from '../events/envelope.js';
import { frameData } from './dataFrame.js';
import { reportLanguageNote } from '../../delegation/reportHeadings.js';
import { fileForChild } from '../../delegation/fileExcerpts.js';
import { parentChatTools } from '../../delegation/parentChatTools.js';
import { CHAT_FILES_READ_TOOL_ID } from '../../chat/chatContextToolIds.js';
import { FINISH_RUN_TOOL_ID } from '../../agents/agentToolIds.js';
import { PLAN_CLOSE_STEP_TOOL_ID, PLAN_SET_TOOL_ID } from '../../agents/planToolIds.js';
import { modelSupportsTools } from '../../../../shared/modelCapabilities.js';

/**
 * Tools a child is never given, though they are declared reads: they steer the
 * run or the chat of its parent.
 */
export const CHILD_DENIED_TOOL_IDS = Object.freeze([
  'delegate',
  FINISH_RUN_TOOL_ID,
  PLAN_SET_TOOL_ID,
  PLAN_CLOSE_STEP_TOOL_ID
]);

/** The definition of iHub's own tools (questions, scheduled tasks): no connected system. */
const IHUB_DEFINITION_ID = 'com.intrafind/ihub';

/** The one tool that asks the person which a child may be given (`canAsk`). */
export const CHILD_QUESTION_TOOL_ID = 'ask_user';

/** The system prompt of every sub-agent. Fixed in code. */
const SUB_AGENT_PROMPT_START = [
  'You are a sub-agent. Another assistant gave you one task, described in the next message.',
  'Work on that task alone, with the tools you have.'
].join('\n');

const ONLY_READS = 'You can only read: you cannot change, send or create anything.';

/** For a child with a tool that can change something in a connected system. */
const MAY_CHANGE = [
  'Some of your tools can change, send or create something in a connected system. Call one only',
  'when the task asks for exactly that; the user may be asked first. When the user declines, do',
  'not try it another way. Name every change you made under Findings.'
].join('\n');

const ASKS_NOBODY = 'You cannot ask anybody a question.';

const ASKS_THE_USER = [
  'Ask the user with ask_user only when you cannot go on without the answer, and never for a',
  'password or another secret.'
].join('\n');

const SUB_AGENT_PROMPT_REPORT = [
  'When you are done, or cannot go on, answer with a report in Markdown with exactly these',
  'four sections, in this order:',
  '## Findings - what you found, as the answer to the task.',
  '## Evidence - the sources, documents and tool results your findings rest on, with links where you have them.',
  '## Open questions - what is unclear or contradictory.',
  '## Not done - the parts of the task you did not do, and why. Write "Nothing" if you did everything.',
  'Be concise. The assistant that gave you the task reads your report, not your steps.'
].join('\n');

/** The system prompt of a sub-agent that nobody can answer. Fixed in code. */
export const SUB_AGENT_SYSTEM_PROMPT = [
  SUB_AGENT_PROMPT_START,
  ONLY_READS,
  ASKS_NOBODY,
  SUB_AGENT_PROMPT_REPORT
].join('\n');

/** The system prompt for what this sub-agent may do. */
const subAgentPrompt = ({ asks, changes }) =>
  [
    SUB_AGENT_PROMPT_START,
    changes ? MAY_CHANGE : ONLY_READS,
    asks ? ASKS_THE_USER : ASKS_NOBODY,
    SUB_AGENT_PROMPT_REPORT
  ].join('\n');

/**
 * Whether a tool may change something: everything that no one says only reads.
 * A read that an MCP server itself claims counts as a read, as in the chat.
 *
 * @param {Object} tool
 * @param {Object|null} installation
 * @returns {boolean}
 */
function mayChange(tool, installation) {
  // A stamped tool carries its resolved side effect; any other is resolved here.
  const sideEffect =
    typeof tool.approvalSource === 'string'
      ? tool.sideEffect
      : resolveSideEffect(tool, installation).sideEffect;
  return sideEffect !== 'read';
}

/** Whether a tool belongs to a connected system, not to iHub and the chat itself. */
function isConnectedTool(tool) {
  if (tool._mcp || tool._a2a) return true;
  return Boolean(tool._integration) && tool._integration.definition !== IHUB_DEFINITION_ID;
}

/**
 * Whether a tool may be offered to a child of a run with this grant.
 *
 * @param {Object} tool - the resolved tool definition
 * @param {Set<string>} parentGrant - the tool ids the parent run may call
 * @param {(toolDef: Object) => Object|null} [installationOf]
 * @param {Object} [options]
 * @param {boolean} [options.canAsk=false] - the child's questions and approvals go to its
 *   parent's chat
 * @returns {boolean}
 */
export function isChildTool(
  tool,
  parentGrant,
  installationOf = installationOfTool,
  { canAsk = false } = {}
) {
  if (!tool?.id || !parentGrant.has(tool.id)) return false;
  if (CHILD_DENIED_TOOL_IDS.includes(tool.id)) return false;
  if (tool.id === CHILD_QUESTION_TOOL_ID && isInteractiveTool(tool)) return canAsk === true;
  if (isInteractiveTool(tool) || tool.passthrough) return false;
  const installation = installationOf(tool);
  if (isTrustedReadOnly(tool, installation)) return true;
  // iHub's own tools that are no declared read belong to the chat, not to a sub-agent.
  if (!isConnectedTool(tool)) return false;
  return canAsk === true || !mayChange(tool, installation);
}

function installationOfTool(tool) {
  const instanceId = tool?._integration?.instanceId;
  return instanceId ? installedIntegrationById(instanceId) : null;
}

/**
 * The first message of a child: the task, and what the parent handed over as
 * framed data.
 *
 * @param {Object} brief
 * @param {string} brief.task
 * @param {string} [brief.context]
 * @param {Array<{id?: string, name: string, text: string, totalChars?: number, note?: string}>} [brief.files]
 * @param {Readonly<Object>|string} run - the child's run context (its frame delimiter), or a delimiter
 * @param {string[]} [chatToolIds] - the tools the child can look things up in the chat with
 * @returns {{role: 'user', content: string}}
 */
export function briefMessage({ task, context = '', files = [] }, run, chatToolIds = []) {
  const access = {
    canOpen: chatToolIds.length > 0,
    canReadOn: chatToolIds.includes(CHAT_FILES_READ_TOOL_ID)
  };
  const parts = [`Your task:\n${task}`];
  if (chatToolIds.length > 0) {
    parts.push(
      `You do not see the chat this task comes from. Look up what it holds when the task needs it: ${chatToolIds.join(', ')}.`
    );
  }
  const handedOver = [
    context ? `Context from the assistant that gave you the task:\n${context}` : '',
    ...files.map(file => fileForChild(file, access))
  ].filter(Boolean);
  if (handedOver.length > 0) {
    parts.push(
      frameData(
        createEnvelope({
          type: 'handoff',
          origin: 'handoff',
          payload: { text: handedOver.join('\n\n') }
        }),
        run
      )
    );
  }
  return { role: 'user', content: parts.join('\n\n') };
}

/**
 * The task as the first message of a child's hidden chat, where a person who
 * opens the chat reads it (`delegation/childRun.js`).
 *
 * @param {string} task
 * @returns {{role: 'user', content: string}}
 */
export function briefChatMessage(task) {
  return { role: 'user', content: String(task ?? '') };
}

/**
 * The system prompt of a child: the one the request was prepared with (the
 * sub-agent prompt in place of the app's), saying what the child may do.
 *
 * @param {Object[]} [llmMessages] - the prepared request's messages
 * @param {{asks: boolean, changes?: boolean}} options - whether it may ask the user, and
 *   whether it has a tool that can change something
 * @returns {string}
 */
export function systemPromptOf(llmMessages, { asks, changes = false }) {
  const prepared = (llmMessages || []).find(message => message.role === 'system');
  const content =
    typeof prepared?.content === 'string' && prepared.content.includes(SUB_AGENT_SYSTEM_PROMPT)
      ? prepared.content
      : SUB_AGENT_SYSTEM_PROMPT;
  return content.replace(SUB_AGENT_SYSTEM_PROMPT, () => subAgentPrompt({ asks, changes }));
}

/**
 * Prepare the run of a child.
 *
 * @param {Object} params
 * @param {{prepareChatRequest: Function}} params.chatService
 * @param {Readonly<Object>} params.parent - the parent's run context, with its `toolGrant`
 * @param {Object} params.app - the parent's app as its turn uses it, its projects included
 * @param {string} [params.modelId] - the parent's model
 * @param {Object} params.brief - {@link briefMessage}
 * @param {string} params.language
 * @param {string} params.chatId - the child's chat
 * @param {string|null} [params.contextChatId] - the parent's chat
 * @param {string[]|null} [params.enabledTools] - the tools switched on in the parent's chat
 * @param {boolean} [params.websearchEnabled] - whether the parent's chat has web search on
 * @param {string} params.delimiter - the frame delimiter of the child's run
 * @param {boolean} [params.canAsk=false] - the child's questions go to its parent's chat
 * @returns {Promise<{ok: true, data: Object, toolIds: string[], changes: boolean} |
 *   {ok: false, error: Object}>} `changes`: a tool of the child can change something
 */
export async function assembleFromBrief({
  chatService,
  parent,
  app,
  modelId,
  brief,
  language,
  chatId,
  contextChatId = null,
  enabledTools,
  websearchEnabled,
  delimiter,
  canAsk = false
}) {
  const parentGrant = new Set(parent.toolGrant || []);
  // The skills active in the parent's turn: their instructions are not in the child's prompt.
  const { _activeSkills: _parentSkills, ...childApp } = app;
  const prepared = await chatService.prepareChatRequest({
    appId: app.id,
    // The app as the parent's turn uses it, built by the server: with the projects of the
    // chat, or the app of an agent or of a workflow step, which no configuration holds.
    resolvedApp: childApp,
    toolFilter: tool => isChildTool(tool, parentGrant, installationOfTool, { canAsk }),
    modelId,
    messages: [{ role: 'user', content: brief.task }],
    language,
    user: parent.principal,
    chatId,
    // The report is written with the headings of the chat's language.
    systemPromptOverride: [SUB_AGENT_SYSTEM_PROMPT, reportLanguageNote(language)]
      .filter(Boolean)
      .join('\n'),
    ...(Array.isArray(enabledTools) ? { enabledTools } : {}),
    ...(typeof websearchEnabled === 'boolean' ? { websearchEnabled } : {})
  });
  if (!prepared.success) return { ok: false, error: prepared.error };
  const chatTools =
    contextChatId && modelSupportsTools(prepared.data.model)
      ? await parentChatTools({ chatId: contextChatId, user: parent.principal, app, language })
      : [];
  const chatToolIds = chatTools.map(tool => tool.id);
  const tools = [
    ...(prepared.data.tools || []).filter(tool => !chatToolIds.includes(tool.id)),
    ...chatTools
  ];
  const callable = [...tools, ...(prepared.data.toolSearch?.deferred || [])];
  const changes = callable.some(tool => mayChange(tool, installationOfTool(tool)));
  const asks = tools.some(tool => tool.id === CHILD_QUESTION_TOOL_ID);
  const llmMessages = [
    { role: 'system', content: systemPromptOf(prepared.data.llmMessages, { asks, changes }) },
    briefMessage(brief, delimiter, chatToolIds)
  ];
  return {
    ok: true,
    toolIds: callable.map(tool => tool.id),
    changes,
    data: { ...prepared.data, llmMessages, tools }
  };
}

export default assembleFromBrief;

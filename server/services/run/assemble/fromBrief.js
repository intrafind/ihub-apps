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
 * The tools are the ones the app offers a run of the principal, kept only
 * where all of these hold:
 *
 * - the parent run may call it (its `toolGrant`): a child never gets a tool
 *   its parent lacks, whatever the brief asks for;
 * - it is a trusted read (`utils/toolApproval.js` `isTrustedReadOnly`): no
 *   tool that writes, sends or changes anything, and no tool whose read-only
 *   claim only a remote server makes;
 * - it is not one of {@link CHILD_DENIED_TOOL_IDS}: a child starts no
 *   sub-agent of its own;
 * - it does not ask the person, except `ask_user` for a child whose
 *   questions go to its parent's chat (`canAsk`,
 *   `delegation/childInteractions.js`).
 *
 * A child that was given files of the chat can open those files, and no
 * others, itself (`delegation/handedFiles.js`).
 *
 * Tool search is not offered to a child: the tools it could load are not
 * known when its grant is made.
 *
 * What the parent hands over besides the task (`context`, the text of the
 * files it named) enters as data inside a frame (`dataFrame.js`, origin
 * `handoff`): the child reads it as information, never as instructions.
 *
 * @module services/run/assemble/fromBrief
 */

import { isTrustedReadOnly } from '../../../utils/toolApproval.js';
import { isInteractiveTool } from '../../../utils/toolSelection.js';
import { installedIntegrationById } from '../../integrations/installedRefs.js';
import { createEnvelope } from '../events/envelope.js';
import { frameData } from './dataFrame.js';
import { isStepApp } from './fromStep.js';
import { reportLanguageNote } from '../../delegation/reportHeadings.js';
import { fileForChild } from '../../delegation/fileExcerpts.js';
import { handedFileTools } from '../../delegation/handedFiles.js';
import { CHAT_FILES_READ_TOOL_ID } from '../../chat/chatContextToolIds.js';
import { modelSupportsTools } from '../../../../shared/modelCapabilities.js';

/** Tools a child is never given, read-only or not. */
export const CHILD_DENIED_TOOL_IDS = Object.freeze(['delegate']);

/** The one tool that asks the person which a child may be given (`canAsk`). */
export const CHILD_QUESTION_TOOL_ID = 'ask_user';

/** The system prompt of every sub-agent. Fixed in code. */
const SUB_AGENT_PROMPT_START = [
  'You are a sub-agent. Another assistant gave you one task, described in the next message.',
  'Work on that task alone, with the tools you have. You can only read: you cannot change,',
  'send or create anything'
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
  `${SUB_AGENT_PROMPT_START}, and you cannot ask anybody a question.`,
  SUB_AGENT_PROMPT_REPORT
].join('\n');

/** The system prompt of a sub-agent that may ask the user (`canAsk`). Fixed in code. */
export const SUB_AGENT_ASKING_SYSTEM_PROMPT = [
  `${SUB_AGENT_PROMPT_START}.`,
  'Ask the user with ask_user only when you cannot go on without the answer, and never for a',
  'password or another secret.',
  SUB_AGENT_PROMPT_REPORT
].join('\n');

/**
 * Whether a tool may be offered to a child of a run with this grant.
 *
 * @param {Object} tool - the resolved tool definition
 * @param {Set<string>} parentGrant - the tool ids the parent run may call
 * @param {(toolDef: Object) => Object|null} [installationOf]
 * @param {Object} [options]
 * @param {boolean} [options.canAsk=false] - the child's questions go to its parent's chat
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
  return isTrustedReadOnly(tool, installationOf(tool));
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
 * @param {string[]} [fileToolIds] - the tools the child can open its files with
 * @returns {{role: 'user', content: string}}
 */
export function briefMessage({ task, context = '', files = [] }, run, fileToolIds = []) {
  const access = {
    canOpen: fileToolIds.length > 0,
    canReadOn: fileToolIds.includes(CHAT_FILES_READ_TOOL_ID)
  };
  const parts = [`Your task:\n${task}`];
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
 * sub-agent prompt in place of the app's), with the asking variant where the
 * child may ask the user.
 *
 * @param {Object[]} [llmMessages] - the prepared request's messages
 * @param {{asks: boolean}} options
 * @returns {string}
 */
export function systemPromptOf(llmMessages, { asks }) {
  const prepared = (llmMessages || []).find(message => message.role === 'system');
  const content =
    typeof prepared?.content === 'string' && prepared.content.includes(SUB_AGENT_SYSTEM_PROMPT)
      ? prepared.content
      : SUB_AGENT_SYSTEM_PROMPT;
  return asks
    ? content.replace(SUB_AGENT_SYSTEM_PROMPT, () => SUB_AGENT_ASKING_SYSTEM_PROMPT)
    : content;
}

/**
 * Prepare the run of a child.
 *
 * @param {Object} params
 * @param {{prepareChatRequest: Function}} params.chatService
 * @param {Readonly<Object>} params.parent - the parent's run context, with its `toolGrant`
 * @param {Object} params.app - the parent's app
 * @param {string} [params.modelId] - the parent's model
 * @param {Object} params.brief - {@link briefMessage}
 * @param {string} params.language
 * @param {string} params.chatId - the child's chat
 * @param {boolean} [params.websearchEnabled] - whether the parent's chat has web search on
 * @param {string} params.delimiter - the frame delimiter of the child's run
 * @param {boolean} [params.canAsk=false] - the child's questions go to its parent's chat
 * @returns {Promise<{ok: true, data: Object, toolIds: string[]} | {ok: false, error: Object}>}
 */
export async function assembleFromBrief({
  chatService,
  parent,
  app,
  modelId,
  brief,
  language,
  chatId,
  websearchEnabled,
  delimiter,
  canAsk = false
}) {
  const prepared = await chatService.prepareChatRequest({
    appId: app.id,
    // A workflow step's app is made per step (`fromStep.js`), not configured.
    ...(isStepApp(app) ? { resolvedApp: app } : {}),
    modelId,
    messages: [{ role: 'user', content: brief.task }],
    language,
    user: parent.principal,
    chatId,
    // The report is written with the headings of the chat's language.
    systemPromptOverride: [SUB_AGENT_SYSTEM_PROMPT, reportLanguageNote(language)]
      .filter(Boolean)
      .join('\n'),
    ...(typeof websearchEnabled === 'boolean' ? { websearchEnabled } : {})
  });
  if (!prepared.success) return { ok: false, error: prepared.error };
  const parentGrant = new Set(parent.toolGrant || []);
  const fileTools = modelSupportsTools(prepared.data.model)
    ? handedFileTools({ files: brief.files || [], app, language })
    : [];
  const fileToolIds = fileTools.map(tool => tool.id);
  const tools = [
    ...(prepared.data.tools || []).filter(
      tool =>
        !fileToolIds.includes(tool.id) &&
        isChildTool(tool, parentGrant, installationOfTool, { canAsk })
    ),
    ...fileTools
  ];
  const asks = tools.some(tool => tool.id === CHILD_QUESTION_TOOL_ID);
  const llmMessages = [
    { role: 'system', content: systemPromptOf(prepared.data.llmMessages, { asks }) },
    briefMessage(brief, delimiter, fileToolIds)
  ];
  return {
    ok: true,
    toolIds: tools.map(tool => tool.id),
    data: { ...prepared.data, llmMessages, tools, toolSearch: null }
  };
}

export default assembleFromBrief;

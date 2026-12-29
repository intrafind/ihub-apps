// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Assemble the app a chat of an agent runs with (feature `agents`).
 *
 * An agent chat runs on the chat engine like any app chat. The agent is not a
 * config app: this module builds the app object from the stored agent, through
 * the ceiling of personal apps (`services/userApps/ceiling.js`), so a model,
 * a connected system or a project reaches the chat only when the person the
 * agent runs as may use it. The agent runs as the person who chats with it:
 * its owner, or someone the owner shared it with. For the owner the ceiling is
 * asked with the owner as runner and owner at once; for anyone else a
 * capability reaches the chat only when both the owner and that person may
 * use it.
 *
 * The system prompt is assembled in a fixed order, each part cut to its share
 * of the model's input budget (the context window minus the answer):
 *
 *   1. who the agent is, its goal and its instructions (never cut);
 *   2. its memory, at most 10 %;
 *   3. recent work of its chats (title, end state, result), at most 5 %;
 *   4. the open items its chats left, at most 3 %.
 *
 * The budget is counted in characters, four to a token. Pure: what had to be
 * looked up comes in as arguments.
 *
 * @module services/run/assemble/fromAgent
 */

import { NO_MODEL_AVAILABLE_ID, personalAppBase } from '../../../../shared/userAppContent.js';
import configCache from '../../../configCache.js';
import { isFeatureEnabled } from '../../../featureRegistry.js';
import { PLANNED_MODE_FEATURE } from '../../agents/planToolIds.js';
import { AGENT_DELEGATION_LEVELS } from '../../../../shared/agentDefinition.js';
import { effectiveUserApp } from '../../userApps/ceiling.js';
import { canUserAccessResource } from '../../../utils/authorization.js';

/** Characters per token for the budget. */
export const CHARS_PER_TOKEN = 4;

/** The share of the input budget each part may take. */
export const AGENT_PROMPT_SHARES = Object.freeze({
  memory: 0.1,
  ownNotes: 0.05,
  notes: 0.05,
  openItems: 0.03
});

/** What an agent that keeps notes of its own is told about them. */
export const OWN_NOTES_GUIDANCE = [
  'Keep your own notes with notes_write: facts that stay true, what you did last, and what is',
  'still open, for your next chats. Update them when you learned something worth keeping or',
  'finished a piece of work, once per run at most, and keep them short. Rules about how to work',
  'belong in your instructions, not in your notes.'
].join(' ');

/** Context window and answer size assumed when the model names none. */
const FALLBACK_CONTEXT_WINDOW = 32_000;
const FALLBACK_MAX_OUTPUT = 4_096;

/** The recent chats the notes read. */
const MAX_NOTE_ENTRIES = 10;

/** The mark at the end of a part that was cut. */
export const CUT_MARK = '\n[… shortened]';

/** The languages every text of the app object is written in. */
const LANGUAGES = Object.freeze(['en', 'de']);

/** How the agent uses its earlier chats, while it may look into them. */
const EARLIER_CHATS_GUIDANCE =
  'When the user refers to earlier work, look it up with search_chats and read_chat. Right after ' +
  'each statement that relies on an earlier chat, cite that chat as a Markdown link whose text is ' +
  'a number and whose address is the link the tool returned, for example [1](link).';

/** One text for every language: the agent's texts are not translated. */
function everyLanguage(text) {
  return Object.fromEntries(LANGUAGES.map(language => [language, text]));
}

/**
 * The input budget of a model in characters: context window minus the
 * answer, four characters to a token.
 *
 * @param {{contextWindow?: number, maxOutputTokens?: number}|null|undefined} model
 * @returns {number}
 */
export function inputBudgetChars(model) {
  const window = Number(model?.contextWindow) > 0 ? Number(model.contextWindow) : null;
  const contextWindow = window ?? FALLBACK_CONTEXT_WINDOW;
  const output =
    Number(model?.maxOutputTokens) > 0 ? Number(model.maxOutputTokens) : FALLBACK_MAX_OUTPUT;
  const tokens = Math.max(contextWindow - Math.min(output, contextWindow / 2), 1_000);
  return tokens * CHARS_PER_TOKEN;
}

/**
 * A text cut to at most `max` characters, with {@link CUT_MARK} when it was cut.
 *
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function cutTo(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  if (max <= CUT_MARK.length) return '';
  return value.slice(0, max - CUT_MARK.length) + CUT_MARK;
}

/**
 * Whether a run of the chat read content from outside (a web page, a mail, a
 * webhook body). The model wrote the chat's title, result and open items
 * after it, so none of them may reach another chat's system prompt: a new
 * chat starts untainted, and text planted there would act with no gate.
 * Scheduled tasks without an agent have the same rule
 * (`previousResultMayCarry`). The agent still gets the chat's own words, as
 * data, through `read_chat`, which taints the run.
 *
 * @param {Object} entry - An entry of the agent's chat index.
 * @returns {boolean}
 */
function readOutsideContent(entry) {
  return entry?.tainted === true;
}

/** One line of the recent work of a chat. */
function noteLine(entry) {
  const day = String(entry.activityAt || '').slice(0, 10);
  if (readOutsideContent(entry)) {
    const end = entry.endState ? `: ended ${entry.endState}` : '';
    return `- ${day} a chat that read content from outside${end}. Its result is not shown here.`;
  }
  const parts = [`- ${day} "${entry.title || 'Untitled'}"`];
  if (entry.endState) parts.push(`ended ${entry.endState}`);
  const line = parts.join(': ');
  return entry.result ? `${line}. ${String(entry.result).replace(/\s+/g, ' ').trim()}` : line;
}

/**
 * Whether the agent may search and read its earlier chats: on unless its
 * `tools.earlierChats` says no. The recent work and open items in its prompt
 * stay either way.
 *
 * @param {Object} agent
 * @returns {boolean}
 */
function mayUseEarlierChats(agent) {
  return agent?.content?.tools?.earlierChats !== false;
}

/**
 * The system prompt of an agent chat.
 *
 * @param {Object} params
 * @param {Object} params.agent - The stored agent (`AgentRepository`).
 * @param {{body?: string}|null} [params.memory] - Its memory (`AgentMemoryStore.get`).
 * @param {Object[]} [params.entries] - Its index entries, last activity first.
 * @param {Object|null} [params.model] - The model the chat runs on, for the budget.
 * @param {boolean} [params.planned] - The agent works with a plan (planned mode, while it is on).
 * @param {boolean} [params.approvalRequired] - Each plan waits for approval before it runs.
 * @param {string|null} [params.worksFor] - The name of the person it works for in this chat,
 *   when that is not its owner.
 * @returns {string}
 */
export function agentSystemPrompt({
  agent,
  memory = null,
  entries = [],
  model = null,
  planned = false,
  approvalRequired = false,
  worksFor = null
}) {
  const content = agent?.content || {};
  const budget = inputBudgetChars(model);
  const sections = [];

  const earlierChats = mayUseEarlierChats(agent);
  const owner = worksFor || agent?.ownerName || agent?.ownerId || 'its owner';
  sections.push(
    planned && approvalRequired
      ? [
          `You are "${content.name}", an agent that works for ${owner}, with a plan the user approves.`,
          'For every task, also one of a single step, call plan_set with the whole plan: the steps',
          'in order and the criteria the result must meet. The user approves the plan, then it runs',
          'step by step in this chat, and its result is your answer. Web search and connected',
          'systems work only in the steps of an approved plan: you do not have them here, so never',
          'say that you cannot use them, and never answer a task from memory instead: plan it.',
          'First read what you have here when the plan needs it: this chat, your projects, your',
          'skills. Answer without a plan only when there is no task: a greeting, a question about',
          'this conversation or about work you already did, or a question you need answered first.',
          'When the user asks for changes to a plan, write the whole new plan with plan_set.',
          ...(earlierChats ? [EARLIER_CHATS_GUIDANCE] : [])
        ].join(' ')
      : planned
        ? [
            `You are "${content.name}", an agent that works for ${owner}, with a plan.`,
            'For a task of more than one step, first look around with your tools (they only read),',
            'so you know what the task needs. Then call plan_set with the whole plan: the steps in',
            'order and the criteria the result must meet. The plan then runs step by step in this',
            'chat, after the user approves it when they asked for that, and its result is your',
            'answer. A question you can answer at once, you answer directly, without a plan.',
            'When the user asks for changes to a plan, write the whole new plan with plan_set.',
            ...(earlierChats ? [EARLIER_CHATS_GUIDANCE] : [])
          ].join(' ')
        : [
            `You are "${content.name}", an agent that works for ${owner}.`,
            'You work towards your goal on your own: decide the next step, use your tools, and check',
            'your result before you end. Say plainly what you did, what you found, and what is left.',
            ...(earlierChats ? [EARLIER_CHATS_GUIDANCE] : []),
            'For work of three steps or more, keep a to-do list with todo_write and update it as you go.',
            'Before you start and at natural checkpoints, tell the user in one or two sentences what you',
            'found or finished and what you do next.',
            'Before your final answer, call finish_run with how the run ends.'
          ].join(' ')
  );
  sections.push(`## Your goal\n${content.goal}`);
  if (content.instructions && content.instructions.trim() !== '') {
    sections.push(`## Your instructions\n${content.instructions}`);
  }

  const memoryBody = typeof memory?.body === 'string' ? memory.body.trim() : '';
  if (memoryBody) {
    sections.push(
      `## Your memory\nWhat you and the person you work for kept across chats:\n${cutTo(
        memoryBody,
        Math.floor(budget * AGENT_PROMPT_SHARES.memory)
      )}`
    );
  }

  if (content.ownNotes === true) {
    const ownNotes = typeof memory?.notes?.body === 'string' ? memory.notes.body.trim() : '';
    sections.push(
      `## Your notes\n${OWN_NOTES_GUIDANCE}\n${
        ownNotes
          ? cutTo(ownNotes, Math.floor(budget * AGENT_PROMPT_SHARES.ownNotes))
          : 'You have no notes yet.'
      }`
    );
  }

  const list = Array.isArray(entries) ? entries : [];
  const notes = list
    .filter(entry => entry && (entry.endState || entry.result))
    .slice(0, MAX_NOTE_ENTRIES)
    .map(noteLine);
  if (notes.length > 0) {
    sections.push(
      `## Your recent work\n${cutTo(notes.join('\n'), Math.floor(budget * AGENT_PROMPT_SHARES.notes))}`
    );
  }

  const openItems = [];
  for (const entry of list) {
    if (readOutsideContent(entry)) continue;
    for (const item of entry?.openItems || []) {
      openItems.push(`- ${item} (from "${entry.title || 'Untitled'}")`);
    }
  }
  if (openItems.length > 0) {
    sections.push(
      `## Open items\nLeft open by earlier chats; take them up when they belong to the task:\n${cutTo(
        openItems.join('\n'),
        Math.floor(budget * AGENT_PROMPT_SHARES.openItems)
      )}`
    );
  }
  return sections.join('\n\n');
}

/**
 * The ids of the skills the agent is limited to, or null when it uses every
 * skill the person may use (`skills: true`).
 *
 * @param {Object} content - The agent's content.
 * @returns {string[]|null}
 */
export function chosenSkillIds(content) {
  if (content?.skills === true) return null;
  return (Array.isArray(content?.tools?.skills) ? content.tools.skills : [])
    .map(link => link?.id)
    .filter(id => typeof id === 'string' && id !== '');
}

/**
 * The stored agent in the shape of a personal app record, for the ceiling.
 * Only what the ceiling decides is copied: model and tools.
 *
 * @param {Object} agent
 * @returns {Object}
 */
export function agentAsPersonalRecord(agent) {
  const content = agent?.content || {};
  const tools = content.tools || {};
  return {
    id: agent.id,
    owner: { id: agent.ownerId },
    content: {
      ...(content.model ? { preferredModel: content.model } : {}),
      capabilities: {
        upload: tools.upload === true,
        webSearch: tools.webSearch === true,
        skills: chosenSkillIds(content)?.length !== 0,
        integrations: Array.isArray(tools.integrations) ? tools.integrations : [],
        projects: Array.isArray(tools.projects) ? tools.projects : []
      }
    }
  };
}

/**
 * The settings the ceiling decides an agent with: everything the agent asks
 * for is offered, so what its owner may use decides alone. The admin's limit
 * on page reads of personal apps still applies.
 *
 * @param {Object} agent
 * @param {Object} [userAppSettings] - `currentUserAppSettings()`, for the page-read limit.
 * @returns {Object}
 */
export function agentCeilingSettings(agent, userAppSettings = null) {
  const bindings = agent?.content?.tools?.integrations;
  return {
    limits: { ownerSnapshotMaxAgeDays: 0 },
    capabilities: {
      modelChoice: true,
      upload: true,
      webSearch: true,
      skills: true,
      projects: true,
      integrations: (Array.isArray(bindings) ? bindings : [])
        .filter(binding => typeof binding?.id === 'string' && binding.id !== 'ihub')
        .map(binding => ({ id: binding.id, actions: [...(binding.actions || [])] })),
      webSearchLimits: {
        maxPageReads: userAppSettings?.capabilities?.webSearchLimits?.maxPageReads
      }
    }
  };
}

/**
 * Switch on what the ceiling granted, from the first message on.
 *
 * The ceiling hands web search and connected systems over as "available": in a
 * personal app the person chatting switches them on in the message box. Who
 * gives an agent a tool has switched it on already, and a scheduled run has no
 * message box. Someone the agent is shared with is still asked before each
 * call (`toolApproval`), and everyone can switch a tool off for a chat.
 *
 * @param {Object} app - The app of the agent, changed in place.
 */
function startWithGrantedTools(app) {
  if (app.websearch?.enabled === true) {
    app.websearch = { ...app.websearch, enabledByDefault: true };
  }
  if (app.integrations) {
    app.integrations = Object.fromEntries(
      Object.entries(app.integrations).map(([id, binding]) => [
        id,
        { ...binding, enabledByDefault: true }
      ])
    );
  }
}

/**
 * Limit the skills of the app to the ones the agent names. The ceiling granted
 * every skill the person may use; `skillSettings.selected` keeps the rest out
 * (`services/skillAccess.js`), also skills an admin made available in all apps.
 *
 * @param {Object} app - The app of the agent, changed in place.
 * @param {string[]|null} ids - {@link chosenSkillIds}.
 */
function keepChosenSkills(app, ids) {
  if (ids === null || app.skillSettings?.enabled !== true) return;
  app.skillSettings = { ...app.skillSettings, selected: ids };
  app.skills = (app.skills || []).filter(name => ids.includes(name));
}

/**
 * The app a chat of the agent runs with, for the person who chats with it.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} params
 * @param {Object} params.owner - The owner's principal, with resolved permissions (`req.user`
 *   when the owner chats).
 * @param {Object} [params.runner] - The person who chats, when that is not the owner.
 * @param {Object} params.catalog - `userAppCatalog({ owner, runner })`.
 * @param {{body?: string}|null} [params.memory]
 * @param {Object[]} [params.entries]
 * @param {Object[]} [params.models] - The configured models, for the budget.
 * @param {Object} [params.userAppSettings]
 * @returns {{app: Object, capabilities: Object[], approval: {mode: string, chatGrants: boolean}}}
 */
export function assembleAgentApp(
  agent,
  {
    owner,
    runner = null,
    catalog,
    memory = null,
    entries = [],
    models = [],
    userAppSettings = null
  }
) {
  const record = agentAsPersonalRecord(agent);
  const decided = effectiveUserApp(record, {
    runner: runner || owner,
    owner,
    settings: agentCeilingSettings(agent, userAppSettings),
    catalog
  });
  const content = agent.content || {};
  const app = personalAppBase(agent.id);
  // Key by key from what the ceiling wrote; nothing of the agent is spread.
  for (const key of [
    'allowedModels',
    'disallowModelSelection',
    'preferredModel',
    'upload',
    'websearch',
    'skillSettings',
    'skills',
    'integrations',
    'features',
    'projects',
    'toolApproval'
  ]) {
    if (decided.app[key] !== undefined) app[key] = decided.app[key];
  }
  startWithGrantedTools(app);
  keepChosenSkills(app, chosenSkillIds(content));
  const member = Boolean(runner) && String(runner.id) !== String(agent.ownerId);
  // Someone the owner shared the agent with picks only among the models the
  // owner may use too: the owner's instructions go to the model either way.
  // The ceiling already cut a list the agent names; without one, the chat
  // would offer every model the member may use.
  if (member && !(Array.isArray(app.allowedModels) && app.allowedModels.length > 0)) {
    const both = (catalog?.models || [])
      .filter(
        entry =>
          entry?.id &&
          entry.enabled !== false &&
          (entry.modelType || 'chat') === 'chat' &&
          canUserAccessResource(owner, 'models', entry.id) &&
          canUserAccessResource(runner, 'models', entry.id)
      )
      .map(entry => entry.id);
    app.allowedModels = both.length > 0 ? both : [NO_MODEL_AVAILABLE_ID];
  }
  app.inputMode = { ...app.inputMode, type: 'multiline' };
  app.allowEmptyContent = false;
  app.name = everyLanguage(content.name);
  app.description = everyLanguage(content.description || '');
  if (content.icon) app.icon = content.icon;
  if (content.color) app.color = content.color;

  const modelId = app.preferredModel || null;
  const model =
    (modelId && models.find(entry => entry?.id === modelId)) ||
    models.find(entry => entry?.default === true) ||
    null;
  // Planned mode (`agents/planTools.js`), while it is on: the chat offers
  // `plan_set`, with the tools the plan's steps may name. Off, the agent
  // works in free mode.
  const planned =
    content.mode === 'planned' &&
    isFeatureEnabled(PLANNED_MODE_FEATURE, configCache.getFeatures?.() || {});
  const approvalRequired = planned && content.planApproval?.required === true;
  const worksFor = member ? String(runner.name || runner.username || runner.id) : null;
  app.system = everyLanguage(
    agentSystemPrompt({ agent, memory, entries, model, planned, approvalRequired, worksFor })
  );
  if (!mayUseEarlierChats(agent)) app.earlierChats = false;
  // How much a chat with the agent hands to sub-agents is the agent's own setting: an app
  // that sets none is Off, an agent that sets none is Normal (`agentDefinitionSchema`).
  app.delegation = AGENT_DELEGATION_LEVELS.includes(content.delegation)
    ? content.delegation
    : 'normal';
  // An agent that keeps notes of its own gets `notes_write` (`agents/agentNotes.js`).
  if (content.ownNotes === true) app.ownNotes = true;
  if (planned) {
    // `approvalRequired`: the chat holds its working tools back until a plan is
    // approved (`services/tools/appTools.js` `beforeThePlan`).
    app.plannedMode = {
      id: agent.id,
      content: { tools: content.tools || {} },
      ...(approvalRequired ? { approvalRequired: true } : {})
    };
  }
  return { app, capabilities: decided.capabilities, approval: decided.approval };
}

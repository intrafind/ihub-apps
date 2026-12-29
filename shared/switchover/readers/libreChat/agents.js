// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { plainText, pointer } from '../../ledger.js';
import { ihubPlaceholder } from '../../placeholders.js';
import { readAccess } from './access.js';
import { settleCopy, settleHistories } from './copies.js';
import {
  AGENT_RULES,
  OFF,
  PARAMETER_RULES,
  THINKING_KEYS,
  claim,
  inWords,
  info,
  lost,
  manual,
  settle,
  settleByRules
} from './fates.js';
import { noteMixedFiles, readResources } from './files.js';
import { noteServerNames } from './mcp.js';
import { findPrompt } from './prompts.js';
import { readSkills } from './skills.js';
import { readTeam } from './team.js';
import { readActions, readTools } from './tools.js';
import { PRODUCT, isEmpty, isObject, isText, listOf } from './values.js';

/**
 * Agents: texts, model and settings.
 *
 * @module shared/switchover/readers/libreChat/agents
 */

export function newAssistant(context, key, value) {
  const assistant = {
    key,
    product: PRODUCT,
    starters: [],
    capabilities: {},
    files: [],
    links: [],
    actions: [],
    mcpServers: [],
    helpers: [],
    placeholders: PLACEHOLDERS,
    ...value
  };
  context.assistants.push(assistant);
  return assistant;
}

export function readAgent(context, id, { main, copies, histories }) {
  const { ledger } = context;
  const agent = main.value;
  const assistant = newAssistant(context, id, {
    name: isText(agent.name) ? agent.name : undefined,
    description: isText(agent.description) ? agent.description : undefined,
    instructions: agent.instructions,
    starters: listOf(agent.conversation_starters).map(text => ({
      text: typeof text === 'string' ? text : ''
    })),
    model: agent.model || undefined
  });
  claim(context, assistant, main, '/name', 'name', 'Name');
  claim(context, assistant, main, '/description', 'description', 'Description');
  for (const record of [main, ...copies]) record.owner = assistant;
  readInstructions(context, assistant, main);
  assistant.starters.forEach((_starter, index) =>
    claim(
      context,
      assistant,
      main,
      `/conversation_starters/${index}`,
      `starter:${index}`,
      'Conversation starter'
    )
  );
  readModel(context, assistant, main, 'provider');
  readParameters(context, assistant, main, '/model_parameters');
  if (!isEmpty(agent.artifacts)) {
    assistant.capabilities.canvas = true;
    claim(context, assistant, main, '/artifacts', 'capability:canvas', 'Artifacts', {
      reference: true
    });
  }
  readResources(context, assistant, main);
  noteMixedFiles(assistant);
  readActions(context, assistant, main);
  readTools(context, assistant, main);
  noteServerNames(context, assistant, main);
  readSkills(context, assistant, main);
  readTeam(context, assistant, main);
  readAccess(context, assistant, main, copies);
  settleByRules(context, main, AGENT_RULES, assistant);

  settleHistories(context, assistant, main, [
    ...[main, ...copies].map(record => ({ record, at: '/versions' })),
    ...histories.map(record => ({ record, at: '' }))
  ]);
  for (const copy of copies) settleCopy(context, assistant, main, copy);
  noteUploads(ledger, assistant);
}

function readInstructions(context, assistant, main) {
  const { ledger } = context;
  const agent = main.value;
  const linked = agent.instructionsPrompt;
  const prompt = isObject(linked) ? findPrompt(context, linked) : null;
  if (prompt) {
    assistant.instructions = prompt.text;
    prompt.used = true;
    const entry = ledger.claim(prompt.path, prompt.at, {
      assistant: assistant.key,
      slot: 'instructions',
      what: 'Instructions (from a linked prompt)'
    });
    if (!entry) {
      ledger.note({
        assistant: assistant.key,
        what: 'Instructions (from a linked prompt)',
        outcome: 'moved',
        file: prompt.path,
        to: 'app › system',
        why: 'The same prompt is used by more than one assistant.'
      });
    }
    settle(context, assistant, main, '/instructions', {
      ...info('Instructions typed in the agent', 'LibreChat used the linked prompt instead.')
    });
    settle(context, assistant, main, '/instructionsPrompt', {
      what: 'Link to a prompt',
      outcome: 'changed',
      why: 'The app has a copy of the text. Later changes of the prompt do not reach it.'
    });
  } else {
    claim(context, assistant, main, '/instructions', 'instructions', 'Instructions');
    if (!isEmpty(linked)) {
      settle(
        context,
        assistant,
        main,
        '/instructionsPrompt',
        lost(
          'Instructions from a linked prompt',
          `LibreChat used this prompt as the instructions${linked.source === 'langfuse' ? ' (kept in Langfuse)' : ''}, but ${
            linked.restricted
              ? 'the person who made the export may not see it'
              : 'its text is not in the export'
          }. ${
            isText(agent.instructions)
              ? 'The app got the text typed in the agent, which LibreChat did not use.'
              : 'The app has no instructions.'
          } Copy the text of the prompt into the app.`
        )
      );
    }
  }
  // With rights to view only, LibreChat leaves the field out and says nothing about it.
  if (!('instructions' in agent) && !linked && !('__v' in agent)) {
    assistant.partial = true;
    ledger.note({
      assistant: assistant.key,
      file: main.path,
      what: 'Instructions, files and all else that only editors see',
      why: 'This file is a list or was made by someone who may only view the assistant, and LibreChat leaves the instructions and the files out then. Do not use this app yet. Export the agent again (/api/agents/{id}/expanded) as someone who may edit it.'
    });
  }
  notePlaceholders(ledger, assistant);
}

/**
 * LibreChat's placeholders, in any case, and what iHub writes. The values look
 * a little different there.
 */
const PLACEHOLDERS = {
  current_date: '{{date_iso}} ({{day_of_week}})',
  current_datetime: '{{date_iso}} {{time}} ({{day_of_week}})',
  iso_datetime: '{{date_iso}} {{time}}',
  current_user: '{{user_name}}',
  librechat_user_name: '{{user_name}}',
  librechat_user_email: '{{user_email}}'
};
const PLACEHOLDER = /{{\s*(librechat_user_[a-z]+)\s*}}/gi;

/** `toIhub` replaces those iHub has. The others need a person. */
export function notePlaceholders(ledger, assistant) {
  const texts = [assistant.instructions, ...assistant.starters.map(({ text }) => text)];
  const found = texts.flatMap(text => [...plainText(text).matchAll(PLACEHOLDER)]);
  for (const text of new Set(
    found.filter(([, name]) => !ihubPlaceholder(name, PLACEHOLDERS)).map(([whole]) => whole)
  )) {
    ledger.note({
      assistant: assistant.key,
      what: `Placeholder ${text}`,
      outcome: 'manual',
      why: 'iHub has no such value. Remove it from the app.'
    });
  }
}

export function readModel(context, assistant, record, providerKey) {
  if (assistant.model) claim(context, assistant, record, '/model', 'model', 'Model');
  const provider = record.value[providerKey];
  const kind = record.value.endpointType;
  settle(
    context,
    assistant,
    record,
    pointer(providerKey),
    manual(
      `Provider of the model: ${inWords('', provider ?? '')}`,
      'The name of the provider in LibreChat. In iHub, the provider belongs to the model. An admin connects it if no model of it is there yet.'
    )
  );
  settle(
    context,
    assistant,
    record,
    '/endpointType',
    info(
      `Kind of provider: ${inWords('', kind ?? '')}`,
      kind === 'custom'
        ? 'An OpenAI-compatible service with an address of its own, set in librechat.yaml.'
        : 'How LibreChat talks to the provider. In iHub this belongs to the model.'
    )
  );
}

export function readParameters(context, assistant, record, at) {
  const parameters = context.ledger.valueAt(record.path, record.at + at);
  if (!isObject(parameters)) return;
  if (!isEmpty(parameters.temperature)) assistant.temperature = parameters.temperature;
  claim(context, assistant, record, `${at}/temperature`, 'temperature', 'Temperature');
  if (parameters.web_search === true) assistant.capabilities.webSearch = true;
  if (parameters.web_search === false) {
    settle(context, assistant, record, `${at}/web_search`, info('Web search of the model', OFF));
  } else if (parameters.web_search === true) {
    claim(context, assistant, record, `${at}/web_search`, 'capability:webSearch', 'Web search', {
      reference: true
    });
  }
  if (at && parameters.model === assistant.model) {
    settle(
      context,
      assistant,
      record,
      `${at}/model`,
      info('Second copy of the model', 'The same as the model of the assistant.')
    );
  }
  for (const key of THINKING_KEYS) {
    const level = parameters[key];
    if (level === 'none')
      settle(context, assistant, record, `${at}/${key}`, info('Thinking level', OFF));
    else if (isText(level) && (!assistant.thinkingLevel || assistant.thinkingLevel === level)) {
      assistant.thinkingLevel = level;
      claim(context, assistant, record, `${at}/${key}`, 'thinkingLevel', 'Thinking level');
    } else {
      settle(
        context,
        assistant,
        record,
        `${at}/${key}`,
        lost('Second thinking level', `The app has one level, "${assistant.thinkingLevel}".`)
      );
    }
  }
  settleByRules(context, record, PARAMETER_RULES, assistant, { at });
}

/** Whether people may attach files is a setting of the LibreChat server, not of an agent. */
export function noteUploads(ledger, assistant) {
  const { fileUpload, codeInterpreter } = assistant.capabilities;
  if (fileUpload || codeInterpreter) return;
  ledger.note({
    assistant: assistant.key,
    what: 'Attaching files in the chat',
    outcome: 'manual',
    why: 'LibreChat allows it for every assistant unless "fileConfig" in librechat.yaml says otherwise. It is off in the app: switch on the upload if people need it.'
  });
}

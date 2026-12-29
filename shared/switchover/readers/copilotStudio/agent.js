// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { pointer } from '../../ledger.js';
import { each, isObject } from './load.js';

/**
 * An agent itself: its record, its settings, and its instructions. Those
 * live in one of two places, depending on the kind of agent: in a component
 * of its own (`GptComponentMetadata`) or in the settings (`agentSettings`).
 *
 * @module shared/switchover/readers/copilotStudio/agent
 */

const LANGUAGES = {
  1031: 'German',
  1033: 'English',
  1036: 'French',
  1040: 'Italian',
  3082: 'Spanish',
  1043: 'Dutch',
  1045: 'Polish',
  1046: 'Portuguese (Brazil)',
  1041: 'Japanese',
  2052: 'Chinese'
};

const SIGN_IN = {
  0: 'not stated',
  1: 'no sign-in',
  2: 'sign-in with Microsoft',
  3: 'sign-in with Microsoft Entra ID, set up by hand',
  4: 'sign-in with another service (OAuth)',
  None: 'no sign-in',
  Integrated: 'sign-in with Microsoft',
  CustomAzureActiveDirectory: 'sign-in with Microsoft Entra ID, set up by hand',
  GenericOAuth2: 'sign-in with another service (OAuth)'
};
const POLICY = {
  Any: 'everyone',
  AnyMultiTenant: 'everyone, other organisations too',
  ChatbotReaders: 'people the agent was shared with',
  GroupMembership: 'chosen groups'
};

export const info = (context, assistant, [file, at], what, why = '') =>
  context.ledger.settle(file, at, { assistant: assistant?.key, what, outcome: 'info', why });

const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  value === '{}' ||
  (typeof value === 'object' && Object.keys(value).length === 0);

/** A stated fate. An empty value has none: nothing can be lost with it. */
export function fate(context, assistant, [file, at], what, outcome, why, more) {
  if (isEmpty(context.ledger.valueAt(file, at)))
    return info(context, assistant, [file, at], what, 'Empty.');
  return context.ledger.settle(file, at, {
    assistant: assistant?.key,
    what,
    outcome,
    why,
    ...more
  });
}

/**
 * Values from many files that make one line of the report, such as the
 * standard topics of an agent. `slot` is a name for the line.
 */
export function together(context, assistant, slot, places, what, outcome, why) {
  const { ledger } = context;
  const key = assistant?.key ?? null;
  for (const [file, at] of places) {
    ledger.claim(file, at, { assistant: key, slot, what, reference: true });
  }
  ledger.resolve(key, slot, { outcome, why });
}

const OFF = 'Switched off.';

/** A switch: off is nothing to report, on is what `why` says. */
function flag(context, assistant, place, value, what, outcome, why) {
  if (value === undefined) return;
  if (value === false || value === null) info(context, assistant, place, what, OFF);
  else fate(context, assistant, place, what, outcome, why);
}

function capability(context, assistant, [file, at], name, what, value) {
  if (typeof value !== 'boolean') return;
  assistant.capabilities[name] = assistant.capabilities[name] || value;
  context.ledger.claim(file, at, {
    assistant: assistant.key,
    slot: `capability:${name}`,
    what,
    reference: true
  });
}

/** Name, sign-in, picture and bookkeeping: `bot.xml`, or the top of `settings.mcs.yml`. */
export function readRecord(context, assistant, bot) {
  const { ledger } = context;
  if (!bot.record) return;
  const { file, at, value } = bot.record;
  const get = (xml, yaml) => (value[xml] !== undefined ? [value[xml], xml] : [value[yaml], yaml]);
  ledger.claim(bot.nameAt[0], bot.nameAt[1], {
    assistant: assistant.key,
    slot: 'name',
    what: 'Name'
  });

  const [mode, modeKey] = get('authenticationmode', 'authenticationMode');
  const [, triggerKey] = get('authenticationtrigger', 'authenticationTrigger');
  const [policy, policyKey] = get('accesscontrolpolicy', 'accessControlPolicy');
  const [groups, groupsKey] = get('authorizedsecuritygroupids', 'authorizedSecurityGroupIds');
  assistant.access = [
    SIGN_IN[mode] || (mode === undefined ? '' : `sign-in "${mode}"`),
    POLICY[policy] || policy || 'the export does not say for whom',
    !isEmpty(groups) && `Microsoft Entra groups ${[groups].flat().join(', ')}`
  ]
    .filter(Boolean)
    .join(', ');
  for (const [key, what] of [
    [modeKey, 'Sign-in and access'],
    [triggerKey, 'Sign-in and access'],
    [policyKey, 'Sign-in and access'],
    [groupsKey, 'Sign-in and access']
  ]) {
    ledger.claim(file, `${at}/${key}`, {
      assistant: assistant.key,
      slot: 'access',
      what,
      reference: true
    });
  }
  fate(
    context,
    assistant,
    [file, `${at}/authenticationconfiguration`],
    'Own sign-in settings',
    'lost',
    'People sign in to iHub the way iHub is set up. The sign-in of the agent is not needed any more.',
    { secret: true }
  );
  fate(
    context,
    assistant,
    [file, `${at}/iconbase64`],
    'Picture',
    'lost',
    'iHub apps use an icon and a colour. Choose them in the app editor.'
  );
  info(
    context,
    assistant,
    [file, `${at}/language`],
    `Language: ${LANGUAGES[value.language] || value.language}`
  );
  for (const [key, what] of [
    ['@schemaname', 'Name inside Power Platform'],
    ['schemaName', 'Name inside Power Platform'],
    ['synchronizationstatus', 'When it was last published'],
    ['template', 'Template it was made from'],
    ['agentlifecycle', 'Bookkeeping of Power Platform'],
    ['runtimeprovider', 'Bookkeeping of Power Platform'],
    ['iscustomizable', 'Bookkeeping of Power Platform'],
    ['timezoneruleversionnumber', 'Bookkeeping of Power Platform']
  ]) {
    info(context, assistant, [file, `${at}/${key}`], what);
  }
}

/** `configuration.json`, or `configuration` of `settings.mcs.yml`. */
export function readConfiguration(context, assistant, bot, { hasMicrosoftSources }) {
  if (!bot.config) return;
  const { ledger } = context;
  const { file, at, value } = bot.config;
  const place = path => [file, at + path];

  const settings = isObject(value.settings) ? value.settings : {};
  if (settings.GenerativeActionsEnabled === false) {
    fate(
      context,
      assistant,
      place('/settings/GenerativeActionsEnabled'),
      'Answers by topics only',
      'changed',
      'The agent picked a topic by its trigger phrases and searched its knowledge only when none fitted. In iHub the model answers every question itself.'
    );
  } else {
    info(
      context,
      assistant,
      place('/settings/GenerativeActionsEnabled'),
      'The model decides which tool or source to use',
      'The same in iHub.'
    );
  }
  for (const [key, setting] of Object.entries(settings)) {
    if (key === 'GenerativeActionsEnabled') continue;
    if (key === 'SmartTaskCompletionEnabled' || key === 'WorkIqAddedByDefault') {
      flag(
        context,
        assistant,
        place(`/settings${pointer(key)}`),
        setting,
        key === 'WorkIqAddedByDefault' ? 'Work IQ' : 'Smart task completion',
        'lost',
        key === 'WorkIqAddedByDefault'
          ? 'It let the agent look into the Microsoft 365 data of each person. iHub has no access to it.'
          : 'A setting of the way Copilot Studio plans its steps. iHub has no counterpart.'
      );
    } else if (setting === false) {
      info(context, assistant, place(`/settings${pointer(key)}`), `Setting ${key}`, OFF);
    }
  }

  each(value.channels, '/channels').forEach(([channel, channelAt]) => {
    const name = channel?.channelId || 'without a name';
    const teams = /teams/i.test(name);
    fate(
      context,
      assistant,
      place(`${channelAt}/channelId`),
      `Published to ${teams ? 'Microsoft Teams' : name}`,
      teams ? 'manual' : 'lost',
      teams
        ? 'iHub has its own Teams app, which an administrator can install. People find the app there.'
        : 'People open an iHub app in iHub. Tell them where to find it.'
    );
    info(context, assistant, place(`${channelAt}/$kind`), 'Kind of record');
    info(context, assistant, place(`${channelAt}/kind`), 'Kind of record');
  });

  flag(
    context,
    assistant,
    place('/isAgentConnectable'),
    value.isAgentConnectable,
    'Other agents may call this one',
    'manual',
    'iHub offers its apps to other agents through its MCP gateway. An administrator has to switch that on.'
  );
  flag(
    context,
    assistant,
    place('/isTelephonyEnabled'),
    value.isTelephonyEnabled,
    'Phone calls',
    'lost',
    'An iHub app cannot be reached by phone.'
  );
  for (const key of ['publishOnCreate', 'publishOnImport', 'isLightweightBot', 'categories']) {
    info(context, assistant, place(`/${key}`), 'Bookkeeping of Power Platform');
  }
  info(
    context,
    assistant,
    place('/gPTSettings/defaultSchemaName'),
    'Where the instructions are kept'
  );
  info(context, assistant, place('/recognizer/$kind'), 'Kind of agent');
  info(context, assistant, place('/recognizer/kind'), 'Kind of agent');
  for (const path of [
    '',
    '/gPTSettings',
    '/aISettings',
    '/agentSettings',
    '/agentSettings/model'
  ]) {
    info(context, assistant, place(`${path}/$kind`), 'Kind of record');
  }

  const ai = isObject(value.aISettings) ? value.aISettings : {};
  if (ai.useModelKnowledge === false) {
    fate(
      context,
      assistant,
      place('/aISettings/useModelKnowledge'),
      'Answers from its own sources only',
      'lost',
      'General knowledge of the model was switched off. iHub has no such switch: add a sentence to the instructions, such as "Answer only from the files and tools of this app".'
    );
  } else {
    info(
      context,
      assistant,
      place('/aISettings/useModelKnowledge'),
      'General knowledge of the model allowed',
      'The same in iHub.'
    );
  }
  capability(
    context,
    assistant,
    place('/aISettings/isFileAnalysisEnabled'),
    'fileUpload',
    'People can attach files',
    ai.isFileAnalysisEnabled
  );
  if (hasMicrosoftSources) {
    flag(
      context,
      assistant,
      place('/aISettings/isSemanticSearchEnabled'),
      ai.isSemanticSearchEnabled,
      'Better search in Microsoft 365',
      'lost',
      'It belonged to the SharePoint and Microsoft 365 sources, which are not moved.'
    );
  } else {
    info(
      context,
      assistant,
      place('/aISettings/isSemanticSearchEnabled'),
      'Better search in Microsoft 365',
      'The agent has no Microsoft 365 source.'
    );
  }
  if (ai.contentModeration) {
    fate(
      context,
      assistant,
      place('/aISettings/contentModeration'),
      `Content moderation: ${ai.contentModeration}`,
      'lost',
      'An iHub app has no such level. The filters of the model provider apply.'
    );
  }
  flag(
    context,
    assistant,
    place('/aISettings/optInUseLatestModels'),
    ai.optInUseLatestModels,
    'Always the newest model',
    'lost',
    'In iHub an administrator chooses the models.'
  );

  const agent = isObject(value.agentSettings) ? value.agentSettings : {};
  const base = '/agentSettings';
  if (typeof agent.model?.series === 'string') {
    assistant.model = agent.model.series;
    ledger.claim(file, `${at}${base}/model/series`, {
      assistant: assistant.key,
      slot: 'model',
      what: 'Model',
      reference: true
    });
  }
  capability(
    context,
    assistant,
    place(`${base}/web/enableWebSearch`),
    'webSearch',
    'Web search',
    agent.web?.enableWebSearch
  );
  readSegments(context, assistant, file, `${at}${base}/instructions`, agent.instructions);
  each(agent.a2A?.skills, `${base}/a2A/skills`).forEach(([skill, skillAt]) => {
    const what = `How it introduces itself to other agents: ${skill?.name || ''}`;
    for (const key of ['name', 'description']) {
      fate(
        context,
        assistant,
        place(`${skillAt}/${key}`),
        what,
        'lost',
        'iHub introduces an app to other agents with its name and description only.'
      );
    }
    info(context, assistant, place(`${skillAt}/id`), 'ID');
    info(context, assistant, place(`${skillAt}/$kind`), 'Kind of record');
  });
  for (const path of ['/web', '/a2A', '/instructions']) {
    info(context, assistant, place(`${base}${path}/$kind`), 'Kind of record');
  }
}

/** Instructions in pieces. Only fixed text is known; another piece is named as a loss. */
function readSegments(context, assistant, file, at, instructions) {
  const segments = each(instructions?.segments, `${at}/segments`);
  if (segments.length === 0) return;
  const isText = segment => typeof segment?.value === 'string';
  const text = segments
    .filter(([segment]) => isText(segment))
    .map(([segment]) => segment.value)
    .join('');
  assistant.instructions = text;
  segments.forEach(([segment, segmentAt], index) => {
    if (isText(segment)) {
      context.ledger.claim(file, `${segmentAt}/value`, {
        assistant: assistant.key,
        slot: 'instructions',
        what: 'Instructions',
        expect: text
      });
      info(context, assistant, [file, `${segmentAt}/$kind`], 'Kind of record');
      info(context, assistant, [file, `${segmentAt}/kind`], 'Kind of record');
    } else {
      context.ledger.note({
        assistant: assistant.key,
        what: `Piece ${index + 1} of the instructions`,
        file,
        why: `The instructions hold a piece that is not text (${segment?.$kind || segment?.kind || 'unknown'}). It is missing from the text in iHub. Compare with Copilot Studio.`
      });
    }
  });
}

const MICROSOFT_365 = {
  searchTeams: 'Search in Teams messages',
  searchOneDriveAndSharePoint: 'Search in OneDrive and SharePoint',
  searchEmails: 'Search in e-mails',
  searchMeetings: 'Search in meetings',
  searchPeople: 'Search for people',
  searchPeopleIncludeRelatedContent: 'Search for people with their content'
};

/**
 * `GptComponentMetadata`: the instructions and what stands with them. A child
 * agent has the same under `settings`.
 */
export function readInstructions(context, assistant, file, at, value) {
  const { ledger } = context;
  if (!isObject(value)) return;
  const place = path => [file, at + path];
  const claim = (path, slot, what, more) =>
    ledger.claim(file, at + path, { assistant: assistant.key, slot, what, ...more });

  if (typeof value.instructions === 'string' && value.instructions) {
    assistant.instructions = [assistant.instructions, value.instructions]
      .filter(Boolean)
      .join('\n\n');
  }
  if (typeof value.responseInstructions === 'string' && value.responseInstructions.trim()) {
    assistant.instructions = [assistant.instructions, value.responseInstructions]
      .filter(Boolean)
      .join('\n\n');
    ledger.note({
      assistant: assistant.key,
      what: 'Instructions for the form of answers',
      outcome: 'info',
      file,
      why: 'Copilot Studio keeps them in a second field. In iHub they stand at the end of the instructions.'
    });
    claim('/responseInstructions', 'instructions', 'Instructions for the form of answers');
  }
  if (typeof value.instructions === 'string')
    claim('/instructions', 'instructions', 'Instructions');

  each(value.conversationStarters, '/conversationStarters').forEach(([starter, starterAt]) => {
    if (typeof starter?.text !== 'string') return;
    const slot = `starter:${assistant.starters.length}`;
    assistant.starters.push({ title: starter.title, text: starter.text });
    claim(`${starterAt}/text`, slot, 'Conversation starter');
    claim(`${starterAt}/title`, slot, 'Conversation starter', { reference: true });
  });

  const can = isObject(value.gptCapabilities) ? value.gptCapabilities : {};
  const inCan = key => place(`/gptCapabilities/${key}`);
  capability(context, assistant, inCan('webBrowsing'), 'webSearch', 'Web search', can.webBrowsing);
  capability(
    context,
    assistant,
    inCan('codeInterpreter'),
    'codeInterpreter',
    'Code interpreter',
    can.codeInterpreter
  );
  capability(
    context,
    assistant,
    inCan('generateImages'),
    'imageGeneration',
    'Image generation',
    can.generateImages
  );
  for (const [key, what] of Object.entries(MICROSOFT_365)) {
    flag(
      context,
      assistant,
      inCan(key),
      can[key],
      what,
      'lost',
      'It searched the Microsoft 365 data of the person who asks. An iHub app has no access to it.'
    );
  }

  readSourceChoice(context, assistant, place('/knowledgeSources'), value.knowledgeSources);
  readSourceChoice(
    context,
    assistant,
    place('/fileSearchDataSource'),
    value.fileSearchDataSource?.searchFilesMode
  );

  if (value.defaultResponseMode === 'ThinkDeeper') {
    assistant.thinkingLevel = 'high';
    claim('/defaultResponseMode', 'thinkingLevel', 'Response mode: think deeper', {
      reference: true
    });
  } else if (value.defaultResponseMode === 'Auto') {
    info(context, assistant, place('/defaultResponseMode'), 'Response mode: automatic');
  } else {
    fate(
      context,
      assistant,
      place('/defaultResponseMode'),
      `Response mode: ${value.defaultResponseMode}`,
      'lost',
      'In iHub, quick or thorough answers come with the model. Pick a fitting one for this app.'
    );
  }
  const model = value.aISettings?.model;
  if (typeof model?.modelNameHint === 'string' && model.modelNameHint) {
    assistant.model = model.modelNameHint;
    claim('/aISettings/model/modelNameHint', 'model', 'Model', { reference: true });
  }
  if (typeof model?.kind === 'string') {
    info(context, assistant, place('/aISettings/model/kind'), 'Which list the model comes from');
  }
  if (isObject(value.inputType) || isObject(value.outputType)) {
    for (const key of ['inputType', 'outputType']) {
      fate(
        context,
        assistant,
        place(`/${key}`),
        'Values it exchanges with other agents',
        'lost',
        'An iHub app only gets what the person writes.'
      );
    }
  }
  info(context, assistant, place('/kind'), 'Kind of record');
}

/** Whether an agent searches all its sources or a chosen few. */
function readSourceChoice(context, assistant, place, choice) {
  if (!isObject(choice)) return;
  if (/^SearchAll/.test(choice.kind)) {
    info(context, assistant, place, 'Searches all its sources', 'The same in iHub.');
  } else if (/^SearchSpecific/.test(choice.kind)) {
    fate(
      context,
      assistant,
      place,
      'Searches chosen sources only',
      'changed',
      'The agent used only some of its sources. The iHub app searches all files and pages of its project; take out what it must not use.'
    );
  } else if (/^DoNotSearch/.test(choice.kind)) {
    fate(
      context,
      assistant,
      place,
      'Does not search its files',
      'changed',
      'The agent had files but did not search them itself. The iHub app does; take them out of the project if that is not wanted.'
    );
  }
}

/** What iHub fills in by itself, and what differs, for the placeholders with a counterpart. */
const COUNTERPART = [
  [/^System\.User\.Language$/i, '{{locale}}', 'It is a language code such as "de".'],
  [/^System\.User\.DisplayName$/i, '{{user_name}}'],
  [/^System\.User\.FirstName$/i, '{{user_name}}', 'It is the full name.'],
  [/^System\.User\.(Email|PrincipalName)$/i, '{{user_email}}'],
  [/^(Today\(\)|Text\(\s*Today\(\)\s*(,[^()]*)?\))$/i, '{{date}}'],
  [/^(Now\(\)|Text\(\s*Now\(\)\s*(,[^()]*)?\))$/i, '{{date}} {{time}}']
];

/**
 * Power Fx in a text: `{System.User.Language}`, `{Topic.Components.Actions.'…'.DisplayName}`,
 * `{Text(Today())}`. The name of a part never changes from chat to chat, so it
 * is written into the text, as Copilot Studio does before the model reads it.
 * One that iHub fills in as well gets the name it has in iHub. Every other one stays as it is and gets a line on what to do.
 */
export function readPlaceholders(context, assistant, nameOf) {
  const seen = new Set();
  const pattern =
    /\{+\s*((?:System|Topic|Global|Env|Bot)\.(?:'[^']*'|[^{}'])*|[A-Za-z]+\((?:"[^"]*"|[^{}"])*\))\s*\}+/g;
  for (const [whole, inner] of (assistant.instructions || '').matchAll(pattern)) {
    if (seen.has(whole)) continue;
    seen.add(whole);
    const reference = /^Topic\.Components\.(\w+)\.'([^']+)'/.exec(inner);
    const [, filled, differs] = COUNTERPART.find(([test]) => test.test(inner.trim())) ?? [];
    const name = reference && /\.DisplayName$/i.test(inner.trim()) && nameOf(reference[2]);
    if (name) {
      assistant.instructions = assistant.instructions.replaceAll(whole, () => name);
      context.ledger.note({
        assistant: assistant.key,
        what: `Instructions: ${whole}`,
        outcome: 'changed',
        why: `Now reads "${name}", the name Copilot Studio puts here as well. If that part was not moved, take the sentence out.`
      });
      continue;
    }
    if (filled) {
      assistant.instructions = assistant.instructions.replaceAll(whole, () => filled);
      context.ledger.note({
        assistant: assistant.key,
        what: `Placeholder ${whole}`,
        outcome: 'changed',
        why: [`Now ${filled}, which iHub fills in for each chat.`, differs]
          .filter(Boolean)
          .join(' ')
      });
      continue;
    }
    let why;
    if (reference) {
      why =
        'Copilot Studio puts the name of a part of the agent here, but this export does not hold that part. Take the sentence out or write what it meant.';
    } else if (/^System\.Bot\.Name$/i.test(inner.trim())) {
      why = `Copilot Studio puts the name of the agent here. iHub does not. Write "${assistant.name}" instead.`;
    } else {
      why =
        'Copilot Studio fills this in for each chat. iHub has no counterpart and leaves it as it is. Write out what it meant.';
    }
    ledgerNote(context, assistant, `Placeholder ${whole}`, why);
  }
}

function ledgerNote(context, assistant, what, why) {
  context.ledger.note({ assistant: assistant.key, what, outcome: 'manual', why });
}

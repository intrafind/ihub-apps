// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { leavesOf, plainText, pointer } from '../../ledger.js';
import { formulasIn } from './formulas.js';
import { each, isObject } from './load.js';

/**
 * An agent itself: its record, its settings, and its instructions. Those
 * live in one of two places, depending on the kind of agent: in a component
 * of its own (`GptComponentMetadata`) or in the settings (`agentSettings`).
 *
 * @module shared/switchover/readers/copilotStudio/agent
 */

const LANGUAGES = {
  1031: say`German`,
  1033: say`English`,
  1036: say`French`,
  1040: say`Italian`,
  3082: say`Spanish`,
  1043: say`Dutch`,
  1045: say`Polish`,
  1046: say`Portuguese (Brazil)`,
  1041: say`Japanese`,
  2052: say`Chinese`,
  1025: say`Arabic`,
  1028: say`Chinese (traditional)`,
  1029: say`Czech`,
  1030: say`Danish`,
  1032: say`Greek`,
  1035: say`Finnish`,
  1038: say`Hungarian`,
  1042: say`Korean`,
  1044: say`Norwegian`,
  1048: say`Romanian`,
  1049: say`Russian`,
  1053: say`Swedish`,
  1055: say`Turkish`,
  1058: say`Ukrainian`,
  2070: say`Portuguese (Portugal)`
};

const SIGN_IN = {
  0: say`not stated`,
  1: say`no sign-in`,
  2: say`sign-in with Microsoft`,
  3: say`sign-in with Microsoft Entra ID, set up by hand`,
  4: say`sign-in with another service (OAuth)`,
  None: say`no sign-in`,
  Integrated: say`sign-in with Microsoft`,
  CustomAzureActiveDirectory: say`sign-in with Microsoft Entra ID, set up by hand`,
  GenericOAuth2: say`sign-in with another service (OAuth)`
};
const POLICY = {
  Any: 'everyone',
  AnyMultiTenant: say`everyone, other organisations too`,
  ChatbotReaders: say`people the agent was shared with`,
  GroupMembership: say`chosen groups`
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
    return info(context, assistant, [file, at], what, say`Empty.`);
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

const OFF = say`Switched off.`;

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
    what: say`Name`
  });

  const [mode, modeKey] = get('authenticationmode', 'authenticationMode');
  const [, triggerKey] = get('authenticationtrigger', 'authenticationTrigger');
  const [policy, policyKey] = get('accesscontrolpolicy', 'accessControlPolicy');
  const [groups, groupsKey] = get('authorizedsecuritygroupids', 'authorizedSecurityGroupIds');
  assistant.access = joined(
    [
      SIGN_IN[mode] || (mode === undefined ? '' : say`sign-in "${mode}"`),
      POLICY[policy] || policy || say`the export does not say for whom`,
      !isEmpty(groups) && say`Microsoft Entra groups ${[groups].flat().join(', ')}`
    ],
    ', '
  );
  for (const [key, what] of [
    [modeKey, say`Sign-in and access`],
    [triggerKey, say`Sign-in and access`],
    [policyKey, say`Sign-in and access`],
    [groupsKey, say`Sign-in and access`]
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
    say`Own sign-in settings`,
    'lost',
    say`People sign in to iHub the way iHub is set up. The sign-in of the agent is not needed any more.`,
    { secret: true }
  );
  fate(
    context,
    assistant,
    [file, `${at}/iconbase64`],
    say`Picture`,
    'lost',
    say`iHub apps use an icon and a colour. Choose them in the app editor.`
  );
  info(
    context,
    assistant,
    [file, `${at}/language`],
    say`Language: ${LANGUAGES[value.language] || value.language}`
  );
  settleExtras(context, assistant, file, at, value);
  for (const [key, what] of [
    ['@schemaname', say`Name inside Power Platform`],
    ['schemaName', say`Name inside Power Platform`],
    ['synchronizationstatus', say`When it was last published`],
    ['publishedOn', say`When it was last published`],
    ['template', say`Template it was made from`],
    ['agentlifecycle', say`Bookkeeping of Power Platform`],
    ['runtimeprovider', say`Bookkeeping of Power Platform`],
    ['iscustomizable', say`Bookkeeping of Power Platform`],
    ['timezoneruleversionnumber', say`Bookkeeping of Power Platform`]
  ]) {
    info(context, assistant, [file, `${at}/${key}`], what);
  }
}

/** Settings that stand in the record or in its configuration, by the age of the export. */
function settleExtras(context, assistant, file, at, value) {
  for (const key of Object.keys(value)) {
    const place = [file, at + pointer(key)];
    if (/^supportedLanguages$/i.test(key)) {
      const codes = leavesOf(value[key])
        .map(([, code]) => plainText(code))
        .filter(Boolean);
      const names = codes
        .flatMap(code => code.split(/[\s,;]+/))
        .map(code => LANGUAGES[code] || code);
      const what = say`More languages: ${joined(names, ', ')}`;
      info(
        context,
        assistant,
        place,
        what,
        say`An iHub app answers in the language of the question.`
      );
    } else if (/^botSpeechSettings$/i.test(key)) {
      const why = say`An iHub app cannot be reached by phone.`;
      fate(context, assistant, place, say`Voice of the agent`, 'lost', why);
    } else if (/^analyticsSettings$/i.test(key)) {
      const why = say`iHub has statistics of its own.`;
      info(context, assistant, place, say`Settings of the statistics`, why);
    } else if (/^(developerName|shortDescription)$/i.test(key)) {
      const why = say`Shown in the list of agents. iHub has no field for it.`;
      fate(context, assistant, place, say`Text in the list of agents (${key})`, 'lost', why);
    }
  }
}

/** `configuration.json`, or `configuration` of `settings.mcs.yml`. */
export function readConfiguration(context, assistant, bot, { hasMicrosoftSources }) {
  if (!bot.config) return;
  const { ledger } = context;
  const { file, at, value } = bot.config;
  const place = path => [file, at + path];

  settleExtras(context, assistant, file, at, value);
  const settings = isObject(value.settings) ? value.settings : {};
  if (settings.GenerativeActionsEnabled === false) {
    fate(
      context,
      assistant,
      place('/settings/GenerativeActionsEnabled'),
      say`Answers by topics only`,
      'changed',
      say`The agent picked a topic by its trigger phrases and searched its knowledge only when none fitted. In iHub the model answers every question itself.`
    );
  } else {
    info(
      context,
      assistant,
      place('/settings/GenerativeActionsEnabled'),
      say`The model decides which tool or source to use`,
      say`The same in iHub.`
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
        key === 'WorkIqAddedByDefault' ? say`Work IQ` : say`Smart task completion`,
        'lost',
        key === 'WorkIqAddedByDefault'
          ? say`It let the agent look into the Microsoft 365 data of each person. iHub has no access to it.`
          : say`A setting of the way Copilot Studio plans its steps. iHub has no counterpart.`
      );
    } else if (setting === false) {
      info(context, assistant, place(`/settings${pointer(key)}`), say`Setting ${key}`, OFF);
    }
  }

  each(value.channels, '/channels').forEach(([channel, channelAt]) => {
    const name = channel?.channelId;
    const teams = /teams/i.test(name);
    fate(
      context,
      assistant,
      place(`${channelAt}/channelId`),
      say`Published to ${teams ? 'Microsoft Teams' : name || say`without a name`}`,
      teams ? 'manual' : 'lost',
      teams
        ? say`iHub has its own Teams app, which an administrator can install. People find the app there.`
        : say`People open an iHub app in iHub. Tell them where to find it.`
    );
    info(context, assistant, place(`${channelAt}/$kind`), say`Kind of record`);
    info(context, assistant, place(`${channelAt}/kind`), say`Kind of record`);
  });

  flag(
    context,
    assistant,
    place('/isAgentConnectable'),
    value.isAgentConnectable,
    say`Other agents may call this one`,
    'manual',
    say`iHub offers its apps to other agents through its MCP gateway. An administrator has to switch that on.`
  );
  flag(
    context,
    assistant,
    place('/isTelephonyEnabled'),
    value.isTelephonyEnabled,
    say`Phone calls`,
    'lost',
    say`An iHub app cannot be reached by phone.`
  );
  for (const key of ['publishOnCreate', 'publishOnImport', 'isLightweightBot', 'categories']) {
    info(context, assistant, place(`/${key}`), say`Bookkeeping of Power Platform`);
  }
  info(
    context,
    assistant,
    place('/gPTSettings/defaultSchemaName'),
    say`Where the instructions are kept`
  );
  info(context, assistant, place('/recognizer/$kind'), say`Kind of agent`);
  info(context, assistant, place('/recognizer/kind'), say`Kind of agent`);
  for (const path of [
    '',
    '/gPTSettings',
    '/aISettings',
    '/agentSettings',
    '/agentSettings/model'
  ]) {
    info(context, assistant, place(`${path}/$kind`), say`Kind of record`);
  }

  const ai = isObject(value.aISettings) ? value.aISettings : {};
  if (ai.useModelKnowledge === false) {
    fate(
      context,
      assistant,
      place('/aISettings/useModelKnowledge'),
      say`Answers from its own sources only`,
      'lost',
      say`General knowledge of the model was switched off. iHub has no such switch: add a sentence to the instructions, such as "Answer only from the files and tools of this app".`
    );
  } else {
    info(
      context,
      assistant,
      place('/aISettings/useModelKnowledge'),
      say`General knowledge of the model allowed`,
      say`The same in iHub.`
    );
  }
  capability(
    context,
    assistant,
    place('/aISettings/isFileAnalysisEnabled'),
    'fileUpload',
    say`People can attach files`,
    ai.isFileAnalysisEnabled
  );
  if (hasMicrosoftSources) {
    flag(
      context,
      assistant,
      place('/aISettings/isSemanticSearchEnabled'),
      ai.isSemanticSearchEnabled,
      say`Better search in Microsoft 365`,
      'lost',
      say`It belonged to the SharePoint and Microsoft 365 sources, which are not moved.`
    );
  } else {
    info(
      context,
      assistant,
      place('/aISettings/isSemanticSearchEnabled'),
      say`Better search in Microsoft 365`,
      say`The agent has no Microsoft 365 source.`
    );
  }
  if (ai.contentModeration) {
    fate(
      context,
      assistant,
      place('/aISettings/contentModeration'),
      say`Content moderation: ${ai.contentModeration}`,
      'lost',
      say`An iHub app has no such level. The filters of the model provider apply.`
    );
  }
  flag(
    context,
    assistant,
    place('/aISettings/optInUseLatestModels'),
    ai.optInUseLatestModels,
    say`Always the newest model`,
    'lost',
    say`In iHub an administrator chooses the models.`
  );

  const agent = isObject(value.agentSettings) ? value.agentSettings : {};
  const base = '/agentSettings';
  if (typeof agent.model?.series === 'string') {
    assistant.model = agent.model.series;
    ledger.claim(file, `${at}${base}/model/series`, {
      assistant: assistant.key,
      slot: 'model',
      what: say`Model`,
      reference: true
    });
  }
  capability(
    context,
    assistant,
    place(`${base}/web/enableWebSearch`),
    'webSearch',
    say`Web search`,
    agent.web?.enableWebSearch
  );
  readSegments(context, assistant, file, `${at}${base}/instructions`, agent.instructions);
  readStarters(
    context,
    assistant,
    file,
    `${at}${base}/conversationStarters`,
    agent.conversationStarters
  );
  readSettingsGreeting(context, assistant, place(`${base}/greetingText`), agent.greetingText);
  for (const path of ['', '/settings', base, `${base}/memory`]) {
    const memory = place(`${path}/enableMemory`);
    flag(
      context,
      assistant,
      memory,
      ledger.valueAt(...memory),
      say`Memory`,
      'lost',
      say`The agent remembered what people told it in earlier chats. An iHub app starts every chat afresh. What the agent remembered is not in the export.`
    );
  }
  each(agent.a2A?.skills, `${base}/a2A/skills`).forEach(([skill, skillAt]) => {
    const what = say`How it introduces itself to other agents: ${skill?.name || ''}`;
    for (const key of ['name', 'description']) {
      fate(
        context,
        assistant,
        place(`${skillAt}/${key}`),
        what,
        'lost',
        say`iHub introduces an app to other agents with its name and description only.`
      );
    }
    info(context, assistant, place(`${skillAt}/id`), say`ID`);
    info(context, assistant, place(`${skillAt}/$kind`), say`Kind of record`);
  });
  for (const path of ['/web', '/a2A', '/instructions', '/memory']) {
    info(context, assistant, place(`${base}${path}/$kind`), say`Kind of record`);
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
        what: say`Instructions`,
        expect: text
      });
      info(context, assistant, [file, `${segmentAt}/$kind`], say`Kind of record`);
      info(context, assistant, [file, `${segmentAt}/kind`], say`Kind of record`);
    } else if (/^StaticSegment$/.test(segment?.$kind ?? segment?.kind) && !segment.value) {
      // Fixed text that nobody has written yet.
      info(context, assistant, [file, segmentAt], say`Kind of record`);
    } else {
      context.ledger.note({
        assistant: assistant.key,
        what: say`Piece ${index + 1} of the instructions`,
        file,
        why: say`The instructions hold a piece that is not text (${segment?.$kind || segment?.kind || say`unknown`}). It is missing from the text in iHub. Compare with Copilot Studio.`
      });
    }
  });
}

/** `[{ title, text }]`: what people can click at the start of a chat. */
function readStarters(context, assistant, file, at, list) {
  each(list, at).forEach(([starter, starterAt]) => {
    const isText = typeof starter === 'string';
    const text = [isText ? starter : starter?.text, starter?.title].find(
      one => typeof one === 'string' && one.trim()
    );
    if (!text) return;
    const slot = `starter:${assistant.starters.length}`;
    const what = say`Conversation starter`;
    const claim = { assistant: assistant.key, slot, what };
    assistant.starters.push(isText ? { text } : { title: plainText(starter.title), text });
    if (isText) {
      context.ledger.claim(file, starterAt, claim);
      return;
    }
    context.ledger.claim(file, `${starterAt}/text`, claim);
    // A title that is no text stays "not recognised".
    if (typeof starter.title === 'string') {
      context.ledger.claim(file, `${starterAt}/title`, { ...claim, reference: true });
    }
    for (const key of ['$kind', 'kind', 'id']) {
      info(context, assistant, [file, `${starterAt}/${key}`], say`Kind of record`);
    }
  });
}

/** A greeting as iHub can show it, or `''`: a formula would stand there for everyone to see. */
export function greetingText(assistant, text) {
  const shown = text.replace(/(?<!\{)\{+\s*System\.Bot\.Name\s*\}+/gi, assistant.name || '');
  const brace = shown.indexOf('{');
  const hasFormula = brace >= 0 && shown.includes('}', brace);
  return hasFormula || shown.startsWith('=') ? '' : shown.trim() && shown;
}

function readSettingsGreeting(context, assistant, [file, at], text) {
  if (typeof text !== 'string') return;
  const shown = greetingText(assistant, text);
  if (shown) {
    assistant.greeting = shown;
    const what = say`Greeting`;
    context.ledger.claim(file, at, { assistant: assistant.key, slot: 'greeting', what });
    return;
  }
  fate(
    context,
    assistant,
    [file, at],
    say`Greeting`,
    'manual',
    say`It holds a placeholder that only Copilot Studio fills in. Write the greeting again in the app editor, without it.`
  );
}

const MICROSOFT_365 = {
  searchTeams: say`Search in Teams messages`,
  searchOneDriveAndSharePoint: say`Search in OneDrive and SharePoint`,
  searchEmails: say`Search in e-mails`,
  searchMeetings: say`Search in meetings`,
  searchPeople: say`Search for people`,
  searchPeopleIncludeRelatedContent: say`Search for people with their content`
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
      what: say`Instructions for the form of answers`,
      outcome: 'info',
      file,
      why: say`Copilot Studio keeps them in a second field. In iHub they stand at the end of the instructions.`
    });
    claim('/responseInstructions', 'instructions', say`Instructions for the form of answers`);
  }
  if (typeof value.instructions === 'string')
    claim('/instructions', 'instructions', say`Instructions`);

  readStarters(context, assistant, file, `${at}/conversationStarters`, value.conversationStarters);

  const can = isObject(value.gptCapabilities) ? value.gptCapabilities : {};
  const inCan = key => place(`/gptCapabilities/${key}`);
  capability(
    context,
    assistant,
    inCan('webBrowsing'),
    'webSearch',
    say`Web search`,
    can.webBrowsing
  );
  capability(
    context,
    assistant,
    inCan('codeInterpreter'),
    'codeInterpreter',
    say`Code interpreter`,
    can.codeInterpreter
  );
  capability(
    context,
    assistant,
    inCan('generateImages'),
    'imageGeneration',
    say`Image generation`,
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
      say`It searched the Microsoft 365 data of the person who asks. An iHub app has no access to it.`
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
    claim('/defaultResponseMode', 'thinkingLevel', say`Response mode: think deeper`, {
      reference: true
    });
  } else if (value.defaultResponseMode === 'Auto') {
    info(context, assistant, place('/defaultResponseMode'), say`Response mode: automatic`);
  } else {
    fate(
      context,
      assistant,
      place('/defaultResponseMode'),
      say`Response mode: ${value.defaultResponseMode}`,
      'lost',
      say`In iHub, quick or thorough answers come with the model. Pick a fitting one for this app.`
    );
  }
  const model = value.aISettings?.model;
  if (typeof model?.modelNameHint === 'string' && model.modelNameHint) {
    assistant.model = model.modelNameHint;
    claim('/aISettings/model/modelNameHint', 'model', say`Model`, { reference: true });
  }
  if (typeof model?.kind === 'string') {
    info(context, assistant, place('/aISettings/model/kind'), say`Which list the model comes from`);
  }
  if (isObject(value.inputType) || isObject(value.outputType)) {
    for (const key of ['inputType', 'outputType']) {
      fate(
        context,
        assistant,
        place(`/${key}`),
        say`Values it exchanges with other agents`,
        'lost',
        say`An iHub app only gets what the person writes.`
      );
    }
  }
  info(context, assistant, place('/kind'), say`Kind of record`);
}

/** Whether an agent searches all its sources or a chosen few. */
function readSourceChoice(context, assistant, place, choice) {
  if (!isObject(choice)) return;
  if (/^SearchAll/.test(choice.kind)) {
    info(context, assistant, place, say`Searches all its sources`, say`The same in iHub.`);
  } else if (/^SearchSpecific/.test(choice.kind)) {
    fate(
      context,
      assistant,
      place,
      say`Searches chosen sources only`,
      'changed',
      say`The agent used only some of its sources. The iHub app searches all files and pages of its project; take out what it must not use.`
    );
  } else if (/^DoNotSearch/.test(choice.kind)) {
    fate(
      context,
      assistant,
      place,
      say`Does not search its files`,
      'changed',
      say`The agent had files but did not search them itself. The iHub app does; take them out of the project if that is not wanted.`
    );
  }
}

/** What iHub fills in by itself, and what differs, for the placeholders with a counterpart. */
const COUNTERPART = [
  [/^System\.User\.Language$/i, '{{locale}}', say`It is a language code such as "de".`],
  [/^System\.User\.DisplayName$/i, '{{user_name}}'],
  [/^System\.User\.FirstName$/i, '{{user_name}}', say`It is the full name.`],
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
  const text = assistant.instructions || '';
  const formulas = formulasIn(text);
  const written = new Map();
  for (const { whole, inner } of formulas) {
    if (seen.has(whole)) continue;
    seen.add(whole);
    const reference = /^(?:Topic|System\.Bot)\.Components\.(\w+)\.'([^']+)'/.exec(inner.trim());
    const [, filled, differs] = COUNTERPART.find(([test]) => test.test(inner.trim())) ?? [];
    const name = reference && nameOf(reference[2]);
    if (name) {
      written.set(whole, name);
      context.ledger.note({
        assistant: assistant.key,
        what: say`Instructions: ${whole}`,
        outcome: 'changed',
        why: /\.DisplayName$/i.test(inner.trim())
          ? say`Now reads "${name}", the name Copilot Studio puts here as well. If that part was not moved, take the sentence out.`
          : say`It points to a part of the agent. Now reads "${name}", the name of that part. If it was not moved, take the sentence out.`
      });
      continue;
    }
    if (filled) {
      written.set(whole, filled);
      context.ledger.note({
        assistant: assistant.key,
        what: say`Placeholder ${whole}`,
        outcome: 'changed',
        why: joined([say`Now ${filled}, which iHub fills in for each chat.`, differs])
      });
      continue;
    }
    let why;
    if (reference) {
      why = say`Copilot Studio puts the name of a part of the agent here, but this export does not hold that part. Take the sentence out or write what it meant.`;
    } else if (/^System\.Bot\.Name$/i.test(inner.trim())) {
      why = say`Copilot Studio puts the name of the agent here. iHub does not. Write "${assistant.name}" instead.`;
    } else {
      why = say`Copilot Studio fills this in for each chat. iHub has no counterpart and leaves it as it is. Write out what it meant.`;
    }
    ledgerNote(context, assistant, say`Placeholder ${whole}`, why);
  }
  if (written.size === 0) return;
  const pieces = [];
  let from = 0;
  for (const { at, whole } of formulas) {
    pieces.push(text.slice(from, at), written.get(whole) ?? whole);
    from = at + whole.length;
  }
  assistant.instructions = pieces.join('') + text.slice(from);
  assistant.rewritten = say`Names and values stand in place of formulas now; each has a line of its own. All other text moved word for word.`;
}

function ledgerNote(context, assistant, what, why) {
  context.ledger.note({ assistant: assistant.key, what, outcome: 'manual', why });
}

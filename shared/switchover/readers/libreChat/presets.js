// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { pointer } from '../../ledger.js';
import { noteSharing } from './access.js';
import {
  newAssistant,
  notePlaceholders,
  noteUploads,
  readModel,
  readParameters
} from './agents.js';
import { settleCopy } from './copies.js';
import {
  CODING_WHY,
  OWNER_WHY,
  PARAMETER_RULES,
  PICTURE_WHY,
  claim,
  inWords,
  info,
  lost,
  manual,
  settle,
  settleByRules,
  settleMany,
  whenOn
} from './fates.js';
import { RESOURCES, takeFile } from './files.js';
import { readTools } from './tools.js';
import { isText, listOf, textOf } from './values.js';

/**
 * Presets, which become apps of their own.
 *
 * @module shared/switchover/readers/libreChat/presets
 */

export const PRESET_RULES = {
  ...PARAMETER_RULES,
  _id: () => info('Bookkeeping of LibreChat'),
  __v: () => info('Bookkeeping of LibreChat'),
  presetId: () => info('ID in LibreChat'),
  user: () => info('ID of the owner', OWNER_WHY),
  tenantId: () => info('Bookkeeping of LibreChat'),
  createdAt: () => info('Dates'),
  updatedAt: () => info('Dates'),
  order: () => info('Place in the list of presets'),
  defaultPreset: whenOn('Opened by default', 'People choose their app in iHub.'),
  isArchived: whenOn(
    'Archived',
    'It was archived in LibreChat. The app is active: delete it if nobody needs it.'
  ),
  tags: () => lost('Tags', 'An iHub app has no tags of this kind.'),
  codeApprovalMode: () => lost('Approval of commands', CODING_WHY),
  codeEnvironmentMode: () => lost('Code environment', CODING_WHY),
  codeWorkspaces: () => lost('Code environment', CODING_WHY),
  agentOptions: () => lost('Options of the old plugins mode', 'iHub has no plugins mode.'),
  userLabel: () => lost('Name of the person in the chat', 'iHub shows the name of the person.'),
  additional_instructions: () =>
    manual('Additional instructions', 'Add them to the instructions of the app by hand.'),
  context: () =>
    manual(
      'Context',
      'A text the model got with every question. Add it to the instructions by hand.'
    ),
  artifacts: () =>
    manual(
      'Artifacts',
      'Every app has a canvas page people can switch to. Document skills can be added to the app.'
    ),
  assistant_id: () =>
    lost(
      'Assistant kept at OpenAI',
      'The preset opens an assistant of the OpenAI account. LibreChat does not hold its instructions. Copy them from there.'
    ),
  iconURL: () => lost('Picture', PICTURE_WHY),
  examples: () =>
    lost(
      'Example answers',
      'The model saw these examples with every question. Add them to the instructions by hand.'
    )
};

export function readPreset(context, id, { main, copies }) {
  const { ledger } = context;
  const preset = main.value;
  if (isText(preset.agent_id) && !isText(preset.promptPrefix)) {
    settleShortcut(context, [main, ...copies], preset);
    return;
  }
  // `promptPrefix` is the field of the editor; two older ones can hold the same text.
  const texts = ['promptPrefix', 'instructions', 'system'].filter(key => isText(preset[key]));
  const nameKey = ['title', 'modelLabel', 'chatGptLabel'].find(key => isText(preset[key]));
  const assistant = newAssistant(context, id, {
    name: preset[nameKey],
    instructions: preset[texts[0]],
    greeting: isText(preset.greeting) ? preset.greeting : undefined,
    model: preset.model || undefined
  });
  for (const record of [main, ...copies]) record.owner = assistant;
  if (nameKey) claim(context, assistant, main, pointer(nameKey), 'name', 'Name');
  for (const key of ['modelLabel', 'chatGptLabel']) {
    if (key === nameKey) continue;
    settle(
      context,
      assistant,
      main,
      pointer(key),
      preset[key] === assistant.name
        ? info('Name above the answers', 'The same as the name.')
        : lost('Name above the answers', 'iHub shows the name of the app.')
    );
  }
  texts.forEach((key, index) => {
    if (index === 0) claim(context, assistant, main, pointer(key), 'instructions', 'Instructions');
    else {
      settle(
        context,
        assistant,
        main,
        pointer(key),
        preset[key] === assistant.instructions
          ? info('Second copy of the instructions', 'The same text as the one that was used.')
          : manual(
              `Second text of instructions (${key})`,
              'The preset holds two different texts. The first was used; add this one if it belongs to it.'
            )
      );
    }
  });
  notePlaceholders(ledger, assistant);
  claim(context, assistant, main, '/greeting', 'greeting', 'Greeting');
  readModel(context, assistant, main, 'endpoint');
  readParameters(context, assistant, main, '');
  listOf(preset.file_ids).forEach((file, index) => {
    if (isText(file)) {
      takeFile(context, assistant, main, file, `/file_ids/${index}`, RESOURCES.context);
    }
  });
  readTools(context, assistant, main);
  const specification = context.specs.get(preset.spec);
  settle(
    context,
    assistant,
    main,
    '/spec',
    lost(
      `Model specification ${inWords('', preset.spec ?? '')}`,
      specification
        ? `An admin had tied this preset to settings in librechat.yaml. See the lines "${specification}".`
        : 'An admin had tied this preset to settings in librechat.yaml. They are not in the export.'
    )
  );
  settleByRules(context, main, PRESET_RULES, assistant);
  assistant.access = 'only the person who made it';
  noteSharing(context, assistant);
  for (const copy of copies) settleCopy(context, assistant, main, copy);
  noteUploads(ledger, assistant);
}

/** A preset that only opens an agent is no assistant of its own. */
function settleShortcut(context, records, preset) {
  const name = context.names.get(preset.agent_id);
  for (const record of records) {
    settleMany(
      context,
      null,
      record,
      [
        '/title',
        '/agent_id',
        '/endpoint',
        '/endpointType',
        '/model',
        '/greeting',
        '/modelLabel',
        '/chatGptLabel',
        '/spec'
      ],
      lost(
        `Preset ${textOf(preset.title)}`.trim(),
        name
          ? `It only opens the agent "${name}", which is imported itself.`
          : 'It only opens an agent that is not in the export. Export that agent.'
      )
    );
    settleByRules(context, record, PRESET_RULES, null);
  }
}

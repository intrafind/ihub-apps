// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { pointer } from '../../ledger.js';
import { info, lost, manual, settleByRules, settleMany } from './fates.js';
import { isText } from './values.js';

/**
 * The prompt library.
 *
 * @module shared/switchover/readers/libreChat/prompts
 */

/** Every prompt text of the export: `{ path, at, text, id, groupId, record }`. */
function promptsOf(context) {
  context.prompts ??= [
    ...context.of.promptGroup
      .filter(({ value }) => isText(value.productionPrompt?.prompt))
      .map(record => ({
        path: record.path,
        at: `${record.at}/productionPrompt/prompt`,
        text: record.value.productionPrompt.prompt,
        id: record.value.productionId || record.value.productionPrompt._id,
        groupId: record.value._id,
        record
      })),
    ...context.of.prompt.map(record => ({
      path: record.path,
      at: `${record.at}/prompt`,
      text: record.value.prompt,
      id: record.value._id,
      groupId: record.value.groupId,
      record
    }))
  ];
  return context.prompts;
}

const groupOf = (context, id) =>
  context.of.promptGroup.find(({ value }) => value._id === id)?.value;

export function findPrompt(context, { source, groupId, selection }) {
  if (source === 'langfuse' || !groupId) return null;
  const wanted =
    selection?.type === 'exact' ? selection.promptId : groupOf(context, groupId)?.productionId;
  return (
    promptsOf(context).find(prompt => prompt.groupId === groupId && prompt.id === wanted) || null
  );
}

const PROMPT_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'author',
    'authorName',
    'sourcePromptName',
    'sourceProjectId',
    'sourceDestination',
    'contentFilterBlocked',
    'marketplace',
    'productionId',
    'groupId',
    'type',
    'source',
    'numberOfGenerations',
    'tenantId',
    'version',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info(say`Bookkeeping of the prompt`)])
);

PROMPT_RULES.isPublic = value =>
  value === true
    ? manual(say`Prompt shared with everyone`, say`Share it in the prompt library of iHub too.`)
    : info(
        say`Prompt not shared with everyone`,
        say`A new prompt in iHub is private at first too.`
      );
PROMPT_RULES.projectIds = () =>
  manual(say`Prompt shared with everyone`, say`Share it in the prompt library of iHub too.`);

export function settlePrompts(context) {
  const { ledger, of } = context;
  const used = new Set(
    promptsOf(context)
      .filter(prompt => prompt.used)
      .map(({ id }) => id)
  );
  /** Prompts with a line of their own: the list and the collection hold the same ones. */
  const said = new Map();
  for (const { path, at, text, id, groupId, record } of promptsOf(context)) {
    const group = groupOf(context, groupId);
    const name = group?.name || say`with the ID ${id}`;
    if (used.has(id) || said.get(id) === text) {
      ledger.settle(
        path,
        at,
        info(
          say`Prompt ${name}, second copy`,
          used.has(id)
            ? say`The app has this text as its instructions.`
            : say`Another file holds the same text.`
        )
      );
      continue;
    }
    said.set(id, text);
    const choices = /{{[^{}:]+:[^{}]*\|/.test(text)
      ? say` Its placeholders with choices ({{name:one|two}}) become variables with choices there.`
      : '';
    const chat = record.value.type === 'chat' ? say` It holds several messages, not one text.` : '';
    ledger.settle(
      path,
      at,
      group?.productionId && group.productionId !== id
        ? lost(
            say`Prompt ${name}, older versions`,
            say`Only the version in use is of interest for iHub.`
          )
        : manual(
            say`Prompt ${name}`,
            say`A prompt of the library, not an assistant. iHub has a prompt library too: add it there by hand.${choices}${chat}`
          )
    );
  }
  const groups = new Map();
  for (const record of of.promptGroup) {
    const { value } = record;
    const first = groups.get(value._id);
    groups.set(value._id, first || value);
    const same = key => first !== undefined && first[key] === value[key];
    const keys = ['name', 'oneliner', 'category', 'command'];
    settleMany(
      context,
      null,
      record,
      keys.filter(same).map(key => pointer(key)),
      info(say`Prompt ${value.name}, second copy`, say`Another file holds the same prompt.`)
    );
    settleMany(
      context,
      null,
      record,
      keys.filter(key => !same(key)).map(key => pointer(key)),
      manual(
        say`Prompt ${value.name}: name, short text, category and command`,
        say`They belong to the prompt library, and people started the prompt with the command. They are not imported. Add the prompt in the prompt library of iHub by hand if people used it there.`
      )
    );
    settleByRules(context, record, PROMPT_RULES, null);
    settleByRules(context, record, PROMPT_RULES, null, { at: '/productionPrompt' });
  }
  for (const record of of.prompt) settleByRules(context, record, PROMPT_RULES, null);
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { canonical, leavesOf, pointer } from '../../ledger.js';
import { AGENT_RULES, THINKING_KEYS, claim, inWords, info, lost, settle } from './fates.js';
import { PRESET_RULES } from './presets.js';
import { isEmpty, isObject, listOf } from './values.js';

/**
 * Older versions and second copies of an assistant.
 *
 * @module shared/switchover/readers/libreChat/copies
 */

/** Dates and IDs differ between versions; the public switch is not part of a version. */
const NOT_CONTENT = new Set([
  'id',
  '_id',
  '__v',
  'createdAt',
  'updatedAt',
  'updatedBy',
  'version',
  'actionsHash',
  'isPublic'
]);

const sameContent = (snapshot, agent) =>
  [...new Set([...Object.keys(snapshot), ...READ_FIELDS])].every(
    key =>
      NOT_CONTENT.has(key) ||
      (isEmpty(snapshot[key]) && isEmpty(agent[key])) ||
      canonical(snapshot[key]) === canonical(agent[key])
  );

/** The agent keeps its versions, and the server sends them as a file too: each counts once. */
export function settleHistories(context, assistant, main, sources) {
  const entries = [];
  const seen = new Map();
  for (const { record, at } of sources) {
    listOf(context.ledger.valueAt(record.path, record.at + at)).forEach((snapshot, index) => {
      if (!isObject(snapshot) || snapshot === main.value) return;
      const content = canonical(
        Object.fromEntries(
          Object.entries(snapshot).filter(
            ([key, value]) => !NOT_CONTENT.has(key) && !isEmpty(value)
          )
        )
      );
      // A text that came back later is a version of its own in one file, a copy in another.
      const first = seen.get(content);
      if (!first) seen.set(content, record.path + at);
      const copy = first !== undefined && first !== record.path + at;
      entries.push({ record, at: `${at}/${index}`, snapshot, copy });
    });
  }
  const older = entries.filter(({ snapshot, copy }) => !copy && !sameContent(snapshot, main.value));
  const changed = new Set(
    older.flatMap(({ snapshot }) =>
      Object.keys({ ...main.value, ...snapshot }).filter(
        key =>
          (READ_FIELDS.has(key) || Object.hasOwn(AGENT_RULES, key)) &&
          !NOT_CONTENT.has(key) &&
          key in snapshot &&
          canonical(snapshot[key]) !== canonical(main.value[key])
      )
    )
  );
  for (const { record, at, snapshot, copy } of entries) {
    let fate;
    if (sameContent(snapshot, main.value)) {
      fate = info(say`Version history: the current version`, say`The same as the imported one.`);
    } else if (copy) {
      fate = info(say`Version history: second copy`, say`The same versions are in another file.`);
    } else {
      fate = lost(
        say`Version history: ${older.length} older ${older.length === 1 ? say`version` : say`versions`}`,
        say`Only the current version is imported.${
          changed.size > 0 ? say` The older ones differ in: ${[...changed].join(', ')}.` : ''
        } Keep the export if you may need an older text.`
      );
    }
    settle(context, assistant, record, at, fate);
  }
}

/** Fields read by hand above. Known, so a difference in them is a difference, not a riddle. */
const READ_FIELDS = new Set([
  'name',
  'description',
  'instructions',
  'instructionsPrompt',
  'conversation_starters',
  'provider',
  'model',
  'model_parameters',
  'artifacts',
  'tools',
  'tool_options',
  'tool_resources',
  'actions',
  'agent_ids',
  'edges',
  'subagents',
  'isPublic',
  'projectIds',
  'isCollaborative',
  'title',
  'promptPrefix',
  'endpoint',
  'endpointType',
  'greeting',
  'modelLabel',
  'chatGptLabel',
  'temperature',
  ...THINKING_KEYS,
  'mcpServerNames',
  'skills',
  'skills_enabled',
  'skills_scope',
  'web_search'
]);

export function settleCopy(context, assistant, main, copy) {
  const { ledger } = context;
  const rules = copy.kind === 'preset' ? PRESET_RULES : AGENT_RULES;
  for (const [key, value] of Object.entries(copy.value)) {
    if (key === 'versions' || isEmpty(value)) continue;
    if (key === 'isPublic') {
      claim(context, assistant, copy, '/isPublic', 'access', say`Sharing`, { reference: true });
      continue;
    }
    const rule = Object.hasOwn(rules, key) ? rules[key](value) : null;
    for (const [leaf, own] of leavesOf(value)) {
      const at = pointer(key) + leaf;
      const mine = ledger.valueAt(main.path, main.at + at);
      const parent = ledger.valueAt(main.path, main.at + at.slice(0, at.lastIndexOf('/')));
      const same =
        canonical(mine) === canonical(own) || (Array.isArray(parent) && parent.includes(own));
      let fate = null;
      if (same)
        fate = info(say`Second copy of the same assistant`, say`The same is in ${main.path}.`);
      else if (rule && (rule.outcome === 'info' || !(key in main.value))) fate = rule;
      else if (rule || READ_FIELDS.has(key)) {
        fate = lost(
          say`Differs in another file (${key})`,
          say`Two files describe this assistant differently, and the more complete one was used. Here: ${inWords(at, own)}. Used: ${
            isEmpty(mine) ? say`nothing` : inWords(at, mine)
          }.`
        );
      }
      if (fate) settle(context, assistant, copy, at, fate);
    }
  }
}

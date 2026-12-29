// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { BUILTIN_AUTO_VARIABLES } from '../../../promptVariables.js';
import { pointer } from '../../ledger.js';
import { ihubPlaceholder } from '../../placeholders.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { promptName } from './records.js';
import { count, cut, isText, settleKeys, SWITCHED_OFF } from './values.js';

/**
 * Saved prompts, and placeholders in any text.
 *
 * @module shared/switchover/readers/openWebUi/prompts
 */

export function readPrompt(context, { path, value, at }) {
  const { ledger } = context;
  const what = promptName(value);
  const fate =
    value.is_active === false
      ? SWITCHED_OFF
      : {
          outcome: 'manual',
          why: say`A saved prompt for everyone, not part of an assistant. iHub has a prompt library, but this import does not fill it. Copy it to Admin → Prompts. Before, it was open to: ${describeAccess(context, value) || say`not stated`}.`
        };
  for (const key of [
    'content',
    'command',
    'name',
    'title',
    'meta',
    'data',
    'tags',
    'is_active',
    ...ACCESS_KEYS
  ]) {
    if (key in value) ledger.settle(path, at + pointer(key), { what, ...fate });
  }
  settleKeys(ledger, path, at, null, say`Bookkeeping of Open WebUI`, [
    'id',
    'user_id',
    'timestamp',
    'version_id',
    'created_at',
    'updated_at',
    'user',
    'write_access'
  ]);
  if (value.is_active !== false) {
    notePlaceholders(ledger, value.content, { assistant: null, where: what, isPrompt: true });
  }
}

const comesFrom = (version, { value }) =>
  value.id === version.value.prompt_id ||
  (!isText(value.id) && value.command === version.value.snapshot.command);

/**
 * The history of prompts. When the upload lacks the prompt itself, its newest
 * version stands in for it. Every other version is one line of that prompt.
 */
export function readPromptVersions(context) {
  const { ledger } = context;
  const groups = new Map();
  for (const version of context.of('promptVersion')) {
    const id = version.value.prompt_id;
    groups.set(id, [...(groups.get(id) || []), version]);
  }
  for (const versions of groups.values()) {
    const [newest] = [...versions].sort(
      (a, b) => count(b.value.created_at) - count(a.value.created_at)
    );
    let prompt = context.of('prompt').find(record => comesFrom(newest, record));
    if (!prompt && isText(newest.value.snapshot.command) && isText(newest.value.snapshot.content)) {
      prompt = {
        kind: 'prompt',
        path: newest.path,
        at: `${newest.at}/snapshot`,
        value: newest.value.snapshot
      };
      context.records.push(prompt);
      settleKeys(ledger, newest.path, newest.at, null, say`Bookkeeping of Open WebUI`, [
        'id',
        'prompt_id',
        'parent_id',
        'user_id',
        'user',
        'commit_message',
        'created_at'
      ]);
    }
    const what = promptName(prompt?.value ?? newest.value.snapshot);
    const isCurrent = ({ value }) => value.snapshot.content === prompt?.value.content;
    const others = new Set(versions.filter(one => !isCurrent(one)).map(({ value }) => value.id));
    for (const version of versions) {
      if (prompt?.value === version.value.snapshot) continue;
      ledger.settle(version.path, version.at, {
        ...(isCurrent(version)
          ? {
              what: say`${what}: the current version in its history`,
              outcome: 'info',
              why: say`The same text as the prompt itself.`
            }
          : {
              what: say`${what}: other versions`,
              outcome: 'lost',
              why: say`Only the current version matters for iHub. Other versions in this export: ${others.size}. Keep the export if you may need another text.`
            }),
        group: version.value.prompt_id
      });
    }
  }
}

/** Placeholders Open WebUI fills in, and what iHub calls them. The dates look the same in both. */
export const PLACEHOLDERS = {
  CURRENT_DATE: '{{date_iso}}',
  CURRENT_TIME: '{{time}}',
  CURRENT_DATETIME: '{{date_iso}} {{time}}',
  CURRENT_WEEKDAY: '{{day_of_week}}',
  CURRENT_TIMEZONE: '{{timezone}}',
  USER_NAME: '{{user_name}}',
  USER_EMAIL: '{{user_email}}',
  USER_LOCATION: '{{location}}',
  USER_LANGUAGE: '{{locale}}'
};

/** Everything between `{{` and the next `}}` on its line, as `[whole, inner]`. */
function placeholdersOf(text) {
  const found = [];
  for (const line of text.split('\n')) {
    for (let at = line.indexOf('{{'); at >= 0;) {
      const end = line.indexOf('}}', at + 2);
      if (end < 0) break;
      found.push([line.slice(at, end + 2), line.slice(at + 2, end)]);
      at = line.indexOf('{{', end + 2);
    }
  }
  return found;
}

/** A line for every placeholder iHub does not fill, with what to write instead. */
export function notePlaceholders(ledger, text, { assistant, where, isPrompt = false }) {
  const seen = new Set();
  for (const [placeholder, inner] of placeholdersOf(text)) {
    if (seen.has(placeholder)) continue;
    seen.add(placeholder);
    const name = inner.split('|')[0].trim();
    if (!name) continue;
    if (BUILTIN_AUTO_VARIABLES.includes(inner)) {
      // In an assistant's texts, `toIhub` says so.
      if (!isPrompt) continue;
      ledger.note({
        assistant,
        what: say`Placeholder ${placeholder}`,
        outcome: 'changed',
        why: say`It is in ${where}. Open WebUI left this text as it is; iHub fills in a value.`
      });
      continue;
    }
    const mine =
      ihubPlaceholder(name, PLACEHOLDERS) || (isPrompt && name === 'CLIPBOARD' && '{{content}}');
    // `toIhub` replaces it in the texts it moves. A saved prompt is not moved.
    if (mine && !isPrompt && !inner.includes('|')) continue;
    let advice;
    if (mine) advice = say`Change it to ${mine}.`;
    else if (isPrompt) {
      const field = `{{${name.replace(/[^\w-]+/g, '_')}}}`;
      advice =
        field === placeholder
          ? say`Keep it as it is and describe the field in the prompt.`
          : say`Change it to ${field} and describe the field in the prompt.`;
    } else if (/^[A-Z_]+$/.test(name))
      advice = say`iHub has no such value. Remove it or reword it.`;
    else advice = say`Remove it, or make it an input field of the app.`;
    ledger.note({
      assistant,
      what: say`Placeholder ${cut(placeholder, 80)}`,
      outcome: 'manual',
      why: say`It is in ${where}, and iHub does not fill it in. ${advice}`
    });
  }
}

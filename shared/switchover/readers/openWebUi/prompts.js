// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { BUILTIN_AUTO_VARIABLES } from '../../../promptVariables.js';
import { pointer } from '../../ledger.js';
import { ihubPlaceholder } from '../../placeholders.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { promptName } from './records.js';
import { cut, settleKeys, SWITCHED_OFF } from './values.js';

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
      advice = say`Change it to {{${name.replace(/[^\w-]+/g, '_')}}} and describe the field in the prompt.`;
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

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The triggers of a workflow as the "When it runs" section edits them: the
 * schedule presets and the cron pattern each stands for, new triggers, and
 * the triggers as a save sends them.
 *
 * @module features/workflows/editor/triggers/triggerModel
 */

/** The presets a schedule offers, in the order of the menu. */
export const SCHEDULE_PRESETS = Object.freeze(['hourly', 'daily', 'weekdays', 'weekly', 'custom']);

/** Days of the week as cron numbers, Monday first. */
export const WEEKDAYS = Object.freeze(['1', '2', '3', '4', '5', '6', '0']);

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** `HH:MM` → `{ hour, minute }` as numbers, or null. */
function timeParts(time) {
  const match = TIME_PATTERN.exec(String(time || ''));
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/**
 * The cron pattern of a preset.
 *
 * @param {Object} choice
 * @param {string} choice.preset - One of {@link SCHEDULE_PRESETS}.
 * @param {string} [choice.time] - `HH:MM` for `daily`, `weekdays` and `weekly`.
 * @param {string} [choice.weekday] - A cron day (`0`–`6`) for `weekly`.
 * @param {string} [choice.cron] - The pattern of `custom`.
 * @returns {string}
 */
export function cronOf({ preset, time = '08:00', weekday = '1', cron = '' }) {
  const parts = timeParts(time) || { hour: 8, minute: 0 };
  switch (preset) {
    case 'hourly':
      return '0 * * * *';
    case 'daily':
      return `${parts.minute} ${parts.hour} * * *`;
    case 'weekdays':
      return `${parts.minute} ${parts.hour} * * 1-5`;
    case 'weekly':
      return `${parts.minute} ${parts.hour} * * ${WEEKDAYS.includes(weekday) ? weekday : '1'}`;
    default:
      return String(cron || '').trim();
  }
}

const pad = value => String(value).padStart(2, '0');

/**
 * The preset a cron pattern is, with its time and day; `custom` for any other.
 *
 * @param {string} cron
 * @returns {{preset: string, time: string, weekday: string, cron: string}}
 */
export function presetOf(cron) {
  const text = String(cron || '').trim();
  const fallback = { preset: 'custom', time: '08:00', weekday: '1', cron: text };
  if (text === '0 * * * *') return { ...fallback, preset: 'hourly' };
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(text);
  if (!match) return fallback;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (minute > 59 || hour > 23) return fallback;
  const time = `${pad(hour)}:${pad(minute)}`;
  if (match[3] === '*') return { ...fallback, preset: 'daily', time };
  if (match[3] === '1-5') return { ...fallback, preset: 'weekdays', time };
  return { ...fallback, preset: 'weekly', time, weekday: match[3] };
}

/** The time zone of this browser, or UTC. */
export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The time zones the browser knows, or a short list. */
export function timezoneOptions(current) {
  let zones = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = ['UTC', 'Europe/Berlin', 'Europe/London', 'America/New_York'];
  }
  const all = new Set(['UTC', ...zones]);
  if (current) all.add(current);
  return [...all];
}

/**
 * An id for a new trigger of a kind that no trigger has yet: `schedule`, `schedule-2`, …
 * Ids of saved triggers stay taken although the trigger was removed in the editor:
 * a new trigger must never take over a removed one's secret, owner or state.
 */
export function newTriggerId(triggers, kind, savedIds = []) {
  const taken = new Set([...(triggers || []).map(trigger => trigger.id), ...savedIds]);
  if (!taken.has(kind)) return kind;
  for (let n = 2; ; n += 1) {
    if (!taken.has(`${kind}-${n}`)) return `${kind}-${n}`;
  }
}

/**
 * A new trigger.
 *
 * @param {Object[]} triggers - The triggers there are.
 * @param {'schedule'|'webhook'|'mail'} kind
 * @param {Iterable<string>} [savedIds] - Ids of the saved triggers, which a new one never reuses.
 * @param {{id: string, mailboxes: string[]}} [source] - Where a mail trigger looks at first.
 * @returns {Object}
 */
export function newTrigger(triggers, kind, savedIds = [], source = null) {
  const id = newTriggerId(triggers, kind, savedIds);
  if (kind === 'mail') {
    return { id, type: 'mail', integration: source?.id, mailbox: source?.mailboxes?.[0] };
  }
  if (kind === 'webhook') return { id, type: 'webhook' };
  return {
    id,
    type: 'schedule',
    cron: cronOf({ preset: 'weekdays' }),
    timezone: browserTimezone()
  };
}

/** Keys of a trigger a save sends; the server keeps the rest (secret, owner). */
const SAVED_KEYS = Object.freeze([
  'id',
  'type',
  'cron',
  'timezone',
  'initialData',
  'path',
  'integration',
  'mailbox',
  'withoutAsking'
]);

/**
 * What a new mail gives the run, as inputs of the Start step. The names are
 * those the server fills (`mailInput` in `mailInput.js`).
 */
export const MAIL_INPUTS = Object.freeze({
  mailSubject: { type: 'text', label: { en: 'Subject of the mail', de: 'Betreff der Mail' } },
  mailFrom: { type: 'text', label: { en: 'Sender of the mail', de: 'Absender der Mail' } },
  mailText: { type: 'text', label: { en: 'Text of the mail', de: 'Text der Mail' } },
  mailReceivedAt: { type: 'text', label: { en: 'Received at', de: 'Empfangen am' } },
  mailAttachments: {
    type: 'text',
    label: { en: 'Names of the attachments', de: 'Namen der Anhänge' }
  },
  mailbox: { type: 'text', label: { en: 'Mailbox', de: 'Postfach' } },
  mailId: { type: 'text', label: { en: 'ID of the mail', de: 'ID der Mail' } }
});

const isMail = trigger => trigger?.type === 'mail';

/**
 * The steps of a workflow with the inputs a new mail fills, when its triggers
 * gained one that starts it on new mail: a step can use only an input the
 * Start step has. Inputs there already are stay as they are.
 *
 * @param {Object} workflow
 * @param {Object[]} before - The triggers before the change.
 * @param {Object[]} after - The triggers after it.
 * @returns {Object} The same workflow when nothing is missing.
 */
export function withMailInputs(workflow, before, after) {
  if ((after || []).filter(isMail).length <= (before || []).filter(isMail).length) return workflow;
  const start = workflow?.steps?.find(step => step.kind === 'start');
  if (!start) return workflow;
  const missing = Object.entries(MAIL_INPUTS).filter(([name]) => !start.inputs?.[name]);
  if (missing.length === 0) return workflow;
  const inputs = { ...start.inputs, ...Object.fromEntries(missing) };
  return {
    ...workflow,
    steps: workflow.steps.map(step => (step === start ? { ...step, inputs } : step))
  };
}

/**
 * The triggers as a save sends them: what the server shows beside them
 * (`hasSecret`, `owner`, `paused`, `last…`) is left out.
 *
 * @param {Object[]|undefined} triggers
 * @returns {Object[]}
 */
export function triggersToSave(triggers) {
  return (Array.isArray(triggers) ? triggers : []).map(trigger =>
    Object.fromEntries(
      SAVED_KEYS.filter(key => trigger?.[key] !== undefined).map(key => [key, trigger[key]])
    )
  );
}

/**
 * The address another system calls to run a workflow.
 *
 * @param {string} apiUrl - `buildApiUrl(...)` of the webhook path.
 * @param {string} origin - `window.location.origin`.
 * @returns {string}
 */
export function absoluteUrl(apiUrl, origin) {
  if (/^https?:\/\//.test(apiUrl)) return apiUrl;
  return `${origin}${apiUrl.startsWith('/') ? '' : '/'}${apiUrl}`;
}

/**
 * A signed call of a webhook, for a shell.
 *
 * @param {string} address
 * @returns {string}
 */
export function webhookExample(address) {
  return [
    `body='{"topic":"Offices"}'`,
    `ts=$(date +%s); nonce=$(openssl rand -hex 16)`,
    `sig=$(printf '%s.%s.%s' "$ts" "$nonce" "$body" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')`,
    `curl -X POST '${address}' \\`,
    `  -H "X-iHub-Timestamp: $ts" -H "X-iHub-Nonce: $nonce" \\`,
    `  -H "X-iHub-Signature: sha256=$sig" -H 'Content-Type: application/json' -d "$body"`
  ].join('\n');
}

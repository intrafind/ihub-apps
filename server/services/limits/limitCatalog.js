// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The catalog of installation-wide limits and retention periods an admin sets
 * on Admin → Platform → Limits & retention.
 *
 * Every entry says where the value lives in `platform.json` (the keys are the
 * ones the features already read; nothing moves), its unit, its built-in
 * default, its range, and what "no limit" or "keep forever" is on disk. That
 * last part is why the catalog exists: the same `0` means "keep forever" on
 * one key, "no cap" on another and is refused on a third, and `-1` or an
 * absent key are used elsewhere. The admin page shows explicit choices
 * instead, and the API takes `"none"` for them, so nobody types a magic
 * number.
 *
 * Categories, in the order the page shows them: `usage`, `storage`,
 * `retention`, `runs`. A `block` is a heading inside a category's editor.
 *
 * Run limits keep their own table (`validators/runLimitsSchema.js`); the
 * editable ones are added here from it, so each field still has one source.
 *
 * @module services/limits/limitCatalog
 */
import { RUN_LIMIT_FIELDS } from '../../validators/runLimitsSchema.js';
import {
  DEFAULT_CHAT_RETENTION_DAYS,
  DEFAULT_MAX_CHATS_PER_USER,
  DEFAULT_MAX_MESSAGES_PER_CHAT,
  DEFAULT_TEMPORARY_RETENTION_HOURS,
  MAX_TEMPORARY_RETENTION_HOURS
} from '../chat/chatPersistence.js';
import {
  DEFAULT_MAX_API_BYTES,
  DEFAULT_MAX_API_FILES,
  DEFAULT_MAX_CHAT_BYTES,
  DEFAULT_MAX_CHAT_FILES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_SERVER_BYTES,
  DEFAULT_MAX_USER_BYTES,
  DEFAULT_ORIGINAL_RETENTION_DAYS
} from '../chatFiles/chatFilePolicy.js';
import { DEFAULT_RETENTION_DAYS as DEFAULT_WORKFLOW_RETENTION_DAYS } from '../workflow/workflowRetention.js';
import { DEFAULT_SCHEDULED_TASK_SETTINGS } from '../scheduler/tasks/taskPolicy.js';
import { DEFAULT_AGENT_SETTINGS } from '../agents/agentSettings.js';
import { DEFAULT_TRANSLATION_SETTINGS } from '../translation/translationSettings.js';
import { DEFAULT_REPAIR_SETTINGS } from '../documents/accessibility/service/repairSettings.js';

/** The categories, in page order. */
export const LIMIT_CATEGORIES = Object.freeze(['usage', 'storage', 'retention', 'runs']);

/** Units a limit is counted in; bytes, tokens and time are stored in these base units. */
export const LIMIT_UNITS = Object.freeze([
  'tokens',
  'bytes',
  'count',
  'days',
  'hours',
  'minutes',
  'switch'
]);

/**
 * How "no limit" is written for a field.
 *
 * - `kind`: what the page calls it: `noLimit`, `forever` (keep forever) or
 *   `withChat` (keep as long as the chat), or `byLevel` (the level of the app
 *   or workflow decides).
 * - `stored`: the value written for it; `null` removes the key.
 * - `match`: which stored values read as it: `zeroOrLess`, `negative`,
 *   `absent` (the key is missing) or `absentOrZeroOrLess` (missing, or 0 or less).
 *
 * @typedef {{kind: 'noLimit'|'forever'|'withChat'|'byLevel', stored: number|null, match: 'zeroOrLess'|'negative'|'absent'|'absentOrZeroOrLess'}} NoneRule
 */

const NO_LIMIT_ZERO = Object.freeze({ kind: 'noLimit', stored: 0, match: 'zeroOrLess' });
const FOREVER_ZERO = Object.freeze({ kind: 'forever', stored: 0, match: 'zeroOrLess' });
const NO_LIMIT_ABSENT = Object.freeze({ kind: 'noLimit', stored: null, match: 'absent' });
/**
 * Sub-agents per answer without a saved number: the delegation level of the app
 * or workflow decides (`services/delegation/delegationLevel.js`), which is not "no limit".
 */
const BY_LEVEL_ABSENT = Object.freeze({ kind: 'byLevel', stored: null, match: 'absent' });
const NO_LIMIT_ABSENT_OR_ZERO = Object.freeze({
  kind: 'noLimit',
  stored: null,
  match: 'absentOrZeroOrLess'
});

const MB = 1024 * 1024;
const GB = 1024 * MB;
/** About 100 years: the upper bound of a retention period in days. */
const MAX_DAYS = 36500;
const MAX_BYTES = 1024 * 1024 * GB;
const MAX_TOKENS = 1e12;

/**
 * @typedef {Object} CleanupSwitch
 * @property {string[]} path - Where the switch lives; only `false` turns cleanup off
 * @property {boolean} [turnOnWhenSet] - Saving a period here also turns the switch on (no
 *   other page edits it)
 * @property {string} [manageAt] - Admin page that edits the switch
 */

/**
 * @typedef {Object} LimitField
 * @property {string} id - Stable id, `<category>.<name>`
 * @property {'usage'|'storage'|'retention'|'runs'} category
 * @property {string} block - Heading inside the category's editor
 * @property {string[]} path - Where the value lives in platform.json
 * @property {string[]} [legacyPaths] - Older places that are still read when `path` is unset
 * @property {string} unit - One of {@link LIMIT_UNITS}
 * @property {number|boolean|null} default - Built-in value when nothing is saved
 * @property {number} [min] - Smallest value of `set`
 * @property {number} [max] - Largest value of `set`
 * @property {NoneRule|null} none - How "no limit" is stored; null: the field has none
 * @property {boolean} [advanced] - Shown under "More" in its card
 * @property {boolean} [readOnly] - Listed here, edited on the page `manageAt` names
 * @property {string} [manageAt] - Admin page that edits a read-only field; without it a
 *   read-only field is set in platform.json only
 * @property {boolean} [restartRequired] - The feature reads the value once at startup
 * @property {CleanupSwitch} [cleanup] - A master switch the sweep checks before it deletes
 */

/** @type {LimitField[]} */
const PLATFORM_FIELDS = [
  // ── Usage ──
  ...['day', 'week', 'month'].map(window => ({
    id: `usage.allModels.${window}`,
    category: 'usage',
    block: 'allModels',
    path: ['usageLimits', 'allModels', window],
    unit: 'tokens',
    default: null,
    min: 0,
    max: MAX_TOKENS,
    none: NO_LIMIT_ABSENT
  })),

  // ── Storage ──
  {
    id: 'storage.maxUserBytes',
    category: 'storage',
    block: 'perUser',
    path: ['uploads', 'quotas', 'maxUserBytes'],
    legacyPaths: [['uploads', 'maxUserBytes']],
    unit: 'bytes',
    default: DEFAULT_MAX_USER_BYTES,
    min: 1,
    max: MAX_BYTES,
    none: NO_LIMIT_ZERO
  },
  {
    id: 'storage.evictOldestOriginals',
    category: 'storage',
    block: 'perUser',
    path: ['uploads', 'evictOldestOriginalsOnQuota'],
    unit: 'switch',
    default: true,
    none: null
  },
  {
    id: 'storage.maxChatBytes',
    category: 'storage',
    block: 'perChat',
    path: ['uploads', 'quotas', 'maxChatBytes'],
    legacyPaths: [['uploads', 'maxChatBytes']],
    unit: 'bytes',
    default: DEFAULT_MAX_CHAT_BYTES,
    min: 1,
    max: MAX_BYTES,
    none: NO_LIMIT_ZERO
  },
  {
    id: 'storage.maxChatFiles',
    category: 'storage',
    block: 'perChat',
    path: ['uploads', 'quotas', 'maxChatFiles'],
    legacyPaths: [['uploads', 'maxChatFiles']],
    unit: 'count',
    default: DEFAULT_MAX_CHAT_FILES,
    min: 1,
    max: 100000,
    none: NO_LIMIT_ZERO
  },
  {
    id: 'storage.maxFileBytes',
    category: 'storage',
    block: 'perChat',
    path: ['uploads', 'quotas', 'maxFileBytes'],
    legacyPaths: [['uploads', 'maxFileBytes']],
    unit: 'bytes',
    default: DEFAULT_MAX_FILE_BYTES,
    min: 1,
    max: MAX_BYTES,
    none: NO_LIMIT_ZERO
  },
  {
    id: 'storage.maxMessagesPerChat',
    category: 'storage',
    block: 'perChat',
    path: ['chats', 'maxMessagesPerChat'],
    unit: 'count',
    default: DEFAULT_MAX_MESSAGES_PER_CHAT,
    min: 1,
    max: 1000000,
    none: NO_LIMIT_ZERO
  },
  {
    id: 'storage.maxApiFiles',
    category: 'storage',
    block: 'api',
    path: ['uploads', 'quotas', 'maxApiFiles'],
    legacyPaths: [['uploads', 'maxApiFiles']],
    unit: 'count',
    default: DEFAULT_MAX_API_FILES,
    min: 1,
    max: 1000000,
    none: NO_LIMIT_ZERO,
    advanced: true
  },
  {
    id: 'storage.maxApiBytes',
    category: 'storage',
    block: 'api',
    path: ['uploads', 'quotas', 'maxApiBytes'],
    legacyPaths: [['uploads', 'maxApiBytes']],
    unit: 'bytes',
    default: DEFAULT_MAX_API_BYTES,
    min: 1,
    max: MAX_BYTES,
    none: NO_LIMIT_ZERO,
    advanced: true
  },
  {
    id: 'storage.maxServerBytes',
    category: 'storage',
    block: 'server',
    path: ['uploads', 'quotas', 'maxServerBytes'],
    legacyPaths: [['uploads', 'maxServerBytes']],
    unit: 'bytes',
    default: DEFAULT_MAX_SERVER_BYTES,
    min: 1,
    max: MAX_BYTES,
    none: NO_LIMIT_ZERO
  },

  // ── Retention ──
  {
    id: 'retention.keptChats',
    category: 'retention',
    block: 'chats',
    path: ['chats', 'retentionDays'],
    unit: 'days',
    default: DEFAULT_CHAT_RETENTION_DAYS,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO
  },
  {
    id: 'retention.maxChatsPerUser',
    category: 'retention',
    block: 'chats',
    path: ['chats', 'maxChatsPerUser'],
    unit: 'count',
    default: DEFAULT_MAX_CHATS_PER_USER,
    min: 1,
    max: 1000000,
    none: NO_LIMIT_ZERO
  },
  {
    id: 'retention.temporaryChats',
    category: 'retention',
    block: 'chats',
    path: ['chats', 'temporaryRetentionHours'],
    unit: 'hours',
    default: DEFAULT_TEMPORARY_RETENTION_HOURS,
    min: 1,
    max: MAX_TEMPORARY_RETENTION_HOURS,
    // A temporary chat must expire: there is no "keep forever".
    none: null
  },
  {
    id: 'retention.originalFiles',
    category: 'retention',
    block: 'files',
    path: ['uploads', 'originalRetentionDays'],
    unit: 'days',
    default: DEFAULT_ORIGINAL_RETENTION_DAYS,
    min: 1,
    max: MAX_DAYS,
    none: Object.freeze({ kind: 'withChat', stored: 0, match: 'zeroOrLess' })
  },
  {
    id: 'retention.translations',
    category: 'retention',
    block: 'files',
    path: ['documentTranslation', 'retentionHours'],
    unit: 'hours',
    default: DEFAULT_TRANSLATION_SETTINGS.retentionHours,
    min: 1,
    max: 8760,
    // The files are copies of what people have: they always expire.
    none: null
  },
  {
    id: 'retention.pdfRepairs',
    category: 'retention',
    block: 'files',
    path: ['pdfAccessibility', 'retentionHours'],
    unit: 'hours',
    default: DEFAULT_REPAIR_SETTINGS.retentionHours,
    min: 1,
    max: 8760,
    // The files are copies of what people have: they always expire.
    none: null
  },
  {
    // A group may keep its members' chats and original files longer than the
    // values above (Admin → Groups → Retention); this caps that. No limit:
    // a group may keep them forever.
    id: 'retention.groupMax',
    category: 'retention',
    block: 'groups',
    path: ['chats', 'groupRetentionMaxDays'],
    unit: 'days',
    default: null,
    min: 1,
    max: MAX_DAYS,
    // 0, written by hand, means no cap too (groupRetentionCapDays).
    none: NO_LIMIT_ABSENT_OR_ZERO
  },
  {
    id: 'retention.workflowRuns',
    category: 'retention',
    block: 'runs',
    path: ['workflowState', 'retentionDays'],
    unit: 'days',
    default: DEFAULT_WORKFLOW_RETENTION_DAYS,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO,
    // Off on installs upgraded with workflow state (V099); no page edits it.
    cleanup: Object.freeze({ path: ['workflowState', 'cleanupEnabled'], turnOnWhenSet: true })
  },
  {
    id: 'retention.taskRuns',
    category: 'retention',
    block: 'runs',
    path: ['scheduledTasks', 'runRetentionDays'],
    unit: 'days',
    default: DEFAULT_SCHEDULED_TASK_SETTINGS.runRetentionDays,
    min: 1,
    max: 3650,
    none: FOREVER_ZERO
  },
  {
    id: 'retention.projects',
    category: 'retention',
    block: 'runs',
    path: ['projects', 'retentionDays'],
    unit: 'days',
    default: 0,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO
  },
  {
    id: 'retention.runLog',
    category: 'retention',
    block: 'records',
    path: ['runLog', 'retentionDays'],
    unit: 'days',
    default: 90,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO,
    advanced: true,
    cleanup: Object.freeze({ path: ['runLog', 'cleanupEnabled'], manageAt: '/admin/chat-history' })
  },
  {
    id: 'retention.agentChanges',
    category: 'retention',
    block: 'records',
    path: ['agents', 'changeRetentionDays'],
    unit: 'days',
    default: DEFAULT_AGENT_SETTINGS.changeRetentionDays,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO
  },
  // Shown so the page lists everything that is deleted after a time. The audit
  // log's period has no admin page yet and is read at startup; provenance is
  // edited on the EU AI Act page.
  {
    id: 'retention.auditLog',
    category: 'retention',
    block: 'records',
    path: ['audit', 'retentionDays'],
    unit: 'days',
    default: 365,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO,
    advanced: true,
    readOnly: true,
    restartRequired: true,
    cleanup: Object.freeze({ path: ['audit', 'cleanupEnabled'] })
  },
  {
    id: 'retention.provenance',
    category: 'retention',
    block: 'records',
    path: ['provenance', 'retentionDays'],
    unit: 'days',
    default: 365,
    min: 1,
    max: MAX_DAYS,
    none: FOREVER_ZERO,
    advanced: true,
    readOnly: true,
    manageAt: '/admin/eu-ai-act'
  },
  // ── Document translation: long jobs that keep a model busy ──
  ...[
    ['maxConcurrentJobs', 'count', 1, 100],
    ['callsPerJob', 'count', 1, 16],
    ['maxJobMinutes', 'minutes', 5, 1440]
  ].map(([name, unit, min, max]) => ({
    id: `runs.documentTranslation.${name}`,
    category: 'runs',
    block: 'documentTranslation',
    path: ['documentTranslation', name],
    unit,
    default: DEFAULT_TRANSLATION_SETTINGS[name],
    min,
    max,
    none: null
  })),
  // ── PDF accessibility repair: archives that keep processors busy for hours ──
  ...[
    ['maxConcurrentJobs', 'count', 1, 50],
    ['filesAtOnce', 'count', 1, 16],
    ['maxFiles', 'count', 1, 100000],
    ['maxPagesPerFile', 'count', 1, 20000],
    ['maxMinutesPerFile', 'minutes', 1, 240]
  ].map(([name, unit, min, max]) => ({
    id: `runs.pdfAccessibility.${name}`,
    category: 'runs',
    block: 'pdfAccessibility',
    path: ['pdfAccessibility', name],
    unit,
    default: DEFAULT_REPAIR_SETTINGS[name],
    min,
    max,
    none: null
  }))
];

/** Run limits the admin edits: enforced, editable numbers (as the Run limits card had). */
const RUN_FIELDS = RUN_LIMIT_FIELDS.filter(
  field => field.enforced && field.editable && field.type === 'number'
).map(field => {
  const [section, name] = field.key.split('.');
  return {
    id: `runs.${field.key}`,
    category: 'runs',
    block: section,
    path: ['runs', section, name],
    unit: /Minutes$/.test(name) ? 'minutes' : /Tokens/.test(name) ? 'tokens' : 'count',
    default: field.default ?? null,
    min: field.range[0],
    max: field.range[1],
    none:
      field.default !== undefined
        ? null
        : field.key === 'subAgents.maxPerRun'
          ? BY_LEVEL_ABSENT
          : NO_LIMIT_ABSENT,
    runLimitKey: field.key
  };
});

/**
 * Switches of the Runs card. A sub-agent that works on after the answer needs
 * the chat's turns to run as jobs (`runs.chatJobs`, on by default); the value
 * is read at every `delegate` call, so no restart.
 */
const RUN_SWITCHES = [
  {
    id: 'runs.subAgents.background',
    category: 'runs',
    block: 'subAgents',
    path: ['runs', 'subAgents', 'background'],
    unit: 'switch',
    default: false,
    none: null
  }
];

/** Every field of the page, in page order. */
export const LIMIT_FIELDS = Object.freeze(
  [...PLATFORM_FIELDS, ...RUN_FIELDS, ...RUN_SWITCHES].map(field => Object.freeze(field))
);

const BY_ID = new Map(LIMIT_FIELDS.map(field => [field.id, field]));

/**
 * @param {string} id
 * @returns {LimitField|undefined}
 */
export function limitField(id) {
  return typeof id === 'string' ? BY_ID.get(id) : undefined;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The value at `path` in `obj`, undefined when any part is missing. */
export function valueAtPath(obj, path) {
  let node = obj;
  for (const key of path) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || UNSAFE_KEYS.has(key)) {
      return undefined;
    }
    if (!Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return node;
}

/**
 * The value saved for a field: at its path, else at a legacy path; undefined when unset.
 *
 * @param {Object} platform
 * @param {LimitField} field
 * @returns {number|boolean|undefined}
 */
export function savedRawValue(platform, field) {
  for (const path of [field.path, ...(field.legacyPaths || [])]) {
    const value = valueAtPath(platform, path);
    if (value === null || value === undefined || value === '') continue;
    if (field.unit === 'switch') {
      if (typeof value === 'boolean') return value;
      continue;
    }
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/**
 * Read a stored value as `{ mode, value }`:
 * - `default`: nothing saved (the built-in default applies);
 * - `none`: no limit / keep forever (see the field's `none.kind`);
 * - `set`: a limit of `value` base units (or a switch's state).
 *
 * @param {LimitField} field
 * @param {number|boolean|undefined} raw
 * @returns {{mode: 'default'|'none'|'set', value: number|boolean|null}}
 */
export function describeValue(field, raw) {
  if (raw === undefined) {
    if (field.none?.match === 'absent' || field.none?.match === 'absentOrZeroOrLess') {
      return { mode: 'none', value: null };
    }
    return { mode: 'default', value: null };
  }
  if (field.unit === 'switch') return { mode: 'set', value: raw };
  if (field.none) {
    if (
      (field.none.match === 'zeroOrLess' || field.none.match === 'absentOrZeroOrLess') &&
      raw <= 0
    ) {
      return { mode: 'none', value: null };
    }
    if ((field.none.match === 'negative' || field.none.match === 'absent') && raw < 0) {
      return { mode: 'none', value: null };
    }
  }
  return { mode: 'set', value: Math.floor(raw) };
}

/**
 * What a field is in force at: the saved value, else the default.
 *
 * @param {LimitField} field
 * @param {number|boolean|undefined} raw
 * @returns {{mode: 'none'|'set', value: number|boolean|null}}
 */
export function effectiveValue(field, raw) {
  if (raw !== undefined) {
    const described = describeValue(field, raw);
    return described.mode === 'default' ? { mode: 'set', value: field.default } : described;
  }
  if (field.default == null) {
    return field.none ? { mode: 'none', value: null } : { mode: 'set', value: null };
  }
  return describeValue(field, field.default);
}

/**
 * Whether the field's cleanup switch is off, so nothing is deleted whatever
 * the period says.
 *
 * @param {LimitField} field
 * @param {Object} platform
 * @returns {boolean}
 */
export function cleanupOff(field, platform) {
  return Boolean(field.cleanup) && valueAtPath(platform || {}, field.cleanup.path) === false;
}

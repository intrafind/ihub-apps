// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run limits block `platform.runs` (#3781) and its group overrides
 * (`runLimits` on a group in groups.json).
 *
 * One table, {@link RUN_LIMIT_FIELDS}, says for every limit its key, its
 * default, its range, what it is counted over and whether a group may lower
 * it. The platform schema, the group schema, the resolver
 * (`services/run/limits.js`), the admin route and the table in
 * `docs/usage-limits.md` are all built from or checked against it, so a
 * default cannot differ between them.
 *
 * A field without a default sets no limit until an admin sets one. A field
 * that is `enforced: false` is accepted and validated, and read by a later
 * part of the run service; the docs say so.
 *
 * @module validators/runLimitsSchema
 */
import { z } from 'zod';

/**
 * @typedef {Object} RunLimitField
 * @property {string} key - Dot path below `platform.runs`
 * @property {'number'|'boolean'} type
 * @property {number|boolean} [default] - Absent: no limit until an admin sets one
 * @property {[number, number]} [range] - Whole numbers from…to, both included
 * @property {'installation'|'user'|'run'|'chat'} scope - What the limit is counted over
 * @property {boolean} group - A group may lower it for its members (`runLimits`)
 * @property {boolean} enforced - Read by this version
 * @property {boolean} [editable] - Edited in Admin → Usage Reports → Limits & quotas → Run limits;
 *   the other enforced limits are set in `platform.json`
 */

/** @type {ReadonlyArray<RunLimitField>} */
export const RUN_LIMIT_FIELDS = Object.freeze(
  [
    {
      key: 'maxConcurrent',
      type: 'number',
      range: [1, 1000],
      scope: 'installation',
      group: false,
      enforced: false
    },
    {
      key: 'maxConcurrentPerUser',
      type: 'number',
      range: [1, 100],
      scope: 'user',
      group: true,
      enforced: false
    },
    {
      key: 'maxQueuedPerUser',
      type: 'number',
      range: [1, 1000],
      scope: 'user',
      group: true,
      enforced: true
    },
    {
      key: 'maxWaitingPerUser',
      type: 'number',
      default: 50,
      range: [0, 1000],
      scope: 'user',
      group: true,
      enforced: true
    },
    {
      key: 'maxAttempts',
      type: 'number',
      default: 2,
      range: [1, 10],
      scope: 'run',
      group: false,
      enforced: true
    },
    {
      key: 'heartbeatMs',
      type: 'number',
      default: 45000,
      range: [5000, 600000],
      scope: 'installation',
      group: false,
      enforced: true
    },
    {
      key: 'takeoverMs',
      type: 'number',
      default: 180000,
      range: [30000, 3600000],
      scope: 'installation',
      group: false,
      enforced: true
    },
    {
      key: 'resumeMaxAgeMinutes',
      type: 'number',
      default: 30,
      range: [0, 1440],
      scope: 'run',
      group: false,
      enforced: true
    },
    {
      key: 'principalMaxAgeDays',
      type: 'number',
      default: 30,
      range: [0, 365],
      scope: 'user',
      group: false,
      enforced: true
    },
    {
      key: 'maxGenerations',
      type: 'number',
      default: 3,
      range: [1, 10],
      scope: 'chat',
      group: false,
      enforced: true
    },
    {
      key: 'maxWakesPerChatPerHour',
      type: 'number',
      default: 10,
      range: [0, 100],
      scope: 'chat',
      group: false,
      enforced: true
    },
    {
      key: 'interactive.maxWallClockMinutes',
      type: 'number',
      default: 60,
      range: [1, 120],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'interactive.maxToolRounds',
      type: 'number',
      default: 50,
      range: [1, 200],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'unattended.maxConcurrent',
      type: 'number',
      default: 4,
      range: [1, 100],
      scope: 'installation',
      group: false,
      enforced: true,
      editable: true
    },
    {
      key: 'unattended.maxConcurrentPerUser',
      type: 'number',
      default: 1,
      range: [1, 100],
      scope: 'user',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'unattended.maxConcurrentPerModel',
      type: 'number',
      range: [1, 100],
      scope: 'installation',
      group: false,
      enforced: true
    },
    {
      key: 'unattended.maxWallClockMinutes',
      type: 'number',
      default: 30,
      range: [1, 30],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'autonomous.maxWallClockMinutes',
      type: 'number',
      default: 240,
      range: [1, 1440],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'autonomous.maxToolRounds',
      type: 'number',
      default: 1000,
      range: [1, 5000],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'autonomous.maxTokensPerRun',
      type: 'number',
      default: 500000,
      range: [1, 10000000],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      // A goal run that reaches one of the limits above with its goal open
      // goes on in a new run of the same chat, this many times in a row.
      key: 'autonomous.maxContinuations',
      type: 'number',
      default: 1,
      range: [0, 10],
      scope: 'chat',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxPerRun',
      type: 'number',
      range: [0, 50],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxConcurrentPerUser',
      type: 'number',
      default: 5,
      range: [0, 50],
      scope: 'user',
      group: true,
      enforced: true,
      editable: true
    },
    {
      // All sub-agents of the installation, and those of one model (#4666).
      // Unset: only the limit per user holds.
      key: 'subAgents.maxConcurrent',
      type: 'number',
      range: [1, 1000],
      scope: 'installation',
      group: false,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxConcurrentPerModel',
      type: 'number',
      range: [1, 1000],
      scope: 'installation',
      group: false,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxToolRounds',
      type: 'number',
      default: 20,
      range: [1, 200],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxWallClockMinutes',
      type: 'number',
      default: 10,
      range: [1, 120],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxTokens',
      type: 'number',
      default: 200000,
      range: [1, 10000000],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      // All sub-agents of one answer together (#4666). The default is what ten
      // sub-agents with the default `maxTokens` could use.
      key: 'subAgents.maxTokensPerAnswer',
      type: 'number',
      default: 2000000,
      range: [1, 100000000],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.maxOutputChars',
      type: 'number',
      default: 4000,
      range: [100, 1000000],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      // Of one file of the chat handed to a sub-agent. The files together also
      // stay within the model's window and the sub-agent's tokens
      // (`services/delegation/fileExcerpts.js`).
      key: 'subAgents.maxFileChars',
      type: 'number',
      default: 80000,
      range: [1000, 1000000],
      scope: 'run',
      group: true,
      enforced: true,
      editable: true
    },
    {
      key: 'subAgents.background',
      type: 'boolean',
      default: false,
      scope: 'installation',
      group: false,
      enforced: true
    }
  ].map(field => Object.freeze(field))
);

/**
 * The sections of `platform.runs` that group fields: `interactive`,
 * `unattended`, `autonomous` (a run that works until its goal is reached) and
 * `subAgents`.
 */
export const RUN_LIMIT_SECTIONS = Object.freeze([
  'interactive',
  'unattended',
  'autonomous',
  'subAgents'
]);

/** A field by its key. */
export function runLimitField(key) {
  return RUN_LIMIT_FIELDS.find(field => field.key === key) || null;
}

function fieldSchema(field) {
  if (field.type === 'boolean') {
    return field.default === undefined
      ? z.boolean().optional()
      : z.boolean().prefault(field.default);
  }
  const [min, max] = field.range;
  const number = z.number().int().min(min).max(max);
  return field.default === undefined ? number.optional() : number.prefault(field.default);
}

/** `{ key: schema }` for the fields of one section (`null`: the top level). */
function shapeOf(fields, section, schemaOf) {
  const shape = {};
  for (const field of fields) {
    const [head, tail] = field.key.includes('.') ? field.key.split('.') : [null, field.key];
    if (head === section) shape[tail] = schemaOf(field);
  }
  return shape;
}

/**
 * `platform.runs`: every limit with its default. `chatOnRunService` is the
 * internal kill switch of the run service (#3772), not a limit: absent means
 * true, and it is not shown in the admin. `chatJobs` (#3777) runs a chat turn
 * of a kept chat as a stored job that outlives its request: absent means
 * true (since #3777 shipped; an admin-set `false` is kept and is the
 * rollback), and `chatOnRunService: false` resolves it to false
 * (`RunService.chatJobs`).
 */
export const runsConfigSchema = z
  .object({
    chatOnRunService: z.boolean().prefault(true),
    chatJobs: z.boolean().prefault(true),
    ...shapeOf(RUN_LIMIT_FIELDS, null, fieldSchema),
    ...Object.fromEntries(
      RUN_LIMIT_SECTIONS.map(section => [
        section,
        z
          .object(shapeOf(RUN_LIMIT_FIELDS, section, fieldSchema))
          .passthrough()
          .prefault({})
      ])
    )
  })
  .passthrough();

/**
 * A group's value for a limit: within the field's range, or `-1` (the
 * platform value applies, which lifts the lower value of another group).
 */
function groupFieldSchema(field) {
  const [min, max] = field.range;
  return z.union([z.literal(-1), z.number().int().min(min).max(max)]).optional();
}

const GROUP_FIELDS = RUN_LIMIT_FIELDS.filter(field => field.group);

/**
 * `runLimits` of a group: the limits it lowers for its members. Only the
 * limits counted per user or per run; one the group leaves out is neutral.
 */
export const groupRunLimitsSchema = z
  .object({
    ...shapeOf(GROUP_FIELDS, null, groupFieldSchema),
    ...Object.fromEntries(
      RUN_LIMIT_SECTIONS.map(section => [
        section,
        z
          .object(shapeOf(GROUP_FIELDS, section, groupFieldSchema))
          .strict()
          .optional()
      ])
    )
  })
  .strict();

/**
 * Validate `runLimits` from the group editor and drop empty sections.
 *
 * @param {*} value - `null` removes the group's run limits
 * @returns {{ok: true, value: Object|null} | {ok: false, error: string}}
 */
export function parseGroupRunLimitsInput(value) {
  if (value === null) return { ok: true, value: null };
  const parsed = groupRunLimitsSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: `Invalid runLimits${issue?.path?.length ? `.${issue.path.join('.')}` : ''}: ${issue?.message || 'invalid'}`
    };
  }
  const out = {};
  for (const [key, entry] of Object.entries(parsed.data)) {
    if (entry === undefined || entry === null) continue;
    if (typeof entry === 'object') {
      const kept = Object.fromEntries(
        Object.entries(entry).filter(([, limit]) => limit !== undefined && limit !== null)
      );
      if (Object.keys(kept).length) out[key] = kept;
    } else {
      out[key] = entry;
    }
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}

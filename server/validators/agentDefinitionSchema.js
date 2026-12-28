// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an agent definition may store (feature `agents`), and the bodies of
 * the agent routes.
 *
 * An agent is a name, a standing goal, instructions and what it works with:
 * a model, tools (web search, file upload, connected systems with their
 * actions, projects) and skills: the ones it names (`tools.skills`), or every
 * skill the person may use (`skills: true`). Its `mode` says who decides the steps of a
 * run (`free` until slice G), `delegation` how much it may hand to
 * sub-agents.
 *
 * The schema is an allow-list: an unknown key is refused at every level.
 * Texts are cleaned of hidden characters before their length is checked, so
 * a reader of the instructions sees everything the model sees. The tool keys
 * reuse the schemas of personal apps (`userAppSchema.js`), so a connected
 * system is bound the same way in both.
 *
 * An agent in `fixed` mode names its `procedure`: a personal workflow and the
 * revision the owner pinned. Every run follows that revision, until the owner
 * pins another; the routes check that the owner may run it.
 *
 * An agent in `planned` mode keeps its `planApproval`: whether its owner
 * approves each plan before it runs, and whether that approval covers the
 * changes the agent makes to the plan while it runs.
 *
 * Only the person who owns an agent changes it; an agent always runs as a
 * person, with that person's rights (`services/agents/agentAccess.js`).
 *
 * @module validators/agentDefinitionSchema
 */
import { z } from 'zod';
import {
  AGENT_DELEGATION_LEVELS,
  AGENT_MEMORY_SCOPES,
  AGENT_LIMITS,
  AGENT_MODES,
  DEFAULT_PLAN_APPROVAL
} from '../../shared/agentDefinition.js';
import { AGENT_LEARNING_LIMITS, DEFAULT_AGENT_LEARNING } from '../../shared/agentLearning.js';
import { stripHiddenCharacters, userAppCapabilitySchemas } from './userAppSchema.js';
import { SAFE_ID_PATTERN } from '../utils/pathSecurity.js';
import { USER_APP_COLOR_PATTERN, USER_APP_ICON_PATTERN } from '../../shared/userAppContent.js';

/** A cleaned text of at most `max` characters; `required` refuses a blank one. */
function text(max, { required = false } = {}) {
  return z
    .string()
    .transform(stripHiddenCharacters)
    .pipe(
      required
        ? z
            .string()
            .max(max, `At most ${max} characters`)
            .refine(value => value.trim() !== '', { message: 'The text cannot be empty' })
        : z.string().max(max, `At most ${max} characters`)
    );
}

const modelId = z.string().min(1).max(200).regex(SAFE_ID_PATTERN, 'Invalid model ID');

/** The personal workflow a fixed agent follows, at the revision its owner pinned. */
export const agentProcedureSchema = z
  .object({
    workflowId: z.string().regex(/^uwf_[A-Za-z0-9_-]{1,100}$/, 'Invalid workflow ID'),
    revision: z.number().int().min(1)
  })
  .strict();

/** The plan approval of an agent in planned mode. */
export const agentPlanApprovalSchema = z
  .object({
    required: z.boolean().prefault(DEFAULT_PLAN_APPROVAL.required),
    coversLaterChanges: z.boolean().prefault(DEFAULT_PLAN_APPROVAL.coversLaterChanges)
  })
  .strict();

/**
 * Whether the agent learns from its runs (feature `agentLearning`), and how
 * often a lesson must be seen before it is proposed: in `minRuns` different
 * runs within `windowDays`.
 */
export const agentLearningSchema = z
  .object({
    enabled: z.boolean().prefault(DEFAULT_AGENT_LEARNING.enabled),
    minRuns: z
      .number()
      .int()
      .min(AGENT_LEARNING_LIMITS.minRunsMin)
      .max(AGENT_LEARNING_LIMITS.minRunsMax)
      .prefault(DEFAULT_AGENT_LEARNING.minRuns),
    windowDays: z
      .number()
      .int()
      .min(AGENT_LEARNING_LIMITS.windowDaysMin)
      .max(AGENT_LEARNING_LIMITS.windowDaysMax)
      .prefault(DEFAULT_AGENT_LEARNING.windowDays),
    // The owner's own requests, which every check of a lesson answers too (`lessonCheck.js`).
    checkTasks: z
      .array(
        z
          .object({
            request: text(AGENT_LEARNING_LIMITS.checkTaskChars, { required: true }),
            expect: text(AGENT_LEARNING_LIMITS.checkExpectChars).optional()
          })
          .strict()
      )
      .max(AGENT_LEARNING_LIMITS.checkTasksMax)
      .optional()
  })
  .strict();

/**
 * A skill as `GET /api/skills` names it: a global skill's name, `usk_…` or
 * `<installation>:<name>` for a skill of a connected system.
 */
const skillLinkSchema = z
  .object({
    id: z
      .string()
      .max(200)
      .regex(/^[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?$/, 'Invalid skill ID')
  })
  .strict();

/**
 * The skills the agent uses while `skills` (every skill the person may use)
 * is off. Who may use each one is decided when the agent runs.
 */
const skillsSchema = z
  .array(skillLinkSchema)
  .max(AGENT_LIMITS.skills)
  .refine(links => new Set(links.map(link => link.id)).size === links.length, {
    message: 'Each skill can be chosen once'
  })
  .nullish()
  .transform(value => (value && value.length > 0 ? value : undefined));

/** What the agent works with, besides its model. */
export const agentToolsSchema = z
  .object({
    webSearch: userAppCapabilitySchemas.webSearch,
    upload: userAppCapabilitySchemas.upload,
    integrations: userAppCapabilitySchemas.integrations,
    projects: userAppCapabilitySchemas.projects,
    skills: skillsSchema,
    // Searching and reading its earlier chats is on by default: only `false` is
    // kept, so an agent saved before the setting existed stays unchanged.
    earlierChats: z
      .boolean()
      .optional()
      .transform(value => (value === false ? false : undefined))
  })
  .strict()
  .transform(value =>
    Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined))
  );

/** The keys of the content of an agent: what a version holds. */
export const AGENT_CONTENT_KEYS = Object.freeze([
  'name',
  'description',
  'goal',
  'instructions',
  'icon',
  'color',
  'model',
  'tools',
  'skills',
  'mode',
  'procedure',
  'planApproval',
  'delegation',
  'learning',
  'memoryScope',
  'ownNotes'
]);

const contentShape = {
  name: text(AGENT_LIMITS.name, { required: true }),
  description: text(AGENT_LIMITS.description).prefault(''),
  goal: text(AGENT_LIMITS.goal, { required: true }),
  instructions: text(AGENT_LIMITS.instructions).prefault(''),
  icon: z.string().regex(USER_APP_ICON_PATTERN, 'Invalid icon').nullish(),
  color: z.string().regex(USER_APP_COLOR_PATTERN, 'Invalid color').nullish(),
  model: modelId.nullish().transform(value => value ?? null),
  tools: agentToolsSchema.prefault({}),
  skills: z.boolean().prefault(false),
  mode: z.enum(AGENT_MODES).prefault('free'),
  procedure: agentProcedureSchema.nullish().transform(value => value ?? null),
  planApproval: agentPlanApprovalSchema.nullish().transform(value => value ?? null),
  delegation: z.enum(AGENT_DELEGATION_LEVELS).prefault('normal'),
  learning: agentLearningSchema.nullish().transform(value => value ?? null),
  memoryScope: z.enum(AGENT_MEMORY_SCOPES).prefault('personal'),
  // The agent keeps notes of its own beside the owner's memory (`services/agents/agentNotes.js`).
  ownNotes: z.boolean().prefault(false)
};

/**
 * The content of an agent as it is stored. Name and goal are required;
 * everything else has a default.
 *
 * @example
 * agentContentSchema.parse({ name: 'Weekly report', goal: 'Summarise the week' });
 */
export const agentContentSchema = z
  .object(contentShape)
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === 'fixed' && !value.procedure) {
      ctx.addIssue({
        code: 'custom',
        path: ['procedure'],
        message: 'A fixed procedure needs a workflow'
      });
    }
  })
  .transform(value => {
    const out = { ...value };
    if (!out.icon) delete out.icon;
    if (!out.color) delete out.color;
    // Free mode keeps no procedure: what the agent does is its own choice.
    if (out.mode !== 'fixed' || !out.procedure) delete out.procedure;
    // Only a planned agent has a plan approval; one without keeps the default.
    if (out.mode !== 'planned') delete out.planApproval;
    else out.planApproval = out.planApproval ?? { ...DEFAULT_PLAN_APPROVAL };
    // An agent that never turned learning on keeps no settings for it.
    if (!out.learning) delete out.learning;
    // A memory of each person's own is the default, and is not stored.
    if (out.memoryScope !== 'shared') delete out.memoryScope;
    // An agent keeps no notes of its own unless the owner turned them on.
    if (out.ownNotes !== true) delete out.ownNotes;
    return out;
  });

/**
 * The body of `POST /api/agents/{agentId}/versions/{version}/_restore`:
 * `expectedVersion`, the version the restore was chosen against. Required: a
 * restore replaces the whole content, so it must not overwrite a newer change.
 */
export const agentRestoreSchema = z.object({ expectedVersion: z.number().int().min(1) }).strict();

/**
 * The body of `PATCH /api/agents/{agentId}`: any content keys (merged into
 * the stored content and checked whole), and `expectedVersion`, the version
 * the caller changed, which refuses the change when the agent moved on.
 */
export const agentPatchSchema = z
  .object({
    ...Object.fromEntries(
      Object.entries(contentShape).map(([key]) => [key, z.unknown().optional()])
    ),
    expectedVersion: z.number().int().min(1).optional()
  })
  .strict()
  .refine(body => AGENT_CONTENT_KEYS.some(key => body[key] !== undefined), {
    message: 'The change names no field of the agent'
  });

/** Who gets an agent: a user id, a user name or an email. */
export const transferSchema = z.object({ ownerId: z.string().trim().min(1).max(200) }).strict();

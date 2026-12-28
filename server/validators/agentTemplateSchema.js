// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An agent template (`contents/agent-templates/<id>.json`): an agent an admin
 * installed from the marketplace, that people start their own agent from
 * (feature `agents`). It fills the form of a new agent and nothing more: the
 * agent is the person's own once saved.
 *
 * It holds what an agent holds (`agentDefinitionSchema.js`), with its texts
 * per language, and names a connected system by its integration definition: the
 * ID of the installation differs from one iHub to the next. Allow-listed at
 * every level, so a template from a registry cannot carry anything else, such
 * as a model or a person's data.
 *
 * @module validators/agentTemplateSchema
 */
import { z } from 'zod';
import { AGENT_LIMITS } from '../../shared/agentDefinition.js';
import { USER_APP_ICON_PATTERN, USER_APP_LIMITS } from '../../shared/userAppContent.js';
import { agentPlanApprovalSchema } from './agentDefinitionSchema.js';
import { integrationIdSchema } from './integrationDefinitionSchema.js';
import { stripHiddenCharacters } from './userAppSchema.js';
import { SAFE_ID_PATTERN } from '../utils/pathSecurity.js';

/** A text per language, with English, each cleaned and at most `max` characters. */
const localizedText = max =>
  z
    .record(
      z.string().regex(/^[a-z]{2}(?:-[A-Za-z]{2,4})?$/, 'Invalid language'),
      z
        .string()
        .transform(stripHiddenCharacters)
        .pipe(
          z
            .string()
            .max(max, `At most ${max} characters`)
            .refine(value => value.trim() !== '', { message: 'The text cannot be empty' })
        )
    )
    .refine(value => typeof value.en === 'string', { message: 'The English text is missing' });

/** A connected system the agent uses: its integration definition and the actions of it. */
const templateIntegrationSchema = z
  .object({
    /** The definition ID, such as `com.intrafind/outlook-mail`. */
    definition: integrationIdSchema,
    /** What it is called for a person who does not have it. */
    name: z.string().trim().min(1).max(100),
    actions: z
      .array(z.string().min(1).max(200).regex(SAFE_ID_PATTERN, 'Invalid action name'))
      .min(1)
      .max(USER_APP_LIMITS.integrationActions)
  })
  .strict();

export const agentTemplateSchema = z
  .object({
    id: z.string().min(1).max(100).regex(SAFE_ID_PATTERN, 'Invalid ID'),
    enabled: z.boolean().prefault(true),
    order: z.number().int().optional(),
    icon: z.string().regex(USER_APP_ICON_PATTERN, 'Invalid icon').optional(),
    name: localizedText(AGENT_LIMITS.name),
    description: localizedText(AGENT_LIMITS.description),
    goal: localizedText(AGENT_LIMITS.goal),
    instructions: localizedText(AGENT_LIMITS.instructions),
    // `fixed` follows a personal workflow, which a template cannot name.
    mode: z.enum(['free', 'planned']).prefault('free'),
    planApproval: agentPlanApprovalSchema.optional(),
    tools: z
      .object({
        webSearch: z.boolean().prefault(false),
        upload: z.boolean().prefault(false),
        integrations: z
          .array(templateIntegrationSchema)
          .max(USER_APP_LIMITS.integrations)
          // An agent binds an installation once, so it could not be saved.
          .refine(list => new Set(list.map(entry => entry.definition)).size === list.length, {
            message: 'Each integration can be named once'
          })
          .prefault([])
      })
      .strict()
      .prefault({})
  })
  .strict();

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Request shapes of switch-overs.
 *
 * @module services/switchOver/schemas
 */
import { z } from 'zod';
import { SWITCH_OVER_LIMITS } from './limits.js';

const id = z.string().min(1).max(200);
const language = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/, 'A language code, e.g. en');

/** Old model name → iHub model ID. */
const models = z.record(z.string().max(200), id);

/** The fields next to the files of `POST /api/admin/switch-overs` (`multipart/form-data`). */
export const uploadFieldsSchema = z
  .object({
    language: language.optional(),
    models: z
      .string()
      .max(100_000)
      .transform((text, context) => {
        try {
          return JSON.parse(text);
        } catch {
          context.addIssue({ code: 'custom', message: 'Not JSON' });
          return z.NEVER;
        }
      })
      .pipe(models)
      .optional()
  })
  .strict();

/** `POST …/_import` */
export const importSchema = z
  .object({
    assistants: z.array(id).min(1).max(1000),
    language: language.optional(),
    models: models.optional(),
    /**
     * Planned integration ID → a stored credential, and the host the admin saw it goes to
     * (`integrations[].host` of the assistant).
     */
    credentials: z
      .record(
        z.string().max(200),
        z.object({ credential: id, host: z.string().min(1).max(300) }).strict()
      )
      .optional()
  })
  .strict();

/** `POST …/_compare` */
export const compareSchema = z
  .object({
    assistant: id,
    questions: z
      .array(
        z
          .object({
            question: z.string().trim().min(1).max(SWITCH_OVER_LIMITS.questionChars),
            oldAnswer: z.string().max(SWITCH_OVER_LIMITS.answerChars).optional(),
            variables: z.record(z.string().max(200), z.string().max(4000)).optional()
          })
          .strict()
      )
      .min(1)
      .max(SWITCH_OVER_LIMITS.questions)
      .optional(),
    skipCompared: z.boolean().optional(),
    modelId: id.optional(),
    judgeModelId: id.optional()
  })
  .strict();

/** `POST …/comparisons/{comparisonId}/_rate` */
export const rateSchema = z
  .object({
    question: z.number().int().min(1).max(SWITCH_OVER_LIMITS.questions),
    better: z.enum(['A', 'B', 'same'])
  })
  .strict();

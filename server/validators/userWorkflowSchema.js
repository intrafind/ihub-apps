// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Request bodies of the personal workflow routes (`routes/userWorkflowRoutes.js`).
 * The workflow itself is checked by the workflow schema
 * (`services/userWorkflows/userWorkflowDefinition.js`); here only the
 * envelope. Shares and hand-overs take the bodies of user skills.
 *
 * @module validators/userWorkflowSchema
 */
import { z } from 'zod';

export {
  skillSharesUpdateSchema as userWorkflowSharesSchema,
  skillTransferSchema as userWorkflowTransferSchema
} from './userSkillSchema.js';

/** `POST /api/user-workflows`, `PUT /api/user-workflows/{id}`. */
export const userWorkflowBodySchema = z
  .object({
    workflow: z.record(z.string(), z.unknown()),
    expectedRevision: z.number().int().min(1).optional()
  })
  .strict();

/** `POST /api/user-workflows/{id}/_duplicate`. */
export const userWorkflowDuplicateSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional() })
  .strict();

/** `POST /api/user-workflows/_from-plan`: a finished plan of the caller's run. */
export const userWorkflowFromPlanSchema = z
  .object({
    runId: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(120).optional()
  })
  .strict();

/** `POST /api/user-workflows/{id}/executions`. */
export const userWorkflowRunSchema = z
  .object({ initialData: z.record(z.string(), z.unknown()).optional() })
  .strict();

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Request shapes of guardrail evaluation (#4433).
 *
 * @module services/guardrails/evaluation/evalSchemas
 */
import { z } from 'zod';
import { MAX_DETECTORS } from './EvalRunner.js';

const id = z.string().min(1).max(100);

/** One thing to measure: a saved guardrail, or a detector given in full. */
export const runDetectorSchema = z.union([
  z.object({ kind: z.literal('guardrail'), guardrailId: id }).strict(),
  // The detector itself is checked by its adapter, against the guardrail schema.
  z.object({ kind: z.literal('detector'), type: z.string().min(1).max(40) }).passthrough()
]);

/** `POST /api/admin/guardrail-eval/runs` */
export const runRequestSchema = z
  .object({
    setId: id,
    detectors: z.array(runDetectorSchema).min(1).max(MAX_DETECTORS),
    // Calls of a model check (#4435); patterns make none.
    maxCalls: z.number().int().min(1).max(2000).optional()
  })
  .strict();

/** The outcomes the drill-down filters by. */
export const ITEM_OUTCOMES = Object.freeze(['right', 'missed', 'invented', 'wrongKind']);

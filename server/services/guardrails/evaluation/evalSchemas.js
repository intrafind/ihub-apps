// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Request shapes of guardrail evaluation (#4433).
 *
 * @module services/guardrails/evaluation/evalSchemas
 */
import { z } from 'zod';
import { MAX_DETECTORS } from './EvalRunner.js';
import { MAX_SET_ENTRIES } from './setImport.js';
import { SET_LANGUAGES } from './setStore.js';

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
    detectors: z.array(runDetectorSchema).min(1).max(MAX_DETECTORS)
  })
  .strict();

/** The outcomes the drill-down filters by. */
export const ITEM_OUTCOMES = Object.freeze(['right', 'missed', 'invented', 'wrongKind']);

/** Name and language of an own set. */
const setFields = {
  name: z.string().trim().min(1).max(100),
  language: z.enum(SET_LANGUAGES)
};

/**
 * `POST /api/admin/guardrail-eval/sets` from the editor, and `PUT …/sets/{setId}`.
 * The entries are checked one by one by `parseEntries`, which says where a
 * problem is without repeating the text.
 */
export const setBodySchema = z
  .object({ ...setFields, entries: z.array(z.unknown()).max(MAX_SET_ENTRIES) })
  .strict();

/** The fields next to the file of an upload (`multipart/form-data`). */
export const setUploadSchema = z
  .object({ ...setFields, format: z.enum(['jsonl', 'csv']) })
  .strict();

/** `POST …/sets/{setId}/_duplicate` */
export const setDuplicateSchema = z
  .object({ name: setFields.name.optional(), language: setFields.language.optional() })
  .strict();

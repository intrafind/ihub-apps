// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `entities` settings of a `modelType: "entities"` model (#4434): which
 * of the model's entity types is which iHub kind, how sure it must be, where
 * it runs, and the licence of the model and its training data.
 *
 * An entity model is one of two providers:
 * - `onnx`: model files in `contents/data/entity-models/<id>/`, installed
 *   from the catalogue or placed by hand, run in iHub's entity model thread.
 * - `ner-service`: an NER service the installation runs (the `/pooling`
 *   contract of the vLLM NER plugin) at the model's `url`; `modelId` is the
 *   model name the service is asked for.
 *
 * @module validators/entityModelSettingsSchema
 */
import { z } from 'zod';
import { ENTITY_KINDS } from '../../shared/guardrails/kinds.js';
import { ENTITY_MODEL_ID, ENTITY_PROVIDERS } from '../../shared/guardrails/entityModels.js';

export { ENTITY_MODEL_ID, ENTITY_PROVIDERS };

/** A guardrail can choose only these kinds of an entity model. */
const KIND = z.enum(ENTITY_KINDS);

export const entityModelSettingsSchema = z
  .object({
    /** The model's entity type (`PERSON`, `PER`, …) → iHub kind (`name`, `address`, …). */
    kinds: z
      .record(z.string().min(1).max(100), KIND)
      .refine(kinds => Object.keys(kinds).length > 0, {
        message: 'Map at least one entity type to a kind'
      }),
    /** Finds below this score are dropped by the model itself. */
    minScore: z.number().min(0).max(1).optional(),
    /** The most tokens one window of the model holds (`onnx`). */
    maxTokens: z.number().int().min(16).max(4096).optional(),
    /** The longest piece of text sent to the service at once (`ner-service`). */
    maxChars: z.number().int().min(200).max(100_000).optional(),
    /** Browsers may load and run the model too (`onnx`, #4437); see `browserModel.js`. */
    browser: z.boolean().optional(),
    /** Languages the model was measured on. */
    languages: z
      .array(z.string().regex(/^[a-z]{2}$/u))
      .max(50)
      .optional(),
    /** The model's page. */
    source: z.string().url().max(500).optional(),
    /** Where an `onnx` model runs; see `runtime.js`. */
    runtime: z
      .object({
        engine: z.enum(['auto', 'native', 'wasm']).optional(),
        device: z.enum(['cpu', 'gpu']).optional(),
        threads: z.number().int().min(1).max(64).optional()
      })
      .strict()
      .optional(),
    licence: z
      .object({
        model: z.string().max(200),
        trainingData: z.array(z.string().max(300)).max(20).optional(),
        note: z.string().max(1000).optional()
      })
      .strict()
      .optional(),
    /** The catalogue entry the files are installed from (`onnx`); none for files placed by hand. */
    catalogueId: z.string().regex(ENTITY_MODEL_ID).optional()
  })
  .strict();

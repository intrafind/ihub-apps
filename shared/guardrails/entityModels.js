// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the server and the admin page share about entity models
 * (`modelType: "entities"`, #4434).
 *
 * @module shared/guardrails/entityModels
 */

/**
 * The providers of an entity model: model files run in iHub, an NER service
 * (the `/pooling` contract), or a Presidio analyzer the installation runs.
 */
export const ENTITY_PROVIDERS = Object.freeze(['onnx', 'ner-service', 'presidio']);

/** The model id a Presidio analyzer is saved with: it serves one analyzer, not models by name. */
export const PRESIDIO_MODEL_ID = 'presidio-analyzer';

/** What a new Presidio analyzer model starts with: its entity types for names and places. */
export const PRESIDIO_DEFAULT_KINDS = Object.freeze({ PERSON: 'name', LOCATION: 'address' });

/** An entity model's id: also the name of its folder, so no leading dot and at most 64 characters. */
export const ENTITY_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

/** The files an `onnx` entity model needs in its folder. */
export const ENTITY_MODEL_FILES = Object.freeze([
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'model.onnx'
]);

/** The most bytes all files of a model may have to be sent to browsers (#4437). */
export const MAX_BROWSER_MODEL_BYTES = 40 * 1000 * 1000;

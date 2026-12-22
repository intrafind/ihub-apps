// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Test" on Admin → Models for an entity model: reads a made-up sentence
 * with it and says what it found.
 *
 * @module services/guardrails/detectors/entities/entityModelTest
 */
import { detectEntities } from './entityPool.js';
import { entityModelInfo, modelFiles, serviceApiKey } from './entityModels.js';
import { detectWithService } from './nerService.js';

/** Made up: no real person or address. */
export const ENTITY_TEST_TEXT =
  'Anna Beispiel aus der Musterstraße 12, 80331 München, arbeitet bei der Beispiel GmbH.';

const TEST_TIMEOUT_MS = 60_000;

const failed = (code, message) => Object.assign(new Error(message), { code });

/**
 * @param {Object} model - Model config of `modelType: "entities"`, enabled or not
 * @returns {Promise<{found: Array<{kind: string, text: string, score: number}>, text: string}>}
 * @throws {Error} With `code` `MODEL_FILES_MISSING`, `NO_KINDS`, or what the model or service failed with
 */
export async function testEntityModel(model) {
  const info = entityModelInfo(model);
  if (Object.keys(info.kinds).length === 0) {
    throw failed('NO_KINDS', 'Map at least one entity type of the model to a kind');
  }
  let spans;
  if (info.service) {
    spans = await detectWithService(info, ENTITY_TEST_TEXT, {
      apiKey: serviceApiKey({ config: model }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS)
    });
  } else {
    const files = await modelFiles(model.id);
    if (!files) throw failed('MODEL_FILES_MISSING', 'The model files are not there yet');
    ({ found: spans } = await detectEntities({ dir: files.dir, info }, ENTITY_TEST_TEXT, {
      priority: 'interactive',
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS)
    }));
  }
  return {
    text: ENTITY_TEST_TEXT,
    found: spans.map(span => ({
      kind: span.kind,
      text: ENTITY_TEST_TEXT.slice(span.start, span.end),
      score: span.score
    }))
  };
}

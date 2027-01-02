// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { normalizeModelHint } from '../components/ModelHintSection';
import { endpointsPayload } from './modelEndpoints';
import { PRESIDIO_MODEL_ID } from '../../../../../shared/guardrails/entityModels.js';

/**
 * The parts of a model form that a save drops before it sends the model: the
 * `tts` block of a model that is no longer a text-to-speech model, the
 * `entities` block of one that is no longer an entity model, voices
 * added without a voice ID, the `url` of a model with `endpoints`, and hint
 * languages without text (a hint without any text goes). The save sends what this returns, and the form validates
 * it, so a field the save would drop never blocks a save.
 *
 * @param {object} model - The model as the form holds it.
 * @returns {object} A copy without those parts.
 *
 * @example
 * withoutDroppedParts({ modelType: 'chat', tts: { voices: { de: '' } } }); // → { modelType: 'chat' }
 */
export function withoutDroppedParts(model) {
  const result = { ...model };
  // What the list shows about an entity model's files; never saved.
  delete result.entityFiles;
  if (result.modelType !== 'entities') {
    delete result.entities;
  } else if (result.provider === 'onnx') {
    // Model files in iHub name no remote model: the id stands in for it.
    result.modelId = result.entities?.catalogueId || result.id;
  } else if (result.provider === 'presidio') {
    // An analyzer serves no models by name.
    result.modelId = PRESIDIO_MODEL_ID;
  }
  if ((result.modelType || 'chat') !== 'tts') {
    delete result.tts;
  } else if (result.tts?.voices) {
    const voices = Object.entries(result.tts.voices).filter(([, voice]) => voice);
    result.tts = { ...result.tts };
    if (voices.length) result.tts.voices = Object.fromEntries(voices);
    else delete result.tts.voices;
  }
  // Several servers replace the one URL.
  const endpoints = endpointsPayload(result);
  if (endpoints) {
    result.endpoints = endpoints;
    delete result.url;
  } else {
    delete result.endpoints;
  }
  const hint = normalizeModelHint(result.hint);
  if (hint) result.hint = hint;
  else delete result.hint;
  return result;
}

export default withoutDroppedParts;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `entities` detector of an evaluation (#4433 slice 3): an entity model
 * of Admin → Models (`modelType: "entities"`), its files run in the entity
 * thread, or the NER service it names.
 *
 * Request spec: `{ kind: 'detector', type: 'entities', model: '<id>' }`. The
 * evaluation is how an admin decides whether a model is good enough for a
 * guardrail.
 *
 * @module services/guardrails/evaluation/entityAdapter
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import logger from '../../../utils/logger.js';
import { detectEntities } from '../detectors/entities/entityPool.js';
import { MODEL_ID, modelKinds, modelVersion } from '../detectors/entities/modelInfo.js';
import { listEntityModels, serviceApiKey } from '../detectors/entities/entityModels.js';
import { detectWithService } from '../detectors/entities/nerService.js';
import { registerEvalDetector } from './adapters.js';

function unavailable(message, details) {
  return new ServiceError('GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE', message, { details });
}

/** What a run stores about the model: no URL, no file path. */
function snapshotOf(model) {
  return {
    type: 'entities',
    model: model.id,
    name: model.info.name,
    service: Boolean(model.info.service),
    licence: model.info.licence?.model ?? null,
    // The model itself drops finds below this: lower thresholds are not measured.
    minScore: model.info.minScore ?? null
  };
}

function configHashOf(model) {
  const { service, ...rest } = model.info;
  const value = { ...rest, service: service ? { model: service.model } : null, bytes: model.bytes };
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

registerEvalDetector('entities', {
  async resolve(spec) {
    const id = typeof spec?.model === 'string' ? spec.model : '';
    const find = async () =>
      MODEL_ID.test(id) ? (await listEntityModels()).find(candidate => candidate.id === id) : null;
    const first = await find();
    if (!first) throw unavailable('No entity model with this id', { model: id || null });
    // The files as this run records them: a change during the run fails the
    // texts after it (MODEL_CHANGED) instead of mixing two configurations.
    // The version is read before and after the settings, so the recorded
    // settings belong to it.
    const version = first.info.service ? null : await modelVersion(first.dir);
    const model = version ? await find() : first;
    if (!model || (version && (await modelVersion(model.dir)) !== version)) {
      throw unavailable('The model files are changing. Start the evaluation again.', {
        model: id
      });
    }
    const { info, dir } = model;
    const resolved = {
      key: `entities:${model.id}`,
      type: 'entities',
      kinds: modelKinds(info),
      snapshot: snapshotOf(model),
      configHash: configHashOf(model),
      resolveAtStart: true,
      // Where the model ran, so a result says what it measured.
      runtime: info.service ? 'service' : null,
      detect: info.service
        ? text => detectWithService(info, text, { apiKey: serviceApiKey(model) })
        : async text => {
            const { found, backend } = await detectEntities({ dir, info }, text, { version });
            if (backend && backend !== resolved.runtime) {
              if (info.runtime?.device === 'gpu' && backend !== 'native-gpu') {
                logger.warn('Entity model asked for a GPU but runs on the CPU', {
                  component: 'GuardrailEval',
                  backend
                });
              }
              resolved.runtime = backend;
            }
            return found;
          }
    };
    return resolved;
  },
  async list() {
    return (await listEntityModels()).map(model => ({
      kind: 'detector',
      type: 'entities',
      model: model.id,
      name: model.info.name,
      kinds: modelKinds(model.info),
      service: Boolean(model.info.service),
      bytes: model.bytes,
      licence: model.info.licence ?? null
    }));
  }
});

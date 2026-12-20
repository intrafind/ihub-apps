// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `entities` detector of an evaluation (#4433 slice 3): an entity model
 * the installation placed under `contents/data/entity-models/<id>/`, run in
 * the entity thread, or the NER service such a directory names.
 *
 * Request spec: `{ kind: 'detector', type: 'entities', model: '<id>' }`. The
 * model is not wired into any guardrail (#4434 does that); the evaluation is
 * how an admin decides whether it is good enough.
 *
 * @module services/guardrails/evaluation/entityAdapter
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import logger from '../../../utils/logger.js';
import { detectEntities } from '../detectors/entities/entityPool.js';
import {
  MODEL_ID,
  listEntityModels,
  modelKinds,
  modelVersion
} from '../detectors/entities/modelInfo.js';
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
    licence: model.info.licence?.model ?? null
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
    const model = MODEL_ID.test(id)
      ? (await listEntityModels()).find(candidate => candidate.id === id)
      : null;
    if (!model) throw unavailable('No entity model with this id', { model: id || null });
    const { info, dir } = model;
    // The files as this run records them: a change during the run fails the
    // texts after it (MODEL_CHANGED) instead of mixing two configurations.
    const version = info.service ? null : await modelVersion(dir);
    const resolved = {
      key: `entities:${model.id}`,
      type: 'entities',
      kinds: modelKinds(info),
      snapshot: snapshotOf(model),
      configHash: configHashOf(model),
      // Where the model ran, so a result says what it measured.
      runtime: info.service ? 'service' : null,
      detect: info.service
        ? text => detectWithService(info, text)
        : async text => {
            const { found, backend } = await detectEntities(dir, text, { version });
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

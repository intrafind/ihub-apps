// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Entity models on Admin → Models (#4434 slice 4): the catalogue a new
 * entity model can start from, the state of a model's files, and the
 * install of its files from the catalogue. The model itself is created,
 * changed and deleted with the other models (`models.js`).
 *
 * @module routes/admin/entityModels
 */
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { sendWithLocation, segment } from '../../utils/created.js';
import { getCompiledGuardrails } from '../../services/guardrails/guardrailConfig.js';
import {
  ENTITY_MODEL_CATALOGUE,
  catalogueModel
} from '../../services/guardrails/detectors/entities/catalogue.js';
import {
  guardrailsUsing,
  modelFileState,
  startInstall
} from '../../services/guardrails/detectors/entities/entityModelStore.js';
import { modelKinds } from '../../services/guardrails/detectors/entities/modelInfo.js';

/** The entity model with this id, enabled or not; 404 otherwise. */
function entityModel(modelId) {
  assertValidId(modelId, 'model');
  const { data: models = [] } = configCache.getModels(true);
  const model = models.find(each => each.id === modelId);
  if (!model || model.modelType !== 'entities') {
    throw new ServiceError('NOT_FOUND', 'No entity model with this id');
  }
  return model;
}

export default function registerAdminEntityModelRoutes(app) {
  /**
   * @swagger
   * /api/admin/entity-model-catalogue:
   *   get:
   *     summary: Entity models whose files iHub can install
   *     description: |
   *       Each item has `id`, `name`, `description`, `source`, `languages`,
   *       `kinds`, `licence`, `bytes` (all files) and `model`: the config a new
   *       model of type "entities" starts from. Only models whose licence and
   *       training data allow commercial use are listed.
   *     tags: [Admin - Models]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor: null }`"
   */
  app.get(buildServerPath('/api/admin/entity-model-catalogue'), adminAuth, async (req, res) => {
    const items = ENTITY_MODEL_CATALOGUE.map(entry => ({
      id: entry.id,
      name: entry.name,
      description: entry.description,
      source: entry.source,
      languages: entry.settings.languages || [],
      kinds: modelKinds(entry.settings),
      licence: entry.settings.licence || null,
      bytes: entry.files.reduce((sum, file) => sum + file.size, 0),
      model: catalogueModel(entry)
    }));
    res.json({ items, nextCursor: null });
  });

  /**
   * @swagger
   * /api/admin/models/{modelId}/files:
   *   get:
   *     summary: Where the files of an entity model stand
   *     description: |
   *       `state` is `service` (an NER service, no files), `installed`
   *       (`bytes`), `installing` (`progress`), `failed` (`error`) or
   *       `missing`. `installable` says whether the catalogue has the files;
   *       `usedBy` lists the guardrails that read with the model.
   *     tags: [Admin - Models]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The state of the files
   *       404:
   *         description: "`NOT_FOUND`: no entity model with this id"
   */
  app.get(buildServerPath('/api/admin/models/:modelId/files'), adminAuth, async (req, res) => {
    const model = entityModel(req.params.modelId);
    const state = await modelFileState(model);
    res.json({ ...state, usedBy: guardrailsUsing(getCompiledGuardrails(), model.id) });
  });

  /**
   * @swagger
   * /api/admin/models/{modelId}/_install:
   *   post:
   *     summary: Download an entity model's files from the catalogue and check them
   *     description: |
   *       Starts the download and answers at once. Follow the state at the
   *       `Location`. Each file is checked against the size and SHA-256 the
   *       catalogue pins; a file that differs is refused and nothing is kept.
   *     tags: [Admin - Models]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       202:
   *         description: The install started
   *       400:
   *         description: "`ENTITY_MODEL_NOT_INSTALLABLE`: not a model from the catalogue"
   *       404:
   *         description: "`NOT_FOUND`: no entity model with this id"
   *       409:
   *         description: "`ENTITY_MODEL_EXISTS` or `ENTITY_MODEL_INSTALLING`"
   */
  app.post(buildServerPath('/api/admin/models/:modelId/_install'), adminAuth, async (req, res) => {
    const model = entityModel(req.params.modelId);
    await startInstall(model);
    logAudit({
      req,
      action: 'create',
      resource: 'entityModelFiles',
      resourceId: model.id,
      summary: 'Entity model files install started from the catalogue'
    });
    req._auditLogged = true;
    sendWithLocation(res, 202, `/api/admin/models/${segment(model.id)}/files`, {
      state: 'installing'
    });
  });
}

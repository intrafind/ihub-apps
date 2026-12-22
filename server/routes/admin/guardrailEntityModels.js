// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails → Entity models (#4434 slice 4): the models of the
 * catalogue and the ones placed by hand, install from the catalogue, remove.
 *
 * @module routes/admin/guardrailEntityModels
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { sendWithLocation, segment } from '../../utils/created.js';
import { getCompiledGuardrails } from '../../services/guardrails/guardrailConfig.js';
import {
  listModelStates,
  removeModel,
  startInstall
} from '../../services/guardrails/detectors/entities/entityModelStore.js';

const BASE = '/api/admin/guardrail-entity-models';

export default function registerAdminGuardrailEntityModelRoutes(app) {
  /**
   * @swagger
   * /api/admin/guardrail-entity-models:
   *   get:
   *     summary: Entity models of the catalogue and of this installation
   *     description: |
   *       Each item has `id`, `name`, `origin` (catalogue, placed, service or
   *       missing: a guardrail names it but it is not there), `state`
   *       (available, installing, installed, failed, missing), `kinds`,
   *       `languages`, `licence`, `bytes`, `usedBy` (guardrail ids), and
   *       `progress` while it installs or `error` when the install failed.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor: null }`"
   */
  app.get(buildServerPath(BASE), adminAuth, async (req, res) => {
    const items = await listModelStates(getCompiledGuardrails());
    res.json({ items, nextCursor: null });
  });

  /**
   * @swagger
   * /api/admin/guardrail-entity-models/{id}:
   *   get:
   *     summary: One entity model and the state of its install
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The model, as in the list
   *       404:
   *         description: "`ENTITY_MODEL_NOT_FOUND`"
   */
  app.get(buildServerPath(`${BASE}/:id`), adminAuth, async (req, res) => {
    const items = await listModelStates(getCompiledGuardrails());
    const item = items.find(each => each.id === req.params.id);
    if (!item) throw new ServiceError('ENTITY_MODEL_NOT_FOUND', 'No entity model with this id');
    res.json(item);
  });

  /**
   * @swagger
   * /api/admin/guardrail-entity-models/{id}/_install:
   *   post:
   *     summary: Download a catalogue model and check its files
   *     description: |
   *       Starts the download and answers at once. Follow the state at the
   *       `Location`. Each file is checked against the size and SHA-256 the
   *       catalogue pins; a file that differs is refused and nothing is kept.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       202:
   *         description: The install started
   *       404:
   *         description: "`ENTITY_MODEL_NOT_FOUND`: not in the catalogue"
   *       409:
   *         description: "`ENTITY_MODEL_EXISTS` or `ENTITY_MODEL_INSTALLING`"
   */
  app.post(buildServerPath(`${BASE}/:id/_install`), adminAuth, async (req, res) => {
    const { id } = req.params;
    await startInstall(id);
    logAudit({
      req,
      action: 'create',
      resource: 'entityModel',
      resourceId: id,
      summary: 'Entity model install started from the catalogue'
    });
    req._auditLogged = true;
    sendWithLocation(res, 202, `${BASE}/${segment(id)}`, { id, state: 'installing' });
  });

  /**
   * @swagger
   * /api/admin/guardrail-entity-models/{id}:
   *   delete:
   *     summary: Remove an entity model, or forget a failed install
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       204:
   *         description: Removed
   *       404:
   *         description: "`ENTITY_MODEL_NOT_FOUND`"
   *       409:
   *         description: "`ENTITY_MODEL_IN_USE` (`details.guardrailIds`) or `ENTITY_MODEL_INSTALLING`"
   */
  app.delete(buildServerPath(`${BASE}/:id`), adminAuth, async (req, res) => {
    const { id } = req.params;
    await removeModel(id, getCompiledGuardrails());
    logAudit({
      req,
      action: 'delete',
      resource: 'entityModel',
      resourceId: id,
      summary: 'Entity model removed'
    });
    req._auditLogged = true;
    res.status(204).end();
  });
}

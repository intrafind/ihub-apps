// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What refers to a workflow, for its delete dialog (AX-B13):
 *
 *   GET /api/admin/workflows/{id}/_dependants
 *
 * @module routes/admin/workflowDependants
 */
import { contentAdminAuth } from '../../middleware/contentAdminAuth.js';
import { requireFeature } from '../../featureRegistry.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertMayManageContent } from '../../utils/contentAdminScope.js';
import configStore from '../../services/config/ConfigStore.js';
import configCache from '../../configCache.js';
import { findWorkflowDependants } from '../../utils/resourceDependants.js';
import { findWorkflowDocument } from '../workflow/workflowRoutes.js';

/**
 * @param {import('express').Express} app
 */
export default function registerAdminWorkflowDependantsRoutes(app) {
  /**
   * @swagger
   * /api/admin/workflows/{id}/_dependants:
   *   get:
   *     summary: What refers to a workflow
   *     description: |
   *       Read-only. Lists what names the workflow, so the delete dialog can say what
   *       loses its reference before the workflow is deleted: apps that offer it, agents
   *       that run it, groups that grant it by id, and its own schedules and webhooks,
   *       which stop with it. Nothing here blocks a delete.
   *     tags:
   *       - Workflows
   *       - Admin
   *     security:
   *       - contentAdminAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The references
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 apps:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       name: { description: "Localized name object or text" }
   *                 agents:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       name: { description: "Localized name object or text" }
   *                 groups:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       name: { type: string }
   *                 triggers:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       id: { type: string }
   *                       type: { type: string, enum: [schedule, webhook] }
   *       400:
   *         description: "`BAD_REQUEST`: invalid workflow id"
   *       404:
   *         description: "`NOT_FOUND`: no such workflow"
   */
  app.get(
    buildServerPath('/api/admin/workflows/:id/_dependants'),
    requireFeature('workflows'),
    contentAdminAuth,
    async (req, res) => {
      const { id } = req.params;
      assertValidId(id, 'workflow');
      assertMayManageContent(req.user, 'workflows', id);
      const workflow = (await findWorkflowDocument(id))?.data ?? null;
      if (!workflow) {
        throw new ServiceError('NOT_FOUND', 'Workflow not found');
      }
      const dependants = findWorkflowDependants(id, {
        apps: configCache.getApps(true)?.data ?? [],
        agents: configCache.getAgentProfiles?.(true)?.data ?? [],
        // The authored file: the cache's groups carry their parents' permissions as their own.
        groupsConfig: await configStore.readJson('config/groups.json').catch(() => null),
        workflow
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(dependants);
    }
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Governance reads of evidence records (#3687, `docs/chat-evidence.md`).
 *
 * The owner reads a chat's evidence through `/api/chats/...` and a run's
 * through `/api/runs/...`; a member of the governance group reads it here, for a person
 * they have an open access to. Every read is written to the audit log. The case file without content stays with the admins.
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import { governanceAuth } from '../../middleware/governanceAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { governanceAccessFor } from '../../services/governance/governanceAccess.js';
import { auditAdminRead } from '../../services/run/adminReadAudit.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { logAuditDurably } from '../../services/AuditLogService.js';
import {
  readEvidenceContent,
  readEvidenceRecord,
  sendEvidence
} from '../../services/chat/evidenceRecord.js';
import { caseFileContentOf, caseFileOfRun } from '../../services/caseFile/caseFile.js';
import { recordCaseFile } from '../../telemetry/metrics.js';

/**
 * A member of Governance reads evidence through an open access to the person it is about, and
 * only once the read is on record.
 *
 * @param {import('express').Request} req
 * @param {'chatEvidence'|'runEvidence'} resource
 * @param {string} resourceId
 * @param {Object} doc - The evidence record
 * @param {string} [chatId] - The chat it belongs to
 * @throws {ServiceError} `GOVERNANCE_ACCESS_REQUIRED` without an access
 */
async function requireAccess(req, resource, resourceId, doc, chatId) {
  const access = await governanceAccessFor(req.user, {
    ownerId: doc.ownerId,
    chatId,
    at: doc.data.startedAt
  });
  if (!access) {
    throw new ServiceError(
      'GOVERNANCE_ACCESS_REQUIRED',
      'Open an access to this person on the Governance page first'
    );
  }
  await auditAdminRead({ user: req.user, resource, resourceId, accessId: access.id });
}

export default function registerAdminEvidenceRoutes(app) {
  /**
   * @swagger
   * /api/admin/chats/{chatId}/evidence/{messageId}:
   *   get:
   *     summary: The evidence record of any answer (governance)
   *     description: Same body as the owner's endpoint. Only for members of the Governance group with an open access to the person. The read is written to the audit log.
   *     tags: [Admin]
   *     parameters:
   *       - { in: path, name: chatId, required: true, schema: { type: string } }
   *       - { in: path, name: messageId, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: The evidence record }
   *       403: { description: No open access to the person (GOVERNANCE_ACCESS_REQUIRED) }
   *       404: { description: No record, or switched off (EVIDENCE_NOT_RECORDED) }
   */
  app.get(
    buildServerPath('/api/admin/chats/:chatId/evidence/:messageId'),
    governanceAuth,
    async (req, res) => {
      const { chatId, messageId } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(messageId, 'message');
      const doc = await readEvidenceRecord({ kind: 'chat', id: chatId, messageId });
      await requireAccess(req, 'chatEvidence', `${chatId}/${messageId}`, doc, chatId);
      sendEvidence(res, doc);
    }
  );

  /**
   * @swagger
   * /api/admin/chats/{chatId}/evidence/{messageId}/content/{sha256}:
   *   get:
   *     summary: One piece of content an answer's evidence record names (governance)
   *     tags: [Admin]
   *     parameters:
   *       - { in: path, name: chatId, required: true, schema: { type: string } }
   *       - { in: path, name: messageId, required: true, schema: { type: string } }
   *       - { in: path, name: sha256, required: true, schema: { type: string, pattern: '^[a-f0-9]{64}$' } }
   *     responses:
   *       200: { description: The content, application/json }
   *       400: { description: Not a lower-case hex SHA-256 (BAD_REQUEST) }
   *       403: { description: No open access to the person (GOVERNANCE_ACCESS_REQUIRED) }
   *       404: { description: No such content, or switched off (EVIDENCE_NOT_RECORDED) }
   */
  app.get(
    buildServerPath('/api/admin/chats/:chatId/evidence/:messageId/content/:sha256'),
    governanceAuth,
    async (req, res) => {
      const { chatId, messageId, sha256 } = req.params;
      assertValidId(chatId, 'chat');
      assertValidId(messageId, 'message');
      const doc = await readEvidenceRecord({ kind: 'chat', id: chatId, messageId });
      await requireAccess(req, 'chatEvidence', `${chatId}/${messageId}/${sha256}`, doc, chatId);
      const content = await readEvidenceContent({ kind: 'chat', id: chatId, messageId, sha256 });
      sendEvidence(res, content);
    }
  );

  /**
   * @swagger
   * /api/admin/runs/{runId}/evidence:
   *   get:
   *     summary: The evidence record of any run without a chat (governance)
   *     tags: [Admin]
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: The evidence record }
   *       403: { description: No open access to the person (GOVERNANCE_ACCESS_REQUIRED) }
   *       404: { description: No record, or switched off (EVIDENCE_NOT_RECORDED) }
   */
  app.get(buildServerPath('/api/admin/runs/:runId/evidence'), governanceAuth, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    const doc = await readEvidenceRecord({ kind: 'run', id: runId });
    await requireAccess(req, 'runEvidence', runId, doc);
    sendEvidence(res, doc);
  });

  /**
   * @swagger
   * /api/admin/runs/{runId}/evidence/content/{sha256}:
   *   get:
   *     summary: One piece of a run's evidence content (governance)
   *     tags: [Admin]
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: path, name: sha256, required: true, schema: { type: string, pattern: '^[a-f0-9]{64}$' } }
   *     responses:
   *       200: { description: The content, application/json }
   *       400: { description: Not a lower-case hex SHA-256 (BAD_REQUEST) }
   *       403: { description: No open access to the person (GOVERNANCE_ACCESS_REQUIRED) }
   *       404: { description: No such content, or switched off (EVIDENCE_NOT_RECORDED) }
   */
  app.get(
    buildServerPath('/api/admin/runs/:runId/evidence/content/:sha256'),
    governanceAuth,
    async (req, res) => {
      const { runId, sha256 } = req.params;
      assertValidId(runId, 'run');
      const doc = await readEvidenceRecord({ kind: 'run', id: runId });
      await requireAccess(req, 'runEvidence', `${runId}/${sha256}`, doc);
      const content = await readEvidenceContent({ kind: 'run', id: runId, sha256 });
      sendEvidence(res, content);
    }
  );

  /**
   * @swagger
   * /api/admin/runs/{runId}/case-file:
   *   get:
   *     summary: Any run as a case file without content (admin)
   *     description: >-
   *       What the run did, step by step, with the size of every text and none of the texts.
   *       Only the run's owner can save a file with content. The read is written to the audit
   *       log. See docs/case-files.md.
   *     tags: [Admin]
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *       - { in: query, name: content, schema: { type: string, enum: [none], default: none } }
   *     responses:
   *       200: { description: The case file }
   *       400: { description: Another value of `content` (VALIDATION_FAILED) }
   *       404: { description: No record was kept for the run (EVIDENCE_NOT_RECORDED) }
   */
  app.get(buildServerPath('/api/admin/runs/:runId/case-file'), adminAuth, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    const content = caseFileContentOf(req.query.content, ['none']);
    const file = await caseFileOfRun({ runId, content });
    // The file leaves iHub: no file without its audit entry on disk.
    await logAuditDurably({
      req,
      action: 'read',
      resource: 'caseFile',
      resourceId: runId,
      summary: `Saved run ${runId} as a case file without content`
    });
    recordCaseFile(content, 'admin');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(file);
  });
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The exports people make of the chats of their own (`docs/chat-export.md`), while
 * **Admin → Governance** allows it. The exports of other people's chats are in
 * `routes/admin/governance.js`.
 *
 * @module routes/chatExports
 */
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { authenticatedOnly } from '../middleware/authRequired.js';
import { ownChatExports } from '../services/chatExport/ChatExportService.js';
import { buildServerPath } from '../utils/basePath.js';
import { sendCreated } from '../utils/created.js';
import logger from '../utils/logger.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';

const EXPORTS_PATH = '/api/chat-exports';

/**
 * Send one ZIP file of an export: `:exportId` and `:number` of the route.
 *
 * @param {import('../services/chatExport/ChatExportService.js').ChatExportService} exports
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export async function sendChatExportFile(exports, req, res) {
  const { exportId, number } = req.params;
  const file = await exports.download(req, exportId, Number(number));
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', String(file.bytes));
  res.setHeader('Content-Disposition', buildContentDisposition(file.name));
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await pipeline(Readable.from(file.content, { objectMode: false }), res);
  } catch (error) {
    // Usually the person stopped the download. The response is over either way: the
    // browser sees that the file is shorter than announced.
    logger.warn('The download of an export of chats ended early', {
      component: 'ChatExports',
      exportId,
      error: error.code || error.name
    });
    res.destroy();
  }
}

export default function registerChatExportRoutes(app) {
  /**
   * @swagger
   * /api/chat-exports:
   *   get:
   *     summary: List the exports of your own chats
   *     description: One at most, until it is deleted a day after it ended.
   *     tags:
   *       - Chats
   *     responses:
   *       200:
   *         description: The exports, as `{ items }`
   *       401:
   *         description: Nobody is signed in
   */
  app.get(buildServerPath(EXPORTS_PATH), authenticatedOnly, async (req, res) => {
    res.json({ items: await ownChatExports.list(req.user) });
  });

  /**
   * @swagger
   * /api/chat-exports:
   *   post:
   *     summary: Export your own chats
   *     description: |
   *       Starts a background job that writes the chats of the caller and their files into ZIP
   *       files. It replaces the last export of the caller.
   *     tags:
   *       - Chats
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               from:
   *                 type: string
   *                 format: date
   *                 description: Only chats that were active on this day (UTC) or later
   *               to:
   *                 type: string
   *                 format: date
   *                 description: Only chats that were started on this day (UTC) or earlier
   *     responses:
   *       201:
   *         description: The export; `Location` is the export
   *       400:
   *         description: A day is malformed, or `from` is after `to`
   *       401:
   *         description: Nobody is signed in
   *       403:
   *         description: People may not export their own chats here (`CHAT_EXPORT_NOT_ALLOWED`)
   *       409:
   *         description: The last export is not finished yet
   */
  app.post(buildServerPath(EXPORTS_PATH), authenticatedOnly, async (req, res) => {
    const { from, to } = req.body || {};
    const started = await ownChatExports.start(req, { from, to });
    sendCreated(res, `${EXPORTS_PATH}/${started.id}`, started);
  });

  /**
   * @swagger
   * /api/chat-exports/{exportId}:
   *   get:
   *     summary: Get one export of your own chats
   *     description: How far the export is and how many files it has.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: exportId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The export
   *       404:
   *         description: The caller has no such export
   */
  app.get(buildServerPath(`${EXPORTS_PATH}/:exportId`), authenticatedOnly, async (req, res) => {
    res.json(await ownChatExports.get(req.user, req.params.exportId));
  });

  /**
   * @swagger
   * /api/chat-exports/{exportId}:
   *   delete:
   *     summary: Stop or delete an export of your own chats
   *     description: The files are deleted at once. The chats stay.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: exportId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       204:
   *         description: The export is deleted
   *       404:
   *         description: The caller has no such export
   */
  app.delete(buildServerPath(`${EXPORTS_PATH}/:exportId`), authenticatedOnly, async (req, res) => {
    await ownChatExports.remove(req, req.params.exportId);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/chat-exports/{exportId}/files/{number}:
   *   get:
   *     summary: Download a file of an export of your own chats
   *     description: One of the ZIP files. Each download is written to the audit log.
   *     tags:
   *       - Chats
   *     parameters:
   *       - in: path
   *         name: exportId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: number
   *         required: true
   *         description: The number of the file, from 1
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: The ZIP file
   *         content:
   *           application/zip:
   *             schema:
   *               type: string
   *               format: binary
   *       403:
   *         description: People may not export their own chats here (`CHAT_EXPORT_NOT_ALLOWED`)
   *       404:
   *         description: The caller has no such export or file
   */
  app.get(
    buildServerPath(`${EXPORTS_PATH}/:exportId/files/:number`),
    authenticatedOnly,
    (req, res) => sendChatExportFile(ownChatExports, req, res)
  );
}

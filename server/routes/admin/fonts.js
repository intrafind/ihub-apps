// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import multer from 'multer';
import { adminAuth } from '../../middleware/adminAuth.js';
import {
  MAX_FONT_BYTES,
  addOwnFont,
  deleteOwnFont,
  listOwnFonts
} from '../../services/documents/fonts/ownFonts.js';
import { buildServerPath } from '../../utils/basePath.js';
import { sendCreated, segment } from '../../utils/created.js';
import { ServiceError } from '../../utils/ServiceError.js';

/**
 * Admin API for the fonts of the installation (`services/documents/fonts/`).
 *
 *   GET    /api/admin/fonts        every font, with what its file says about it
 *   POST   /api/admin/fonts        upload one (multipart `file`, .ttf or .otf)
 *   DELETE /api/admin/fonts/:id    delete one
 */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FONT_BYTES, files: 1, fields: 5 }
}).single('file');

/** Runs the multipart upload; its failures are answered as ServiceErrors. */
const receiveUpload = (req, res) =>
  new Promise((resolve, reject) => {
    upload(req, res, error => {
      if (!error) return resolve();
      reject(
        error.code === 'LIMIT_FILE_SIZE'
          ? new ServiceError('PAYLOAD_TOO_LARGE', 'The file is too large.')
          : new ServiceError('BAD_REQUEST', 'Invalid upload.')
      );
    });
  });

export default function registerAdminFontsRoutes(app) {
  const base = buildServerPath('/api/admin/fonts');

  app.get(base, adminAuth, async (req, res) => {
    res.json({ items: await listOwnFonts() });
  });

  app.post(base, adminAuth, async (req, res) => {
    await receiveUpload(req, res);
    if (!req.file?.buffer?.length) throw new ServiceError('BAD_REQUEST', 'No file uploaded.');
    const font = await addOwnFont(req.file.buffer);
    sendCreated(res, `/api/admin/fonts/${segment(font.id)}`, font);
  });

  app.delete(`${base}/:id`, adminAuth, async (req, res) => {
    await deleteOwnFont(req.params.id);
    res.status(204).end();
  });
}

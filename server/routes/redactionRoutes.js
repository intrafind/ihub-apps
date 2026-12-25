// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The redaction app's API (#4436): upload a file, review what was found,
 * apply, download.
 *
 * Every route needs a signed-in person and the preview feature `redaction`.
 * A job is visible only to the person who uploaded it; anyone else gets 404.
 * Errors are `application/problem+json` with a `REDACTION_*` code.
 *
 * @module routes/redactionRoutes
 */
import multer from 'multer';
import { z } from 'zod';
import configCache from '../configCache.js';
import { requireFeature } from '../featureRegistry.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import { canUserAccessResource } from '../utils/authorization.js';
import { buildServerPath } from '../utils/basePath.js';
import { sendWithLocation } from '../utils/created.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import { ServiceError } from '../utils/ServiceError.js';
import validate from '../validators/validate.js';
import { recordRedactionJob, recordUpload } from '../telemetry/metrics.js';
import { REDACTION_KINDS, REDACTION_OUTPUTS } from '../../shared/redaction/kinds.js';
import {
  applyRedactionJob,
  changeRedactionFindings,
  createRedactionJob,
  deleteRedactionJob,
  getRedactionJob,
  listRedactionFindings,
  listRedactionJobs,
  listRedactionUnits,
  PAGE_IMAGE_WIDTHS,
  readRedactionPageImage,
  readRedactionResult,
  startRedactionSweep,
  takeRedactionMapping
} from '../services/guardrails/redaction/RedactionJobService.js';

const MB = 1024 * 1024;
/** Without a configured redaction app: the schema's default. */
const DEFAULT_UPLOAD_MB = 50;

/**
 * The largest file an enabled redaction app takes: the upload is read into
 * memory, so it stops there. The app's own limit is checked once it is known.
 */
function largestUploadBytes() {
  const apps = configCache.getApps?.()?.data || [];
  const limits = apps
    .filter(app => app?.enabled !== false && app?.type === 'redaction')
    .map(app => Number(app.redactionConfig?.maxFileSizeMB) || DEFAULT_UPLOAD_MB);
  return (limits.length ? Math.max(...limits) : DEFAULT_UPLOAD_MB) * MB;
}

const MAX_LIST = 1000;

const findingsChangeSchema = z
  .object({
    remove: z.array(z.string().min(1).max(40)).max(MAX_LIST).optional(),
    restore: z.array(z.string().min(1).max(40)).max(MAX_LIST).optional(),
    addText: z
      .array(
        z
          .object({
            unit: z.string().min(1).max(20),
            start: z.number().int().min(0),
            end: z.number().int().min(1),
            kind: z.enum(REDACTION_KINDS),
            label: z.string().min(1).max(64).optional()
          })
          .strict()
      )
      .max(200)
      .optional(),
    everyOccurrence: z.array(z.string().min(1).max(40)).max(50).optional(),
    // PDF: a box drawn on a page, as fractions of the page (x0, y0, x1, y1).
    addArea: z
      .array(
        z
          .object({
            page: z.number().int().min(1).max(10000),
            box: z.array(z.number().min(0).max(1)).length(4)
          })
          .strict()
      )
      .max(200)
      .optional()
  })
  .strict();

const pageImageQuerySchema = z
  .object({
    width: z.coerce.number().int().min(PAGE_IMAGE_WIDTHS.min).max(PAGE_IMAGE_WIDTHS.max).optional()
  })
  .strict();

const applySchema = z
  .object({
    output: z.enum(REDACTION_OUTPUTS),
    deleteOriginal: z.boolean().optional()
  })
  .strict();

const pagingSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(500).optional(),
    cursor: z.string().max(200).optional()
  })
  .strict();

/** A redaction app the person may use, or a 403. */
async function redactionAppFor(user, appId) {
  if (typeof appId !== 'string' || !appId) {
    throw new ServiceError('VALIDATION_FAILED', 'appId is required', {
      details: { field: 'appId' }
    });
  }
  // As the app page itself: unpublished apps only for content admins, then the
  // group permission `apps`.
  const app = configCache.getAppForRequest(appId, user);
  if (
    !app ||
    app.enabled === false ||
    app.type !== 'redaction' ||
    !canUserAccessResource(user, 'apps', app.id)
  ) {
    throw new ServiceError('FORBIDDEN', 'You may not use this app');
  }
  return app;
}

function receiveFile(req, res, next) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: largestUploadBytes(), files: 1, fields: 10 }
  });
  upload.single('file')(req, res, error => {
    if (!error) return next();
    recordRedactionJob('rejected', 'other');
    recordUpload(
      'redaction',
      error?.code === 'LIMIT_FILE_SIZE' ? 'rejected_size' : 'rejected_other'
    );
    if (error?.code === 'LIMIT_FILE_SIZE') {
      return next(new ServiceError('REDACTION_FILE_TOO_LARGE', 'The file is too large'));
    }
    return next(new ServiceError('BAD_REQUEST', 'The upload could not be read'));
  });
}

function sendFile(res, { bytes, fileName, contentType }) {
  res.set('Content-Type', contentType);
  res.set('Content-Disposition', buildContentDisposition(fileName));
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(bytes);
}

export default function registerRedactionRoutes(app) {
  const gate = [authenticatedOnly, requireFeature('redaction')];
  startRedactionSweep();

  /**
   * @swagger
   * /api/redaction-jobs:
   *   post:
   *     summary: Start a redaction job from an uploaded file
   *     tags: [Redaction]
   *     requestBody:
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             properties:
   *               appId: { type: string }
   *               file: { type: string, format: binary }
   *     responses:
   *       202: { description: The job, analysing; Location names it }
   *       413: { description: REDACTION_FILE_TOO_LARGE or REDACTION_TOO_MANY_PAGES }
   *       415: { description: REDACTION_UNSUPPORTED_FILE }
   *       429: { description: REDACTION_LIMIT_REACHED }
   */
  app.post(buildServerPath('/api/redaction-jobs'), ...gate, receiveFile, async (req, res) => {
    const redactionApp = await redactionAppFor(req.user, req.body?.appId);
    if (!req.file) {
      throw new ServiceError('VALIDATION_FAILED', 'file is required', {
        details: { field: 'file' }
      });
    }
    let job;
    try {
      job = await createRedactionJob({ user: req.user, app: redactionApp, file: req.file });
    } catch (error) {
      const outcome = {
        REDACTION_FILE_TOO_LARGE: 'rejected_size',
        REDACTION_UNSUPPORTED_FILE: 'rejected_mime'
      }[error?.code];
      recordUpload('redaction', outcome || 'rejected_other', req.file.size);
      throw error;
    }
    recordUpload('redaction', 'accepted', req.file.size);
    sendWithLocation(res, 202, buildServerPath(`/api/redaction-jobs/${job.id}`), job);
  });

  /**
   * @swagger
   * /api/redaction-jobs:
   *   get:
   *     summary: The caller's redaction jobs
   *     tags: [Redaction]
   *     responses:
   *       200: { description: "{ items, nextCursor }" }
   */
  app.get(
    buildServerPath('/api/redaction-jobs'),
    ...gate,
    validate({ query: pagingSchema }),
    async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json(await listRedactionJobs(req.user, req.query));
    }
  );

  /**
   * @swagger
   * /api/redaction-jobs/{id}:
   *   get:
   *     summary: One redaction job (state, engines, counts)
   *     tags: [Redaction]
   *     responses:
   *       200: { description: The job }
   *       404: { description: REDACTION_JOB_NOT_FOUND }
   *   delete:
   *     summary: Delete a job with its original and result
   *     tags: [Redaction]
   *     responses:
   *       204: { description: Deleted }
   */
  app.get(buildServerPath('/api/redaction-jobs/:id'), ...gate, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json(await getRedactionJob(req.user, req.params.id));
  });

  app.delete(buildServerPath('/api/redaction-jobs/:id'), ...gate, async (req, res) => {
    await deleteRedactionJob(req.user, req.params.id);
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/redaction-jobs/{id}/findings:
   *   get:
   *     summary: What the engines found, in text order
   *     tags: [Redaction]
   *     responses:
   *       200: { description: "{ items, nextCursor }" }
   *       409: { description: REDACTION_JOB_NOT_READY while analysing }
   *   patch:
   *     summary: Change the review (untick, tick again, add a selection, every occurrence)
   *     tags: [Redaction]
   *     responses:
   *       200: { description: "{ items }: the findings that changed or were added" }
   */
  app.get(
    buildServerPath('/api/redaction-jobs/:id/findings'),
    ...gate,
    validate({ query: pagingSchema }),
    async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json(await listRedactionFindings(req.user, req.params.id, req.query));
    }
  );

  app.patch(
    buildServerPath('/api/redaction-jobs/:id/findings'),
    ...gate,
    validate({ body: findingsChangeSchema }),
    async (req, res) => {
      res.json(await changeRedactionFindings(req.user, req.params.id, req.body));
    }
  );

  /**
   * @swagger
   * /api/redaction-jobs/{id}/units:
   *   get:
   *     summary: The lines of a text job, for the review
   *     tags: [Redaction]
   *     responses:
   *       200: { description: "{ items, nextCursor }" }
   */
  app.get(
    buildServerPath('/api/redaction-jobs/:id/units'),
    ...gate,
    validate({ query: pagingSchema }),
    async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json(await listRedactionUnits(req.user, req.params.id, req.query));
    }
  );

  /**
   * @swagger
   * /api/redaction-jobs/{id}/pages/{page}/image:
   *   get:
   *     summary: One page of a PDF job as a picture, for the review
   *     tags: [Redaction]
   *     parameters:
   *       - { in: query, name: width, schema: { type: integer, minimum: 300, maximum: 1600 } }
   *     responses:
   *       200: { description: image/png }
   *       404: { description: No such page, or the original is deleted }
   */
  app.get(
    buildServerPath('/api/redaction-jobs/:id/pages/:page/image'),
    ...gate,
    validate({ query: pageImageQuerySchema }),
    async (req, res) => {
      const png = await readRedactionPageImage(
        req.user,
        req.params.id,
        Number(req.params.page),
        req.query.width
      );
      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'private, no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.send(png);
    }
  );

  /**
   * @swagger
   * /api/redaction-jobs/{id}/_apply:
   *   post:
   *     summary: Write the redacted file and check it
   *     tags: [Redaction]
   *     responses:
   *       202: { description: The job, applying; Location names it }
   */
  app.post(
    buildServerPath('/api/redaction-jobs/:id/_apply'),
    ...gate,
    validate({ body: applySchema }),
    async (req, res) => {
      const job = await applyRedactionJob(req.user, req.params.id, req.body);
      sendWithLocation(res, 202, buildServerPath(`/api/redaction-jobs/${job.id}`), job);
    }
  );

  /**
   * @swagger
   * /api/redaction-jobs/{id}/result:
   *   get:
   *     summary: The redacted file
   *     tags: [Redaction]
   *     responses:
   *       200: { description: The file }
   * /api/redaction-jobs/{id}/mapping:
   *   get:
   *     summary: The label map as CSV, once; deleted with this read
   *     tags: [Redaction]
   *     responses:
   *       200: { description: text/csv }
   *       404: { description: Already taken, or no labels }
   */
  app.get(buildServerPath('/api/redaction-jobs/:id/result'), ...gate, async (req, res) => {
    sendFile(res, await readRedactionResult(req.user, req.params.id));
  });

  app.get(buildServerPath('/api/redaction-jobs/:id/mapping'), ...gate, async (req, res) => {
    const { bytes, fileName } = await takeRedactionMapping(req.user, req.params.id);
    sendFile(res, { bytes, fileName, contentType: 'text/csv; charset=utf-8' });
  });
}

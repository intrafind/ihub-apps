// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Translated documents: upload a file, translate it, look at what was found,
 * change texts, and fetch the file.
 *
 *   POST   /api/services/documents/translations                              upload a file (`file`, `appId`); it is read, not translated yet
 *   POST   /api/services/documents/translations/{id}/_start                  translate it, or go on after a stop
 *   POST   /api/services/documents/translations/{id}/_duplicate              the same file again, for another language
 *   GET    /api/services/documents/translations                              the caller's translations, newest first
 *   GET    /api/services/documents/translations/{id}                         one of them, with its progress
 *   POST   /api/services/documents/translations/{id}/_cancel                 stop it; what is translated is kept
 *   DELETE /api/services/documents/translations/{id}                         remove it with all its files
 *   GET    /api/services/documents/translations/{id}/segments                the texts beside their translations
 *   PATCH  /api/services/documents/translations/{id}/segments/{segmentId}    change a text, or mark it as checked
 *   GET    /api/services/documents/translations/{id}/result                  the translated file
 *   GET    /api/services/documents/translations/{id}/preview                 the original or the translated file as PDF, to look at
 *
 * Signed-in people only, behind the feature `documentTranslation`. A
 * translation belongs to one person: for everybody else, admins included, it
 * does not exist (404).
 *
 * @module routes/documentTranslations
 */
import multer from 'multer';
import { z } from 'zod';
import {
  HIGHEST_MAX_FILE_SIZE_MB,
  TRANSLATION_FEATURE,
  TRANSLATION_FORMATS
} from '../../shared/documentTranslation/translation.js';
import configCache from '../configCache.js';
import { requireFeature } from '../featureRegistry.js';
import { aiAcknowledgementRequired } from '../middleware/aiAcknowledgementRequired.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import {
  isUnresolvedUserAppId,
  isStoreGrantedApp,
  resolveAppForChat
} from '../services/userApps/resolveApp.js';
import { getTranslationService } from '../services/translation/TranslationService.js';
import { translationSettings } from '../services/translation/translationSettings.js';
import { getTranslationRepository } from '../services/translation/TranslationRepository.js';
import { recordUpload } from '../telemetry/metrics.js';
import { canUserAccessResource } from '../utils/authorization.js';
import { buildServerPath } from '../utils/basePath.js';
import { segment, sendCreated, sendWithLocation } from '../utils/created.js';
import { limitFrom, pageOfList } from '../utils/pagination.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import { ServiceError } from '../utils/ServiceError.js';

const startSchema = z
  .object({
    targetLanguage: z.string().min(2).max(20),
    sourceLanguage: z.string().min(2).max(20).optional()
  })
  .strict();

const editSchema = z
  .object({
    text: z.string().min(1).max(20_000).optional(),
    checked: z.boolean().optional(),
    applyToAll: z.boolean().optional()
  })
  .strict()
  .refine(body => body.text !== undefined || body.checked !== undefined, {
    message: 'Send a text, or whether it is checked'
  });

const previewSchema = z.object({ side: z.enum(['original', 'translation']) }).strict();

function parsed(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  throw new ServiceError('VALIDATION_FAILED', 'The request is not valid', {
    details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message }))
  });
}

/** The app of a translation, when the caller may use it now. */
async function appFor(user, appId) {
  const found = appId ? await resolveAppForChat(appId, user) : null;
  const isAllowed =
    found?.app &&
    !isUnresolvedUserAppId(appId, found) &&
    (isStoreGrantedApp(found) || canUserAccessResource(user, 'apps', found.app.id));
  if (!isAllowed) throw new ServiceError('NOT_FOUND', 'App not found');
  return found.app;
}

/** What the owner sees of a translation. */
function viewOf(record) {
  const { id, appId, name, bytes, format, status, step, progress, error } = record;
  const { targetLanguage, sourceLanguage, modelId, createdAt, updatedAt, finishedAt } = record;
  const { retentionHours } = translationSettings(configCache.getPlatform());
  return {
    id,
    appId,
    name,
    bytes,
    format,
    status,
    step: step ?? null,
    progress: progress ?? null,
    error: error ?? null,
    targetLanguage: targetLanguage ?? null,
    sourceLanguage: sourceLanguage ?? null,
    modelId: modelId ?? null,
    parts: record.parts,
    // The names of the sheets of an Excel file.
    ...(record.partNames ? { partNames: record.partNames } : {}),
    words: record.words,
    segments: record.segments,
    leftOut: record.leftOut,
    estimatedTokens: record.estimatedTokens,
    counts: record.counts ?? null,
    // The file lags behind the texts until it is written again.
    isBuilt: record.status === 'done' && record.builtRevision === record.revision,
    // Counts the changes of the texts: a preview of another number shows older ones.
    revision: record.revision ?? null,
    createdAt,
    updatedAt,
    finishedAt: finishedAt ?? null,
    // When it is removed, if nothing changes any more.
    expiresAt: new Date(Date.parse(updatedAt) + retentionHours * 3_600_000).toISOString()
  };
}

/** The file of the request, in memory: the worker needs it whole anyway. */
function receiveFile(req, res, next) {
  // The app's own limit is checked when the app is known.
  const maxMB = HIGHEST_MAX_FILE_SIZE_MB;
  const upload = multer({
    storage: multer.memoryStorage(),
    // Browsers send file names as UTF-8.
    defParamCharset: 'utf8',
    limits: { fileSize: maxMB * 1024 * 1024, files: 1, fields: 5 }
  }).single('file');
  upload(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE') {
      recordUpload('translation', 'rejected_size');
      return next(
        new ServiceError('TRANSLATION_FILE_TOO_LARGE', `The file is larger than ${maxMB} MB`, {
          details: { maxMB }
        })
      );
    }
    if (error instanceof multer.MulterError) {
      return next(new ServiceError('BAD_REQUEST', 'Send exactly one file in the "file" field'));
    }
    return next(error);
  });
}

function needsStorage(req, res, next) {
  if (getTranslationRepository().isAvailable()) return next();
  throw new ServiceError('STORAGE_UNAVAILABLE', 'Files cannot be stored on this installation');
}

/**
 * @param {import('express').Express} app
 * @param {Object} [deps] - For tests.
 */
export default function registerDocumentTranslationRoutes(
  app,
  { service = getTranslationService() } = {}
) {
  const guards = [authenticatedOnly, requireFeature(TRANSLATION_FEATURE), needsStorage];
  const path = suffix => buildServerPath(`/api/services/documents/translations${suffix}`);

  /**
   * @swagger
   * /api/services/documents/translations:
   *   post:
   *     summary: Upload a file to translate
   *     description: Reads the file and answers what it holds. Nothing is sent to a model yet.
   *     tags: [Document translations]
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             required: [file, appId]
   *             properties:
   *               file: { type: string, format: binary }
   *               appId: { type: string }
   *     responses:
   *       201: { description: The translation, with the status `ready` }
   *       400: { description: The file is protected, damaged, has macros or holds no text }
   *       413: { description: The file is too large or has too many words }
   *       415: { description: The file type cannot be translated }
   */
  app.post(path(''), guards, receiveFile, async (req, res) => {
    if (!req.file) throw new ServiceError('BAD_REQUEST', 'Send a file in the "file" field');
    const translationApp = await appFor(req.user, req.body?.appId);
    if (translationApp.type !== 'translation') {
      throw new ServiceError('BAD_REQUEST', 'This app does not translate documents');
    }
    const record = await service.create(req.user, {
      app: translationApp,
      file: { name: req.file.originalname || 'document', data: req.file.buffer }
    });
    recordUpload('translation', 'success', req.file.size);
    return sendCreated(
      res,
      `/api/services/documents/translations/${segment(record.id)}`,
      viewOf(record)
    );
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}/_start:
   *   post:
   *     summary: Translate an uploaded file
   *     description: Also continues one that was stopped, paused by a usage limit, or failed.
   *     tags: [Document translations]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [targetLanguage]
   *             properties:
   *               targetLanguage: { type: string, example: de }
   *               sourceLanguage: { type: string, example: en }
   *     responses:
   *       202: { description: The translation waits for its turn or runs }
   *       409: { description: It runs already or is finished }
   */
  app.post(path('/:id/_start'), guards, aiAcknowledgementRequired, async (req, res) => {
    const body = parsed(startSchema, req.body);
    const { appId } = await service.get(req.user, req.params.id);
    const translationApp = await appFor(req.user, appId);
    const record = await service.start(req.user, req.params.id, { app: translationApp, ...body });
    return sendWithLocation(
      res,
      202,
      `/api/services/documents/translations/${segment(record.id)}`,
      viewOf(record)
    );
  });

  /**
   * @swagger
   * /api/services/documents/translations:
   *   get:
   *     summary: The caller's translations, the newest first
   *     tags: [Document translations]
   *     parameters:
   *       - { in: query, name: appId, schema: { type: string } }
   *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200: { description: "`{ items, nextCursor }`" }
   */
  app.get(path(''), guards, async (req, res) => {
    const records = await service.list(req.user);
    const { appId, cursor } = req.query;
    const page = pageOfList(
      records.filter(record => !appId || record.appId === appId),
      { limit: limitFrom(req.query.limit, { fallback: 20, max: 100 }), cursor }
    );
    return res.json({ ...page, items: page.items.map(viewOf) });
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}:
   *   get:
   *     summary: One translation with its progress
   *     tags: [Document translations]
   *     responses:
   *       200: { description: The translation }
   *       404: { description: It does not exist, or belongs to somebody else }
   *   delete:
   *     summary: Remove a translation with all its files
   *     tags: [Document translations]
   *     responses:
   *       204: { description: Removed }
   */
  app.get(path('/:id'), guards, async (req, res) =>
    res.json(viewOf(await service.get(req.user, req.params.id)))
  );

  app.delete(path('/:id'), guards, async (req, res) => {
    await service.remove(req.user, req.params.id);
    return res.status(204).end();
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}/_cancel:
   *   post:
   *     summary: Stop a translation
   *     description: What is translated is kept; `_start` goes on with it.
   *     tags: [Document translations]
   *     responses:
   *       200: { description: The translation }
   */
  app.post(path('/:id/_cancel'), guards, async (req, res) =>
    res.json(viewOf(await service.cancel(req.user, req.params.id)))
  );

  /**
   * @swagger
   * /api/services/documents/translations/{id}/_duplicate:
   *   post:
   *     summary: Take the same file again, to translate it into another language
   *     tags: [Document translations]
   *     responses:
   *       201: { description: A new translation, with the status `ready` }
   */
  app.post(path('/:id/_duplicate'), guards, async (req, res) => {
    const { appId } = await service.get(req.user, req.params.id);
    const translationApp = await appFor(req.user, appId);
    const record = await service.duplicate(req.user, req.params.id, { app: translationApp });
    return sendCreated(
      res,
      `/api/services/documents/translations/${segment(record.id)}`,
      viewOf(record)
    );
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}/segments:
   *   get:
   *     summary: The texts of a finished translation beside their originals
   *     tags: [Document translations]
   *     parameters:
   *       - { in: query, name: part, description: 'Slide 1, 2, …', schema: { type: integer } }
   *       - { in: query, name: open, description: Only texts that still need a look, schema: { type: boolean } }
   *       - { in: query, name: limit, schema: { type: integer, default: 100, maximum: 500 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200: { description: "`{ items, nextCursor }`" }
   *       409: { description: The translation is not finished }
   */
  app.get(path('/:id/segments'), guards, async (req, res) => {
    const segments = await service.segments(req.user, req.params.id, {
      part: limitFrom(req.query.part, { fallback: undefined, max: Number.MAX_SAFE_INTEGER }),
      open: req.query.open === 'true'
    });
    return res.json(
      pageOfList(segments, {
        limit: limitFrom(req.query.limit, { fallback: 100, max: 500 }),
        cursor: req.query.cursor
      })
    );
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}/sheets/{part}:
   *   get:
   *     summary: A sheet of an Excel file as a table
   *     description: "Cells hold a `text`, or the `id` of a text from `segments`. Long sheets are cut."
   *     tags: [Document translations]
   *     parameters:
   *       - { in: path, name: part, required: true, description: "The number of the sheet, from 1", schema: { type: integer } }
   *     responses:
   *       200: { description: "`{ name, columns, rows }`" }
   *       404: { description: The file has no such sheet }
   */
  app.get(path('/:id/sheets/:part'), guards, async (req, res) =>
    res.json(await service.sheet(req.user, req.params.id, Number(req.params.part)))
  );

  /**
   * @swagger
   * /api/services/documents/translations/{id}/segments/{segmentId}:
   *   patch:
   *     summary: Change a translated text, or mark it as checked
   *     description: Saved at once. The file is written again in the background.
   *     tags: [Document translations]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               text: { type: string, description: With the formatting marks of the source }
   *               checked: { type: boolean }
   *               applyToAll: { type: boolean, description: Everywhere the same source text stands }
   *     responses:
   *       200: { description: The translation }
   */
  app.patch(path('/:id/segments/:segmentId'), guards, async (req, res) => {
    const change = parsed(editSchema, req.body);
    const { id, segmentId } = req.params;
    const record = await service.edit(req.user, id, Number(segmentId), change);
    // The next download waits for this; a failure shows there.
    if (change.text !== undefined) service.ensureBuilt(req.user, id).catch(() => {});
    return res.json(viewOf(record));
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}/result:
   *   get:
   *     summary: The translated file
   *     tags: [Document translations]
   *     responses:
   *       200: { description: The file }
   *       409: { description: The translation is not finished }
   */
  app.get(path('/:id/result'), guards, async (req, res) => {
    const { name, data, format } = await service.result(req.user, req.params.id);
    res.setHeader('Content-Type', TRANSLATION_FORMATS[format]);
    res.setHeader('Content-Disposition', buildContentDisposition(name));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(data);
  });

  /**
   * @swagger
   * /api/services/documents/translations/{id}/preview:
   *   get:
   *     summary: The original or the translated file as PDF
   *     description: Only to look at. Needs an installed PDF conversion integration.
   *     tags: [Document translations]
   *     parameters:
   *       - { in: query, name: side, required: true, schema: { type: string, enum: [original, translation] } }
   *     responses:
   *       200: { description: The PDF }
   *       409: { description: The translation is not finished }
   *       502: { description: The file could not be converted }
   *       503: { description: No service converts files to PDF, or it is busy }
   */
  app.get(path('/:id/preview'), guards, async (req, res) => {
    const { side } = parsed(previewSchema, req.query);
    const pdf = await service.pages(req.user, req.params.id, side);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(pdf);
  });
}

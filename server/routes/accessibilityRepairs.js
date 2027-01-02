// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PDF accessibility repair: upload PDFs or a ZIP archive, get copies that look
 * the same and that a screen reader can follow, and the pages a person has to
 * look at.
 *
 *   POST   /api/services/documents/accessibility-repairs                              upload (`files`); the repair starts by itself
 *   GET    /api/services/documents/accessibility-repairs                              the caller's repairs, newest first
 *   GET    /api/services/documents/accessibility-repairs/{id}                         one of them, with its progress
 *   DELETE /api/services/documents/accessibility-repairs/{id}                         remove it with all its files
 *   POST   /api/services/documents/accessibility-repairs/{id}/_cancel                 stop it; what is repaired is kept
 *   POST   /api/services/documents/accessibility-repairs/{id}/_resume                 go on, and try failed files again
 *   GET    /api/services/documents/accessibility-repairs/{id}/report                  what became of each file (`format=json|csv`)
 *   GET    /api/services/documents/accessibility-repairs/{id}/archive                 every file at its old place, as ZIP with the report
 *   GET    /api/services/documents/accessibility-repairs/{id}/files                   the files
 *   GET    /api/services/documents/accessibility-repairs/{id}/files/{fileId}          one file with its open pages and pictures
 *   PATCH  /api/services/documents/accessibility-repairs/{id}/files/{fileId}          words for pictures, title, language, pages looked at
 *   GET    /api/services/documents/accessibility-repairs/{id}/files/{fileId}/reading-list  what a screen reader meets, in order
 *   GET    /api/services/documents/accessibility-repairs/{id}/files/{fileId}/pages/{page}  how a page is read, block by block
 *   POST   /api/services/documents/accessibility-repairs/{id}/files/{fileId}/pages/{page}/_correct  move, name, join or silence its blocks
 *   GET    /api/services/documents/accessibility-repairs/{id}/files/{fileId}/result   the repaired PDF
 *   GET    /api/services/documents/accessibility-repairs/{id}/files/{fileId}/original the uploaded PDF
 *
 * Signed-in people and programs that act for one, behind the feature
 * `pdfAccessibility`. A repair belongs to one person: for everybody else,
 * admins included, it does not exist (404).
 *
 * @module routes/accessibilityRepairs
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import {
  FILE_STATUSES,
  isRepaired,
  LANGUAGE_TAG,
  MAX_ALT_LENGTH,
  MAX_TITLE_LENGTH,
  PDF_ACCESSIBILITY_FEATURE
} from '../../shared/pdfAccessibility/repair.js';
import configCache from '../configCache.js';
import { requireFeature } from '../featureRegistry.js';
import { aiAcknowledgementRequired } from '../middleware/aiAcknowledgementRequired.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import { writeZip, ZipLimitError } from '../services/artifacts/artifactZip.js';
import { logAudit } from '../services/AuditLogService.js';
import { getAccessibilityRepairRepository } from '../services/documents/accessibility/service/AccessibilityRepairRepository.js';
import { getAccessibilityRepairService } from '../services/documents/accessibility/service/AccessibilityRepairService.js';
import { picturesOf } from '../services/documents/accessibility/service/pictures.js';
import { openPagesOf } from '../services/documents/accessibility/service/repairOneFile.js';
import {
  REPORT_FILES,
  reportCsv
} from '../services/documents/accessibility/service/repairReport.js';
import { repairSettings } from '../services/documents/accessibility/service/repairSettings.js';
import { usableAppFor } from '../services/userApps/usableApp.js';
import { recordUpload } from '../telemetry/metrics.js';
import { REVIEW_ROLES } from '../services/documents/accessibility/engine/applyReview.js';
import { buildServerPath } from '../utils/basePath.js';
import { parseIfMatch } from '../utils/configRevision.js';
import { segment, sendWithLocation } from '../utils/created.js';
import logger from '../utils/logger.js';
import { limitFrom, pageOfList } from '../utils/pagination.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import { ServiceError } from '../utils/ServiceError.js';

const MB = 1024 * 1024;
const APP_TYPE = 'accessibility-repair';
/** Single files of one upload; more come as an archive. */
const MAX_PARTS = 100;
/** So long the rest of an upload that is too large may still come in. */
const REFUSED_UPLOAD_MS = 3000;
const AUDIT_RESOURCE = 'pdfAccessibilityRepair';
/** Blocks of one page that can be corrected. */
const MAX_BLOCKS = 5000;
/** Faults named in an answer; a body full of them must not make a huge one. */
const MAX_NAMED_FAULTS = 20;
const RESOURCE = '/api/services/documents/accessibility-repairs';

const languageSchema = z.string().regex(LANGUAGE_TAG, 'Use a language code such as "de"');

const uploadSchema = z
  .object({
    appId: z.string().min(1).max(200),
    language: z.union([z.literal(''), languageSchema]).optional(),
    describePictures: z.enum(['true', 'false']).optional(),
    reviewPages: z.enum(['true', 'false']).optional()
  })
  .strict();

const editSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH).optional(),
    language: languageSchema.optional(),
    pictures: z
      .array(
        z
          .object({
            id: z.number().int().min(0),
            alt: z.string().max(MAX_ALT_LENGTH).optional(),
            isDecorative: z.boolean().optional()
          })
          .strict()
          .refine(({ alt, isDecorative }) => isDecorative || alt?.trim(), {
            message: 'Describe the picture, or mark it as decoration'
          })
      )
      .max(1000)
      .optional(),
    checkedPages: z.array(z.number().int().min(1)).max(100_000).optional()
  })
  .strict()
  .refine(body => Object.keys(body).length > 0, { message: 'Send at least one change' });

const blockId = z.number().int().min(1).max(MAX_BLOCKS);
/** Counted before each id is looked at: a list of lists can hold millions of them. */
const joinSchema = z
  .custom(
    join =>
      Array.isArray(join) &&
      join.reduce((sum, ids) => sum + (Array.isArray(ids) ? ids.length : 1), 0) <= MAX_BLOCKS,
    `Send lists with at most ${MAX_BLOCKS} blocks together`
  )
  .pipe(z.array(z.array(blockId).min(2)));
const correctionSchema = z
  .object({
    order: z.array(blockId).max(MAX_BLOCKS),
    roles: z
      .array(z.object({ id: blockId, role: z.enum(REVIEW_ROLES) }).strict())
      .max(MAX_BLOCKS)
      .optional(),
    join: joinSchema.optional(),
    tables: z
      .array(
        z
          .object({
            id: blockId,
            headRows: z.number().int().min(0).max(100).optional(),
            headColumns: z.number().int().min(0).max(3).optional(),
            asText: z.enum(['rows', 'columns']).optional()
          })
          .strict()
      )
      .max(MAX_BLOCKS)
      .optional()
  })
  .strict();

const reportSchema = z
  .object({
    format: z.enum(['json', 'csv']).default('json'),
    language: languageSchema.optional()
  })
  .strict();

const filesSchema = z.object({ status: z.enum(FILE_STATUSES).optional() });

function parsed(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  throw new ServiceError('VALIDATION_FAILED', 'The request is not valid', {
    details: result.error.issues
      .slice(0, MAX_NAMED_FAULTS)
      .map(({ path: at, message }) => ({ field: at.join('.'), message }))
  });
}

/** The app of a repair, while the person may use it: the right to repair PDFs is the right to its app. */
async function repairAppFor(user, appId) {
  const repairApp = await usableAppFor(user, appId);
  if (repairApp.type !== APP_TYPE) {
    throw new ServiceError('BAD_REQUEST', 'This app does not repair PDFs');
  }
  return repairApp;
}

/** The texts of the app, with those an admin changed: in the language of the person, or in English. */
const wordsFor = language =>
  [language?.split('-')[0], 'en']
    .map(tag => tag && configCache.getLocalizations(tag)?.data?.accessibilityRepair)
    .find(Boolean);

/** What the owner sees of a repair. */
function viewOf(record) {
  const { id, appId, name, uploads, status, counts, current, error, createdAt, updatedAt } = record;
  const { retentionHours } = repairSettings(configCache.getPlatform());
  return {
    id,
    appId,
    name,
    uploads,
    status,
    counts,
    current: current || [],
    error: error ?? null,
    language: record.language,
    createdAt,
    updatedAt,
    finishedAt: record.finishedAt ?? null,
    // When it is removed, if nothing changes any more.
    expiresAt: new Date(Date.parse(updatedAt) + retentionHours * 3_600_000).toISOString()
  };
}

function fileViewOf(file) {
  return {
    id: file.id,
    path: file.path,
    bytes: file.bytes,
    status: file.status,
    reason: file.reason ?? null,
    pages: file.pages,
    pagesToCheck: file.pagesToCheck,
    check: file.check ?? 'notChecked',
    resultBytes: file.resultBytes ?? null,
    hasOriginal: !file.isMissing,
    ...(isRepaired(file.status)
      ? {
          // Counts the changes of a person; the copy lags behind until it is written again.
          revision: file.revision,
          isBuilt: file.builtRevision === file.revision,
          // The last changes could not be written: the copy is the one from before them.
          hasFailedBuild:
            file.builtRevision !== file.revision && file.failedBuild?.revision === file.revision
        }
      : {})
  };
}

function detailsOf({ file, content }) {
  const { report, title, language, checkedPages } = content;
  return {
    ...fileViewOf(file),
    title,
    language,
    openPages: openPagesOf(content),
    notedPages: report.needsPerson,
    checkedPages,
    checkRules: report.check.rules || [],
    pictures: picturesOf(content)
  };
}

const removeUploads = dir =>
  rm(dir, { recursive: true, force: true }).catch(error =>
    logger.warn('The files of an upload could not be removed', {
      component: 'PdfAccessibility',
      errorType: error?.code
    })
  );

/** The files of the request, on disk: an archive can be larger than the memory. */
function receiveFiles(req, res, next) {
  const { maxUploadMB } = repairSettings(configCache.getPlatform());
  const refuse = () => {
    recordUpload('pdf_accessibility', 'rejected_size');
    next(
      new ServiceError('REPAIR_TOO_LARGE', `The upload is larger than ${maxUploadMB} MB`, {
        details: { maxMB: maxUploadMB }
      })
    );
  };
  // The parts have names and separators of their own.
  const mostBytes = maxUploadMB * MB + MB;
  if (Number(req.headers['content-length']) > mostBytes) return refuse();
  mkdtemp(path.join(os.tmpdir(), 'ihub-pdf-repair-')).then(dir => {
    req.repairUploadDir = dir;
    // Whatever happens next, also when the person leaves during the upload.
    res.once('close', () => removeUploads(dir));
    let number = 0;
    let bytes = 0;
    let isRefused = false;
    // An upload in chunks does not say its size before.
    const count = part => {
      bytes += part.length;
      if (bytes <= mostBytes) return;
      isRefused = true;
      req.off('data', count);
      req.unpipe();
      // Thrown away for a moment, so that the answer arrives. Then the connection ends.
      req.resume();
      res.once('finish', () => setTimeout(() => req.destroy(), REFUSED_UPLOAD_MS).unref());
      refuse();
    };
    req.on('data', count);
    multer({
      storage: multer.diskStorage({
        destination: dir,
        filename: (_req, _file, done) => done(null, `upload-${(number += 1)}`)
      }),
      // Browsers send file names as UTF-8.
      defParamCharset: 'utf8',
      limits: { fileSize: maxUploadMB * MB, files: MAX_PARTS, fields: 5, fieldSize: 1000 }
    }).array('files', MAX_PARTS)(req, res, error => {
      if (isRefused) return undefined;
      if (error?.code === 'LIMIT_FILE_SIZE') return refuse();
      if (error instanceof multer.MulterError) {
        return next(
          new ServiceError('BAD_REQUEST', `Send 1 to ${MAX_PARTS} files in the "files" field`)
        );
      }
      if (error) return next(error);
      const total = (req.files || []).reduce((sum, { size }) => sum + size, 0);
      return total > maxUploadMB * MB ? refuse() : next();
    });
  }, next);
  return undefined;
}

function needsStorage(req, res, next) {
  if (getAccessibilityRepairRepository().isAvailable()) return next();
  throw new ServiceError('STORAGE_UNAVAILABLE', 'Files cannot be stored on this installation');
}

function sendFile(res, { name, data, type }) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', buildContentDisposition(name));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(data);
}

const audit = (req, action, { id, counts }, summary) =>
  logAudit({ req, action, resource: AUDIT_RESOURCE, resourceId: id, summary, details: counts });

/**
 * @param {import('express').Express} app
 * @param {Object} [deps] - For tests.
 */
export default function registerAccessibilityRepairRoutes(
  app,
  { service = getAccessibilityRepairService() } = {}
) {
  const guards = [authenticatedOnly, requireFeature(PDF_ACCESSIBILITY_FEATURE), needsStorage];
  // An upload writes whole archives to the disk. Counted per person, because an office
  // often shares one address; the guards before it let only signed-in people through.
  const uploadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    keyGenerator: req => String(req.user.id),
    standardHeaders: true,
    legacyHeaders: false
  });
  const at = suffix => buildServerPath(`${RESOURCE}${suffix}`);

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs:
   *   post:
   *     summary: Upload PDF files or ZIP archives to repair for accessibility
   *     description: The repair starts by itself. Files of an archive that are no PDFs are handed back as they are.
   *     tags: [PDF accessibility repairs]
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             required: [files, appId]
   *             properties:
   *               files: { type: array, items: { type: string, format: binary } }
   *               language: { type: string, example: de-DE, description: "Of all files. Without it, each file is looked at." }
   *               describePictures: { type: boolean, default: true, description: "Let a model of this installation describe pictures that have no description" }
   *               reviewPages: { type: boolean, description: "Let a model of this installation look at each page and correct how it is read. Without it, the value of `describePictures`" }
   *               appId: { type: string, description: "The app to repair with, of the type `accessibility-repair`; you need access to it" }
   *     responses:
   *       202: { description: The repair waits for its turn or runs }
   *       400: { description: "`REPAIR_NOTHING_TO_REPAIR` or `REPAIR_ARCHIVE_UNREADABLE`, or `VALIDATION_FAILED` without `appId`" }
   *       404: { description: "The app does not exist, or you have no access to it" }
   *       409: { description: "`REPAIR_LIMIT_REACHED`: remove an older repair first" }
   *       413: { description: "`REPAIR_TOO_LARGE` or `REPAIR_TOO_MANY_FILES`" }
   */
  app.post(
    at(''),
    guards,
    uploadLimiter,
    aiAcknowledgementRequired,
    receiveFiles,
    async (req, res) => {
      if (!req.files?.length)
        throw new ServiceError('BAD_REQUEST', 'Send files in the "files" field');
      const { appId, language, describePictures, reviewPages } = parsed(uploadSchema, req.body);
      const repairApp = await repairAppFor(req.user, appId);
      const record = await service.create(req.user, {
        uploads: req.files,
        app: repairApp,
        language: language || null,
        describePictures: describePictures !== 'false',
        // Who wants no model to see the pictures wants none to see the pages either.
        reviewPages: (reviewPages ?? describePictures) !== 'false'
      });
      recordUpload(
        'pdf_accessibility',
        'success',
        req.files.reduce((sum, { size }) => sum + size, 0)
      );
      audit(req, 'create', record, `Started the repair of ${record.counts.files} file(s)`);
      return sendWithLocation(res, 202, `${RESOURCE}/${segment(record.id)}`, viewOf(record));
    }
  );

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs:
   *   get:
   *     summary: The caller's repairs, the newest first
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: query, name: appId, schema: { type: string } }
   *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200: { description: "`{ items, nextCursor }`" }
   */
  app.get(at(''), guards, async (req, res) => {
    const { appId, cursor } = req.query;
    const page = pageOfList(
      (await service.list(req.user)).filter(record => !appId || record.appId === appId),
      { limit: limitFrom(req.query.limit, { fallback: 20, max: 100 }), cursor }
    );
    return res.json({ ...page, items: page.items.map(viewOf) });
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}:
   *   get:
   *     summary: One repair with its progress
   *     description: "`counts` holds the files per state; `current` the files that are worked on."
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       200: { description: The repair }
   *       404: { description: It does not exist, or belongs to somebody else }
   *   delete:
   *     summary: Remove a repair with all its files
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       204: { description: Removed }
   */
  app.get(at('/:id'), guards, async (req, res) =>
    res.json(viewOf(await service.get(req.user, req.params.id)))
  );

  app.delete(at('/:id'), guards, async (req, res) => {
    const record = await service.get(req.user, req.params.id);
    await service.remove(req.user, req.params.id);
    audit(req, 'delete', record, `Removed a repair of ${record.counts.files} file(s)`);
    return res.status(204).end();
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/_cancel:
   *   post:
   *     summary: Stop a repair
   *     description: Repaired files are kept; `_resume` goes on with the others.
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       200: { description: The repair }
   */
  app.post(at('/:id/_cancel'), guards, async (req, res) => {
    const record = await service.cancel(req.user, req.params.id);
    audit(req, 'update', record, 'Stopped a repair of PDFs');
    return res.json(viewOf(record));
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/_resume:
   *   post:
   *     summary: Go on with a stopped repair, and try failed files again
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       202: { description: The repair waits for its turn or runs }
   *       404: { description: "The repair does not exist or belongs to somebody else, or you have no access to its app any more" }
   *       409: { description: "`REPAIR_ALREADY_STARTED`: it runs, or nothing is left to do" }
   */
  app.post(at('/:id/_resume'), guards, aiAcknowledgementRequired, async (req, res) => {
    const { appId } = await service.get(req.user, req.params.id);
    await repairAppFor(req.user, appId);
    const record = await service.resume(req.user, req.params.id);
    audit(req, 'update', record, 'Continued a repair of PDFs');
    return sendWithLocation(res, 202, `${RESOURCE}/${segment(record.id)}`, viewOf(record));
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/report:
   *   get:
   *     summary: What became of each file, and which pages a person has to look at
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: query, name: format, schema: { type: string, enum: [json, csv], default: json } }
   *       - { in: query, name: language, description: Of the words in a CSV file, schema: { type: string, example: de } }
   *     responses:
   *       200: { description: The report }
   */
  app.get(at('/:id/report'), guards, async (req, res) => {
    const { format, language } = parsed(reportSchema, req.query);
    const report = await service.report(req.user, req.params.id);
    if (format === 'json') return res.json(report);
    return sendFile(res, {
      name: 'report.csv',
      type: 'text/csv; charset=utf-8',
      data: reportCsv(report, wordsFor(language))
    });
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/archive:
   *   get:
   *     summary: All files as a ZIP archive, with the report
   *     description: "Every file at its old place: the repaired copy, or the original where there is none. The report says which. A file whose last changes could not be written comes as it was before them; `notes` in the report name it."
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: query, name: language, description: Of the words in report.csv, schema: { type: string, example: de } }
   *     responses:
   *       200: { description: The archive }
   */
  app.get(at('/:id/archive'), guards, async (req, res) => {
    const { language } = parsed(reportSchema, req.query);
    const { id } = req.params;
    const record = await service.get(req.user, id);
    const originals = new Set();
    const files = service.archive(req.user, id, originals);
    // The first file before the first byte: until then an error is answered as one.
    const first = await files.next();
    const { name } = path.parse(record.name);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', buildContentDisposition(`${name}.repaired.zip`));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    async function* entries() {
      if (!first.done) yield first.value;
      yield* files;
      // Last: a file that was written again on the way counts as it is now.
      const report = await service.report(req.user, id, originals);
      yield { path: REPORT_FILES.csv, data: reportCsv(report, wordsFor(language)) };
      yield { path: REPORT_FILES.json, data: JSON.stringify(report, null, 2) };
    }
    try {
      await writeZip(entries(), res);
    } catch (error) {
      if (error instanceof ZipLimitError && error.code === 'closed') return;
      logger.error('The archive of a PDF repair could not be written', {
        component: 'PdfAccessibility',
        repairId: id,
        errorType: error?.code || error?.name
      });
      // A half archive must not look like a whole one.
      res.destroy();
    }
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files:
   *   get:
   *     summary: The files of a repair
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: query, name: status, schema: { type: string, enum: [waiting, running, done, needsPerson, refused, failed, skipped] } }
   *       - { in: query, name: limit, schema: { type: integer, default: 50, maximum: 200 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200: { description: "`{ items, nextCursor }`" }
   */
  app.get(at('/:id/files'), guards, async (req, res) => {
    const { status } = parsed(filesSchema, req.query);
    const { limit, cursor } = req.query;
    const page = await service.files(req.user, req.params.id, { status, limit, cursor });
    return res.json({ ...page, items: page.items.map(fileViewOf) });
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files/{fileId}:
   *   get:
   *     summary: One file
   *     description: Of a repaired file also its title, its language, the pages to look at with the reasons, and its pictures.
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       200: { description: The file }
   *       404: { description: The repair has no such file }
   *   patch:
   *     summary: Describe pictures, change title or language, or mark pages as looked at
   *     description: Saved at once. The repaired copy is written again in the background.
   *     tags: [PDF accessibility repairs]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               title: { type: string }
   *               language: { type: string, example: de-DE }
   *               pictures:
   *                 type: array
   *                 items:
   *                   type: object
   *                   required: [id]
   *                   properties:
   *                     id: { type: integer }
   *                     alt: { type: string }
   *                     isDecorative: { type: boolean, description: "Tells the reader nothing: a screen reader passes over it" }
   *               checkedPages: { type: array, items: { type: integer }, description: "All pages somebody has looked at, from 1" }
   *     responses:
   *       200: { description: The file }
   *       409: { description: "`REPAIR_FILE_NOT_READY`" }
   */
  app.get(at('/:id/files/:fileId'), guards, async (req, res) => {
    const { id, fileId } = req.params;
    const file = await service.file(req.user, id, fileId);
    if (!isRepaired(file.status)) return res.json(fileViewOf(file));
    return res.json(detailsOf(await service.content(req.user, id, fileId)));
  });

  app.patch(at('/:id/files/:fileId'), guards, async (req, res) => {
    const change = parsed(editSchema, req.body);
    const { id, fileId } = req.params;
    const file = await service.edit(req.user, id, fileId, change);
    // The next download waits for this; a failure shows there.
    if (file.revision !== file.builtRevision) {
      service.ensureBuilt(req.user, id, fileId).catch(() => {});
    }
    logAudit({
      req,
      action: 'update',
      resource: AUDIT_RESOURCE,
      resourceId: id,
      summary: 'Corrected a repaired PDF',
      details: { fileId, pictures: change.pictures?.length || 0 }
    });
    return res.json(detailsOf(await service.content(req.user, id, fileId)));
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files/{fileId}/reading-list:
   *   get:
   *     summary: What a screen reader meets in a repaired file, in this order
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: query, name: page, description: "From 1", schema: { type: integer } }
   *       - { in: query, name: limit, schema: { type: integer, default: 200, maximum: 1000 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200: { description: "`{ items, nextCursor }`; `role` is the PDF structure type, `box` its place in points" }
   */
  app.get(at('/:id/files/:fileId/reading-list'), guards, async (req, res) => {
    const { id, fileId } = req.params;
    // api-guidelines-ignore: a page of the PDF, not of the list
    const page = limitFrom(req.query.page, { fallback: undefined, max: Number.MAX_SAFE_INTEGER });
    return res.json(
      pageOfList(await service.readingList(req.user, id, fileId, page), {
        limit: limitFrom(req.query.limit, { fallback: 200, max: 1000 }),
        cursor: req.query.cursor
      })
    );
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files/{fileId}/pages/{page}:
   *   get:
   *     summary: How a page of a repaired file is read, block by block
   *     description: "To correct it with `_correct`. The `ETag` names the version of the file."
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: path, name: page, required: true, description: "From 1", schema: { type: integer } }
   *     responses:
   *       200:
   *         description: "`{ page, hasTextBefore, blocks, notRead }`. `blocks` in the order of reading: `id`, `role` (the PDF structure type), `text`, `box` in points, of a table `rows`, `headRows` and `headColumns`. `isMixed`: it holds more than text, such as a table in a list entry, so it can only move or fall silent. `notRead`: texts and pictures a screen reader passes over. `hasTextBefore`: the page starts with the rest of a block of an earlier page"
   *       404: { description: "`REPAIR_PAGE_NOT_FOUND`" }
   *       409: { description: "`REPAIR_FILE_NOT_READY`, or `REPAIR_PAGE_NOT_READY`: the copy could not be written with the last changes" }
   */
  app.get(at('/:id/files/:fileId/pages/:page'), guards, async (req, res) => {
    const { id, fileId, page } = req.params;
    const { version, view } = await service.page(req.user, id, fileId, Number(page));
    res.setHeader('ETag', `"${version}"`);
    // The words of a picture can change without a new version.
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json(view);
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files/{fileId}/pages/{page}/_correct:
   *   post:
   *     summary: Correct how a page is read
   *     description: "All steps are done or none. No text can get lost: a block is left out only with the role `Artifact`. The page then counts as looked at, and the repaired copy is written again in the background."
   *     tags: [PDF accessibility repairs]
   *     parameters:
   *       - { in: path, name: page, required: true, schema: { type: integer } }
   *       - { in: header, name: If-Match, required: true, description: "The `ETag` of the page", schema: { type: string } }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [order]
   *             properties:
   *               order: { type: array, items: { type: integer }, description: "The ids of all blocks that are read, in their order" }
   *               roles:
   *                 type: array
   *                 description: "`Artifact`: not read. An id of `notRead` with a role is read from now on"
   *                 items:
   *                   type: object
   *                   required: [id, role]
   *                   properties:
   *                     id: { type: integer }
   *                     role: { type: string, enum: [H1, H2, H3, H4, H5, H6, P, LI, TOCI, Caption, Figure, Artifact] }
   *               join: { type: array, items: { type: array, items: { type: integer } }, description: "Blocks that are one, in their order; at most 5000 ids together" }
   *               tables:
   *                 type: array
   *                 items:
   *                   type: object
   *                   required: [id]
   *                   properties:
   *                     id: { type: integer }
   *                     headRows: { type: integer }
   *                     headColumns: { type: integer }
   *                     asText: { type: string, enum: [rows, columns], description: "It is no table: read it row by row or column by column" }
   *     responses:
   *       200: { description: The file }
   *       400: { description: "`VALIDATION_FAILED`, or `BAD_REQUEST` without `If-Match`" }
   *       404: { description: "`REPAIR_PAGE_NOT_FOUND`" }
   *       409: { description: "`ETAG_MISMATCH`: the file was corrected meanwhile. `REPAIR_CORRECTION_REFUSED`: a step is not possible; `details.reasons` has codes such as `block-missing`, `wrong-kind`, `wrong-count`, `no-heads`. `REPAIR_PAGE_NOT_READY`" }
   */
  app.post(at('/:id/files/:fileId/pages/:page/_correct'), guards, async (req, res) => {
    const correction = parsed(correctionSchema, req.body);
    const versions = parseIfMatch(req.get('If-Match'));
    if (!Array.isArray(versions)) {
      throw new ServiceError('BAD_REQUEST', 'Send the ETag of the page as If-Match');
    }
    const { id, fileId, page } = req.params;
    await service.correct(req.user, id, fileId, Number(page), correction, versions);
    // The next look at the page waits for this; a failure shows there.
    service.ensureBuilt(req.user, id, fileId).catch(() => {});
    logAudit({
      req,
      action: 'update',
      resource: AUDIT_RESOURCE,
      resourceId: id,
      summary: 'Corrected how a page of a repaired PDF is read',
      details: { fileId, page: Number(page) }
    });
    return res.json(detailsOf(await service.content(req.user, id, fileId)));
  });

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files/{fileId}/result:
   *   get:
   *     summary: The repaired PDF
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       200: { description: The PDF }
   *       409: { description: "`REPAIR_FILE_NOT_READY`" }
   */
  app.get(at('/:id/files/:fileId/result'), guards, async (req, res) =>
    sendFile(res, {
      ...(await service.result(req.user, req.params.id, req.params.fileId)),
      type: 'application/pdf'
    })
  );

  /**
   * @swagger
   * /api/services/documents/accessibility-repairs/{id}/files/{fileId}/original:
   *   get:
   *     summary: The file as it was uploaded
   *     tags: [PDF accessibility repairs]
   *     responses:
   *       200: { description: The file }
   */
  app.get(at('/:id/files/:fileId/original'), guards, async (req, res) => {
    const { name, data } = await service.original(req.user, req.params.id, req.params.fileId);
    return sendFile(res, {
      name,
      data,
      type: /\.pdf$/i.test(name) ? 'application/pdf' : 'application/octet-stream'
    });
  });
}

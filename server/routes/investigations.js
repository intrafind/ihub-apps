// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The investigation workspace: cases, their documents, the run that reads them, the review of the
 * result and the Word draft.
 *
 *   GET    /api/investigations                                     the caller's cases, the last changed first
 *   POST   /api/investigations                                     a new case
 *   GET    /api/investigations/{id}                                one case with its progress
 *   PATCH  /api/investigations/{id}                                change title, reference or language
 *   DELETE /api/investigations/{id}                                remove it with everything in it
 *   GET    /api/investigations/{id}/documents                      its documents with the text of each page;
 *                                                                  `?fields=summary` leaves the texts out
 *   POST   /api/investigations/{id}/documents                      upload files (`files`)
 *   POST   /api/investigations/{id}/documents/_import-ifinder      add documents from iFinder
 *   DELETE /api/investigations/{id}/documents/{documentId}         remove a document
 *   POST   /api/investigations/{id}/_run                           read the case with a model
 *   POST   /api/investigations/{id}/_stop                          stop the run
 *   GET    /api/investigations/{id}/result                         what the last finished run made
 *   GET    /api/investigations/{id}/review                         what people decided about it
 *   PUT    /api/investigations/{id}/review                         store the whole review
 *   POST   /api/investigations/{id}/_export                        the reviewed report as a Word file
 *
 * Signed-in people only, behind the feature `investigations`. A case belongs to one person: for
 * everybody else, admins included, it does not exist (404).
 *
 * @module routes/investigations
 */
import multer from 'multer';
import { z } from 'zod';
import configCache from '../configCache.js';
import { requireFeature } from '../featureRegistry.js';
import { aiAcknowledgementRequired } from '../middleware/aiAcknowledgementRequired.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import { logAudit, logAuditDurably } from '../services/AuditLogService.js';
import {
  getInvestigationService,
  isResultOutdated
} from '../services/investigation/InvestigationService.js';
import { getInvestigationRepository } from '../services/investigation/InvestigationRepository.js';
import {
  INVESTIGATION_FEATURE,
  INVESTIGATION_LIMITS,
  investigationSettings
} from '../services/investigation/investigationSettings.js';
import { reviewSchema } from '../services/investigation/review.js';
import { isIFinderConfigured } from '../services/integrations/ifinderConfig.js';
import { checkIFinderGrant } from '../services/integrations/ifinderGrant.js';
import { recordUpload } from '../telemetry/metrics.js';
import { buildServerPath } from '../utils/basePath.js';
import { segment, sendCreated, sendWithLocation } from '../utils/created.js';
import { limitFrom, pageOfList } from '../utils/pagination.js';
import { assertValidId } from '../utils/pathSecurity.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import { ServiceError } from '../utils/ServiceError.js';

const MB = 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const caseSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    reference: z.string().trim().max(200).default(''),
    language: z.enum(['de', 'en']).default('de')
  })
  .strict();
const caseChangeSchema = z
  .object({
    title: z.string().trim().min(1).max(300).optional(),
    reference: z.string().trim().max(200).optional(),
    language: z.enum(['de', 'en']).optional()
  })
  .strict();
const runSchema = z.object({ modelId: z.string().min(1).max(200) }).strict();
const importSchema = z
  .object({
    query: z.string().trim().min(1).max(2000).optional(),
    searchProfile: z.string().min(1).max(200).optional(),
    documentIds: z
      .array(z.string().min(1).max(1000))
      .min(1)
      .max(INVESTIGATION_LIMITS.importedPerRequest)
      .optional()
  })
  .strict()
  .refine(({ query, documentIds }) => query || documentIds, {
    message: 'Send a query or document ids'
  });
/** `summary` leaves out the text of the pages, which is most of the answer. */
const documentsQuerySchema = z.object({ fields: z.literal('summary').optional() });
const reviewRequestSchema = z.object({ revision: z.number().int().min(0), review: reviewSchema });

function parsed(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  throw new ServiceError('VALIDATION_FAILED', 'The request is not valid', {
    details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message }))
  });
}

/** What the owner sees of a case. */
function viewOf(record) {
  const { retentionDays } = investigationSettings(configCache.getPlatform());
  return {
    id: record.id,
    title: record.title,
    reference: record.reference,
    language: record.language,
    status: record.status,
    step: record.step ?? null,
    progress: record.progress ?? null,
    error: record.error ?? null,
    modelId: record.modelId ?? null,
    documentCount: record.documentCount,
    pageCount: record.pageCount,
    hasResult: Boolean(record.files.result),
    isResultOutdated: isResultOutdated(record),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    startedAt: record.startedAt ?? null,
    finishedAt: record.finishedAt ?? null,
    // When it is removed, if nothing changes any more.
    expiresAt: new Date(Date.parse(record.updatedAt) + retentionDays * 86_400_000).toISOString()
  };
}

/** What the owner sees of a document; without its storage reference. */
function documentView({ text: _text, origin, ...facts }) {
  return { ...facts, source: origin?.type ?? 'upload' };
}

/** Keeps the files of a request in memory: case text is never written to disk unencrypted. */
const memoryWithTotal = {
  _handleFile(req, file, done) {
    const chunks = [];
    let size = 0;
    file.stream.on('data', chunk => {
      size += chunk.length;
      req.receivedBytes = (req.receivedBytes || 0) + chunk.length;
      if (req.receivedBytes <= INVESTIGATION_LIMITS.requestMB * MB) chunks.push(chunk);
      else chunks.length = 0;
    });
    file.stream.on('error', done);
    file.stream.on('end', () => {
      if (req.receivedBytes <= INVESTIGATION_LIMITS.requestMB * MB) {
        done(null, { buffer: Buffer.concat(chunks), size });
      } else done(tooLarge(INVESTIGATION_LIMITS.requestMB));
    });
  },
  _removeFile(req, file, done) {
    delete file.buffer;
    done(null);
  }
};

const tooLarge = maxMB =>
  new ServiceError('INVESTIGATION_FILE_TOO_LARGE', `More than ${maxMB} MB at once`, {
    details: { maxMB }
  });

function receiveFiles(req, res, next) {
  const { fileMB, filesPerRequest } = INVESTIGATION_LIMITS;
  const upload = multer({
    storage: memoryWithTotal,
    // Browsers send file names as UTF-8.
    defParamCharset: 'utf8',
    limits: { fileSize: fileMB * MB, files: filesPerRequest, fields: 5 }
  }).array('files');
  upload(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE' || error?.code === 'INVESTIGATION_FILE_TOO_LARGE') {
      recordUpload('investigation', 'rejected_size');
      return next(error instanceof ServiceError ? error : tooLarge(fileMB));
    }
    if (error instanceof multer.MulterError) {
      return next(
        new ServiceError('BAD_REQUEST', `Send 1 to ${filesPerRequest} files in the "files" field`)
      );
    }
    return next(error);
  });
}

function needsStorage(req, res, next) {
  if (getInvestigationRepository().isAvailable()) return next();
  throw new ServiceError('STORAGE_UNAVAILABLE', 'Cases cannot be stored on this installation');
}

/** Without title and reference: the audit log is read by others. */
const audit = (req, action, id, summary, details) => ({
  req,
  action,
  resource: 'investigation',
  resourceId: id,
  summary,
  details
});

const privateAnswer = (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
};

/**
 * @param {import('express').Express} app
 * @param {Object} [deps] - For tests.
 */
export default function registerInvestigationRoutes(
  app,
  { service = getInvestigationService() } = {}
) {
  const guards = [
    authenticatedOnly,
    requireFeature(INVESTIGATION_FEATURE),
    needsStorage,
    privateAnswer
  ];
  const ofCase = [
    ...guards,
    (req, res, next) => {
      assertValidId(req.params.id, 'investigation');
      next();
    }
  ];
  const path = suffix => buildServerPath(`/api/investigations${suffix}`);
  const locationOf = id => `/api/investigations/${segment(id)}`;

  /**
   * @swagger
   * /api/investigations:
   *   get:
   *     summary: The caller's cases, the last changed first
   *     tags: [Investigations]
   *     parameters:
   *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200: { description: "`{ items, nextCursor }`" }
   *   post:
   *     summary: Create a case
   *     tags: [Investigations]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [title]
   *             properties:
   *               title: { type: string }
   *               reference: { type: string }
   *               language: { type: string, enum: [de, en], default: de }
   *     responses:
   *       201: { description: "The case, with the status `new`" }
   */
  app.get(path(''), guards, async (req, res) => {
    const page = pageOfList(await service.list(req.user), {
      limit: limitFrom(req.query.limit, { fallback: 20, max: 100 }),
      cursor: req.query.cursor
    });
    return res.json({ ...page, items: page.items.map(viewOf) });
  });

  app.post(path(''), guards, async (req, res) => {
    const record = await service.create(req.user, parsed(caseSchema, req.body));
    logAudit(audit(req, 'create', record.id, 'Created a case'));
    return sendCreated(res, locationOf(record.id), viewOf(record));
  });

  /**
   * @swagger
   * /api/investigations/{id}:
   *   get:
   *     summary: One case with its progress
   *     description: "`status` is `new`, `queued`, `running`, `done`, `failed`, `cancelled` or `paused` (a usage limit; `_run` goes on). `canImportFromIFinder` says whether the caller can add documents from iFinder."
   *     tags: [Investigations]
   *     responses:
   *       200: { description: The case }
   *       404: { description: It does not exist, or belongs to somebody else }
   *   patch:
   *     summary: Change title, reference or language
   *     tags: [Investigations]
   *     responses:
   *       200: { description: The case }
   *       409: { description: It is being worked through }
   *   delete:
   *     summary: Remove a case with everything in it
   *     tags: [Investigations]
   *     responses:
   *       204: { description: Removed }
   */
  app.get(path('/:id'), ofCase, async (req, res) =>
    res.json({
      ...viewOf(await service.get(req.user, req.params.id)),
      canImportFromIFinder: isIFinderConfigured() && checkIFinderGrant(req.user)
    })
  );

  app.patch(path('/:id'), ofCase, async (req, res) => {
    const info = parsed(caseChangeSchema, req.body);
    return res.json(viewOf(await service.change(req.user, req.params.id, info)));
  });

  app.delete(path('/:id'), ofCase, async (req, res) => {
    await service.remove(req.user, req.params.id);
    logAudit(audit(req, 'delete', req.params.id, 'Deleted a case'));
    return res.status(204).end();
  });

  /**
   * @swagger
   * /api/investigations/{id}/documents:
   *   get:
   *     summary: The documents of a case with the text of each page
   *     description: With `fields=summary` the items have no `pages`, so a list of many documents is fast.
   *     tags: [Investigations]
   *     parameters:
   *       - { in: query, name: limit, schema: { type: integer, default: 50, maximum: 200 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *       - { in: query, name: fields, schema: { type: string, enum: [summary] } }
   *     responses:
   *       400: { description: "`fields` has another value" }
   *       200: { description: "`{ items, nextCursor }`; `pagesKnown` is false when the file has no pages and `page` 1 is its whole text" }
   *   post:
   *     summary: Add files
   *     description: PDF, DOCX, TXT, EML, or a ZIP with a load file (.dat or .csv) and the texts it names. A file that cannot be read is listed in `skipped`.
   *     tags: [Investigations]
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             required: [files]
   *             properties:
   *               files: { type: array, items: { type: string, format: binary } }
   *     responses:
   *       201: { description: "`{ items, skipped }`, without the texts" }
   *       400: { description: No file could be read }
   *       409: { description: The case is full or is being worked through }
   *       413: { description: The files are too large }
   *       415: { description: The file type cannot be added }
   */
  app.get(path('/:id/documents'), ofCase, async (req, res) => {
    const { fields } = parsed(documentsQuerySchema, { fields: req.query.fields });
    const { record, documents } = await service.documents(req.user, req.params.id);
    const page = pageOfList(documents, {
      limit: limitFrom(req.query.limit, { fallback: 50, max: 200 }),
      cursor: req.query.cursor
    });
    if (fields === 'summary') return res.json({ ...page, items: page.items.map(documentView) });
    const items = [];
    for (const document of page.items) {
      items.push({ ...documentView(document), pages: await service.pages(record, document) });
    }
    return res.json({ ...page, items });
  });

  app.post(
    path('/:id/documents'),
    ofCase,
    // Before the upload: nobody sends files to a case that is not theirs.
    async (req, res, next) => {
      await service.get(req.user, req.params.id);
      next();
    },
    receiveFiles,
    async (req, res) => {
      if (!req.files?.length) {
        throw new ServiceError('BAD_REQUEST', 'Send files in the "files" field');
      }
      const files = req.files.map(({ originalname, buffer }) => ({
        name: originalname || 'document',
        data: buffer
      }));
      const { items, skipped } = await service.addFiles(req.user, req.params.id, files);
      recordUpload('investigation', 'accepted', req.receivedBytes);
      return sendCreated(res, `${locationOf(req.params.id)}/documents`, {
        items: items.map(documentView),
        skipped
      });
    }
  );

  /**
   * @swagger
   * /api/investigations/{id}/documents/_import-ifinder:
   *   post:
   *     summary: Add documents from iFinder
   *     description: Takes the named documents, or the first hits of a query, with the rights of the caller. At most 25 at once.
   *     tags: [Investigations]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               query: { type: string }
   *               searchProfile: { type: string }
   *               documentIds: { type: array, items: { type: string } }
   *     responses:
   *       200: { description: "`{ items, skipped }`" }
   *       403: { description: The caller may not use iFinder }
   *       502: { description: iFinder could not be searched }
   */
  app.post(path('/:id/documents/_import-ifinder'), ofCase, async (req, res) => {
    const request = parsed(importSchema, req.body);
    const { items, skipped } = await service.importDocuments(req.user, req.params.id, request);
    return res.json({ items: items.map(documentView), skipped });
  });

  /**
   * @swagger
   * /api/investigations/{id}/documents/{documentId}:
   *   delete:
   *     summary: Remove a document from a case
   *     description: A result made with it stays until the next run, and is marked as outdated.
   *     tags: [Investigations]
   *     responses:
   *       204: { description: Removed }
   *       409: { description: The case is being worked through }
   */
  app.delete(path('/:id/documents/:documentId'), ofCase, async (req, res) => {
    assertValidId(req.params.documentId, 'document');
    await service.removeDocument(req.user, req.params.id, req.params.documentId);
    return res.status(204).end();
  });

  /**
   * @swagger
   * /api/investigations/{id}/_run:
   *   post:
   *     summary: Read the case with a model
   *     description: Runs in the background, for minutes to hours. An earlier result stays until the new one is there.
   *     tags: [Investigations]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [modelId]
   *             properties:
   *               modelId: { type: string }
   *     responses:
   *       202: { description: The case waits for its turn or runs }
   *       403: { description: The model runs outside the organisation }
   *       409: { description: It runs already or has no documents }
   */
  app.post(path('/:id/_run'), ofCase, aiAcknowledgementRequired, async (req, res) => {
    const record = await service.run(req.user, req.params.id, parsed(runSchema, req.body));
    logAudit(
      audit(req, 'execute', record.id, 'Started reading a case', {
        modelId: record.modelId,
        documents: record.documentCount,
        pages: record.pageCount
      })
    );
    return sendWithLocation(res, 202, locationOf(record.id), viewOf(record));
  });

  /**
   * @swagger
   * /api/investigations/{id}/_stop:
   *   post:
   *     summary: Stop the run
   *     tags: [Investigations]
   *     responses:
   *       200: { description: The case }
   */
  app.post(path('/:id/_stop'), ofCase, async (req, res) =>
    res.json(viewOf(await service.stop(req.user, req.params.id)))
  );

  /**
   * @swagger
   * /api/investigations/{id}/result:
   *   get:
   *     summary: What the last finished run made
   *     description: Timeline, conflicting statements, links and the draft report, each with document, page and quote.
   *     tags: [Investigations]
   *     responses:
   *       200: { description: The result }
   *       409: { description: There is none yet }
   */
  app.get(path('/:id/result'), ofCase, async (req, res) =>
    res.json((await service.result(req.user, req.params.id)).result)
  );

  /**
   * @swagger
   * /api/investigations/{id}/review:
   *   get:
   *     summary: What people decided about the result
   *     tags: [Investigations]
   *     responses:
   *       200: { description: "`{ revision, review, decisions, history }`" }
   *       409: { description: There is no result yet }
   *   put:
   *     summary: Store the whole review
   *     description: Send the `revision` it was made from. The server records who decided what and when.
   *     tags: [Investigations]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [revision, review]
   *             properties:
   *               revision: { type: integer }
   *               review: { type: object }
   *     responses:
   *       200: { description: The stored review with its new revision }
   *       409: { description: There is a newer review }
   */
  app.get(path('/:id/review'), ofCase, async (req, res) =>
    res.json(await service.review(req.user, req.params.id))
  );

  app.put(path('/:id/review'), ofCase, async (req, res) => {
    const request = parsed(reviewRequestSchema, req.body);
    return res.json(await service.saveReview(req.user, req.params.id, request));
  });

  /**
   * @swagger
   * /api/investigations/{id}/_export:
   *   post:
   *     summary: The reviewed report as a Word file
   *     description: Marked as a draft. The first page says how many sentences are not checked.
   *     tags: [Investigations]
   *     responses:
   *       200: { description: The file }
   *       409: { description: There is no result yet }
   */
  app.post(path('/:id/_export'), ofCase, async (req, res) => {
    const { name, data } = await service.export(req.user, req.params.id);
    try {
      await logAuditDurably(audit(req, 'export', req.params.id, 'Exported the draft of a case'));
    } catch (cause) {
      throw new ServiceError('SERVICE_UNAVAILABLE', 'The export could not be recorded', { cause });
    }
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', buildContentDisposition(name));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(data);
  });
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails → Evaluation (#4433): measure detectors and guardrails
 * on evaluation sets before they act on real messages.
 *
 *   GET    /api/admin/guardrail-eval/sets                          sets, shipped first
 *   GET    /api/admin/guardrail-eval/sets/{setId}                  one set's metadata
 *   GET    /api/admin/guardrail-eval/sets/{setId}/entries          its texts (audited)
 *   POST   /api/admin/guardrail-eval/sets                          an own set: upload or editor
 *   PUT    /api/admin/guardrail-eval/sets/{setId}                  save an own set (If-Match)
 *   POST   /api/admin/guardrail-eval/sets/{setId}/_duplicate       copy a set into an own set
 *   GET    /api/admin/guardrail-eval/sets/{setId}/_export          its texts as a file (audited)
 *   DELETE /api/admin/guardrail-eval/sets/{setId}                  delete an own set and its runs
 *   GET    /api/admin/guardrail-eval/detectors                     what can be evaluated
 *   POST   /api/admin/guardrail-eval/runs                          start a run: 202 + Location
 *   GET    /api/admin/guardrail-eval/runs                          runs, newest first
 *   GET    /api/admin/guardrail-eval/runs/{runId}                  state, progress, scores
 *   GET    /api/admin/guardrail-eval/runs/{runId}/items            texts behind a number (audited)
 *   POST   /api/admin/guardrail-eval/runs/{runId}/_cancel          cancel a queued or running run
 *   DELETE /api/admin/guardrail-eval/runs/{runId}                  delete an ended run
 *   GET    /api/admin/guardrail-eval/guardrails/{id}/last-result   newest result of a guardrail
 *   GET    /api/admin/guardrail-eval/last-results                  newest result of every guardrail
 *
 * Full admins only. Only the routes marked "audited" answer texts of a
 * set; every other answer holds ids, offsets, kinds and numbers. The texts
 * never reach the audit log (the requests are marked as audited, with an
 * explicit entry of ids and counts), a log line, a span or a metric.
 *
 * @module routes/admin/guardrailEval
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import logger from '../../utils/logger.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { sendWithLocation, segment } from '../../utils/created.js';
import { limitFrom, pageOfList } from '../../utils/pagination.js';
import { matchFindings } from '../../../shared/guardrails/evaluation/score.js';
import multer from 'multer';
import {
  createSet,
  deleteSet,
  getSet,
  isCustomSetId,
  listSets,
  readEntries,
  updateSet
} from '../../services/guardrails/evaluation/setStore.js';
import {
  MAX_SET_BYTES,
  parseCsv,
  parseEntries,
  parseJsonl,
  toCsv,
  toJsonl
} from '../../services/guardrails/evaluation/setImport.js';
import { getRunStore, isRunId } from '../../services/guardrails/evaluation/runStore.js';
import { getEvalRunner } from '../../services/guardrails/evaluation/EvalRunner.js';
import {
  guardrailConfigHash,
  listEvalDetectors
} from '../../services/guardrails/evaluation/adapters.js';
import { getCompiledGuardrails } from '../../services/guardrails/guardrailConfig.js';
import {
  ITEM_OUTCOMES,
  runRequestSchema,
  setBodySchema,
  setDuplicateSchema,
  setUploadSchema
} from '../../services/guardrails/evaluation/evalSchemas.js';

const BASE = '/api/admin/guardrail-eval';
const ACTIVE_STATES = new Set(['queued', 'running']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SET_BYTES, files: 1, fields: 10 }
});

/** Receive a set file; one over 5 MB is refused before it is read. */
function receiveSetFile(req, res) {
  return new Promise((resolve, reject) => {
    upload.single('file')(req, res, error => {
      if (!error) return resolve();
      if (error.code === 'LIMIT_FILE_SIZE') {
        return reject(
          new ServiceError('GUARDRAIL_EVAL_SET_TOO_LARGE', 'The file is larger than 5 MB', {
            details: { maxBytes: MAX_SET_BYTES }
          })
        );
      }
      reject(new ServiceError('BAD_REQUEST', 'Invalid upload'));
    });
  });
}

function invalidRequest(parsed, what) {
  return new ServiceError('VALIDATION_FAILED', `Invalid ${what}`, {
    details: parsed.error.issues.map(issue => ({ path: issue.path, message: issue.message }))
  });
}

/**
 * The entries of a parse, or the problem: where, never what. A set over the
 * limits is `413`, any other problem `400`.
 */
function entriesOrThrow({ entries, errors, errorCount }) {
  if (errorCount === 0) return entries;
  const tooLarge = errors.some(error =>
    ['tooManyEntries', 'textTooLong', 'fileTooLarge'].includes(error.code)
  );
  throw new ServiceError(
    tooLarge ? 'GUARDRAIL_EVAL_SET_TOO_LARGE' : 'GUARDRAIL_EVAL_SET_INVALID',
    'The sample texts have problems',
    { details: { errors, errorCount } }
  );
}

/** A set's name in the language of the request, for a copy's name. */
function plainName(name, language = 'en') {
  if (typeof name === 'string') return name;
  return name?.[language] || name?.en || Object.values(name || {})[0] || 'Sample texts';
}

/** `If-Match` without quotes or a weak prefix: the revision the change was made on. */
function ifMatchOf(req) {
  const value = req.get?.('If-Match') || req.headers?.['if-match'];
  if (!value || value === '*') {
    throw new ServiceError('GUARDRAIL_EVAL_SET_IF_MATCH_REQUIRED', 'If-Match is required', {
      details: { header: 'If-Match' }
    });
  }
  return String(value)
    .replace(/^W\//, '')
    .replace(/^"(.*)"$/, '$1');
}

/**
 * What a set will be stored as must fit in a file an upload accepts, so an
 * export can always be uploaded again.
 */
function withinUploadLimit(entries) {
  const bytes = Buffer.byteLength(toJsonl(entries), 'utf8');
  if (bytes > MAX_SET_BYTES) {
    throw new ServiceError('GUARDRAIL_EVAL_SET_TOO_LARGE', 'The sample texts are too large', {
      details: {
        maxBytes: MAX_SET_BYTES,
        errors: [{ line: 0, path: '', code: 'fileTooLarge' }],
        errorCount: 1
      }
    });
  }
  return entries;
}

/** A file's text; one that is not UTF-8 is a problem instead of damaged characters. */
function decodeUpload(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new ServiceError('GUARDRAIL_EVAL_SET_INVALID', 'The file is not UTF-8', {
      details: { errors: [{ line: 0, path: '', code: 'notUtf8' }], errorCount: 1 }
    });
  }
}

/** Runs of a set that are waiting or running. */
async function activeRunsOf(setId) {
  await getEvalRunner().recoverStale();
  return (await getRunStore().all()).filter(
    run => run.setId === setId && ACTIVE_STATES.has(run.state)
  );
}

function setNotFound(setId) {
  return new ServiceError('GUARDRAIL_EVAL_SET_NOT_FOUND', 'No evaluation set with this id', {
    details: { setId }
  });
}

function runNotFound(runId) {
  return new ServiceError('GUARDRAIL_EVAL_RUN_NOT_FOUND', 'No evaluation run with this id', {
    details: { runId }
  });
}

/**
 * The newest finished result of a guardrail in `runs` (newest first), or
 * `null` when it was never evaluated. `stale` is true when its detectors
 * changed since.
 */
function lastResultOf(guardrailId, runs) {
  const key = `guardrail:${guardrailId}`;
  const run = runs.find(
    candidate =>
      candidate.state === 'done' &&
      (candidate.detectors || []).some(detector => detector.key === key)
  );
  if (!run) return null;
  const result = run.detectors.find(detector => detector.key === key);
  const guardrail = getCompiledGuardrails().find(g => g.id === guardrailId);
  return {
    runId: run.id,
    setId: run.setId,
    endedAt: run.endedAt,
    overall: result.overall,
    // Texts the guardrail could not check: the numbers are then incomplete.
    errors: result.errors || 0,
    stale: !guardrail || guardrailConfigHash(guardrail) !== result.configHash
  };
}

async function findRun(runId) {
  if (!isRunId(runId)) throw runNotFound(runId);
  await getEvalRunner().recoverStale();
  const run = await getRunStore().get(runId);
  if (!run) throw runNotFound(runId);
  return run;
}

function audit(req, { action, resource, resourceId, summary, details }) {
  req._auditLogged = true;
  logAudit({ req, action, resource, resourceId, summary, details });
}

/** A run as the list shows it: no per-kind numbers. */
function runSummary(run) {
  return {
    id: run.id,
    setId: run.setId,
    state: run.state,
    progress: run.progress,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    detectors: (run.detectors || []).map(detector => ({
      key: detector.key,
      type: detector.type,
      snapshot: detector.snapshot,
      ...(detector.overall ? { overall: detector.overall } : {})
    }))
  };
}

export default function registerAdminGuardrailEvalRoutes(app) {
  /**
   * @swagger
   * /api/admin/guardrail-eval/sets:
   *   get:
   *     summary: List the evaluation sets
   *     description: "`{ items, nextCursor }`: metadata of every set, shipped sets first. No texts."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The sets
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath(`${BASE}/sets`), adminAuth, async (req, res) => {
    const sets = await listSets();
    res.json(
      pageOfList(sets, {
        limit: limitFrom(req.query.limit, { fallback: 100, max: 100 }),
        cursor: req.query.cursor
      })
    );
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets/{setId}:
   *   get:
   *     summary: Get an evaluation set's metadata
   *     description: Name, language, number of texts and expected findings by kind. No texts.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The set
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   */
  app.get(buildServerPath(`${BASE}/sets/:setId`), adminAuth, async (req, res) => {
    const set = await getSet(req.params.setId);
    if (!set) throw setNotFound(req.params.setId);
    res.json(set);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets/{setId}/entries:
   *   get:
   *     summary: Read the texts of an evaluation set
   *     description: "`{ items, nextCursor }` with `limit` (at most 100) and `cursor`. Each item is `{ id, text, expect, tags }`. Every read is an audit entry with the set id and the count."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: One page of texts
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   */
  app.get(buildServerPath(`${BASE}/sets/:setId/entries`), adminAuth, async (req, res) => {
    const entries = await readEntries(req.params.setId);
    if (!entries) throw setNotFound(req.params.setId);
    const page = pageOfList(entries, {
      limit: limitFrom(req.query.limit, { fallback: 50, max: 100 }),
      cursor: req.query.cursor
    });
    audit(req, {
      action: 'read',
      resource: 'guardrailEvalSet',
      resourceId: req.params.setId,
      summary: `Read ${page.items.length} texts of evaluation set ${req.params.setId}`,
      details: { setId: req.params.setId, count: page.items.length }
    });
    res.json(page);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets:
   *   post:
   *     summary: Add own sample texts
   *     description: "Either `multipart/form-data` with `file` (JSONL or CSV, at most 5 MB), `name`, `language` and `format` (`jsonl`, `csv`), or JSON `{ name, language, entries }` from the editor. Findings sets only. Answers the set's metadata with `Location`. A problem answers `GUARDRAIL_EVAL_SET_INVALID` with `details.errors: [{ line, path, code }]`, never a text of the file."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       201:
   *         description: The set
   *       400:
   *         description: "`VALIDATION_FAILED` or `GUARDRAIL_EVAL_SET_INVALID`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_SET_LIMIT`: 50 own sets exist"
   *       413:
   *         description: "`GUARDRAIL_EVAL_SET_TOO_LARGE`"
   */
  app.post(buildServerPath(`${BASE}/sets`), adminAuth, async (req, res) => {
    req._auditLogged = true;
    let input;
    let source;
    if (req.is?.('multipart/form-data')) {
      await receiveSetFile(req, res);
      const parsed = setUploadSchema.safeParse({ ...(req.body || {}) });
      if (!parsed.success) throw invalidRequest(parsed, 'upload');
      if (!req.file) {
        throw new ServiceError('VALIDATION_FAILED', 'No file', {
          details: [{ path: ['file'], message: 'Required' }]
        });
      }
      const body = decodeUpload(req.file.buffer);
      const entries = entriesOrThrow(
        parsed.data.format === 'csv' ? parseCsv(body) : parseJsonl(body)
      );
      input = { name: parsed.data.name, language: parsed.data.language, entries };
      source = parsed.data.format;
    } else {
      const parsed = setBodySchema.safeParse(req.body || {});
      if (!parsed.success) throw invalidRequest(parsed, 'set');
      input = {
        ...parsed.data,
        entries: withinUploadLimit(entriesOrThrow(parseEntries(parsed.data.entries)))
      };
      source = 'editor';
    }
    const set = await createSet(input);
    audit(req, {
      action: 'create',
      resource: 'guardrailEvalSet',
      resourceId: set.id,
      summary: `Added evaluation set ${set.id} with ${set.entries} texts`,
      details: { setId: set.id, texts: set.entries, source }
    });
    res.setHeader('ETag', `"${set.revision}"`);
    sendWithLocation(res, 201, `${BASE}/sets/${segment(set.id)}`, set);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets/{setId}:
   *   put:
   *     summary: Save own sample texts
   *     description: "JSON `{ name, language, entries }`, the whole set. `If-Match` with the `revision` (or `ETag`) the change was made on; without it `GUARDRAIL_EVAL_SET_IF_MATCH_REQUIRED`. Shipped sets answer `GUARDRAIL_EVAL_SET_READ_ONLY`; a set an evaluation is waiting for or measuring answers `GUARDRAIL_EVAL_SET_IN_USE`."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The set
   *       400:
   *         description: "`VALIDATION_FAILED` or `GUARDRAIL_EVAL_SET_INVALID`"
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_SET_READ_ONLY`"
   *       412:
   *         description: "`GUARDRAIL_EVAL_SET_CHANGED`"
   *       428:
   *         description: "`GUARDRAIL_EVAL_SET_IF_MATCH_REQUIRED`"
   */
  app.put(buildServerPath(`${BASE}/sets/:setId`), adminAuth, async (req, res) => {
    req._auditLogged = true;
    const parsed = setBodySchema.safeParse(req.body || {});
    if (!parsed.success) throw invalidRequest(parsed, 'set');
    const entries = withinUploadLimit(entriesOrThrow(parseEntries(parsed.data.entries)));
    // Shipped and unknown ids answer READ_ONLY / NOT_FOUND, not a missing If-Match.
    const ifMatch = isCustomSetId(req.params.setId) ? ifMatchOf(req) : null;
    // A run records the texts' hash when it is queued and reads them when it
    // starts: a change in between would measure texts it does not name.
    if (isCustomSetId(req.params.setId) && (await activeRunsOf(req.params.setId)).length > 0) {
      throw new ServiceError('GUARDRAIL_EVAL_SET_IN_USE', 'An evaluation is measuring this set', {
        details: { setId: req.params.setId }
      });
    }
    const set = await updateSet(
      req.params.setId,
      { name: parsed.data.name, language: parsed.data.language, entries },
      { ifMatch }
    );
    audit(req, {
      action: 'update',
      resource: 'guardrailEvalSet',
      resourceId: set.id,
      summary: `Saved evaluation set ${set.id} with ${set.entries} texts`,
      details: { setId: set.id, texts: set.entries }
    });
    res.setHeader('ETag', `"${set.revision}"`);
    res.json(set);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets/{setId}/_duplicate:
   *   post:
   *     summary: Copy sample texts into own sample texts
   *     description: "Optional JSON `{ name, language }`; the copy is called like the set with \" (copy)\" otherwise."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       201:
   *         description: The copy
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_SET_LIMIT`"
   */
  app.post(buildServerPath(`${BASE}/sets/:setId/_duplicate`), adminAuth, async (req, res) => {
    req._auditLogged = true;
    const parsed = setDuplicateSchema.safeParse(req.body || {});
    if (!parsed.success) throw invalidRequest(parsed, 'copy');
    const source = await getSet(req.params.setId);
    const entries = source ? await readEntries(source.id) : null;
    if (!source || !entries) throw setNotFound(req.params.setId);
    if (source.type !== 'findings') {
      throw new ServiceError('GUARDRAIL_EVAL_SET_INVALID', 'Only findings sets can be copied', {
        details: { errors: [{ line: 0, path: 'type', code: 'verdictSet' }], errorCount: 1 }
      });
    }
    const language = parsed.data.language || source.language;
    const set = await createSet({
      name: (parsed.data.name || `${plainName(source.name, language)} (copy)`).slice(0, 100),
      language,
      entries
    });
    audit(req, {
      action: 'create',
      resource: 'guardrailEvalSet',
      resourceId: set.id,
      summary: `Copied evaluation set ${source.id} into ${set.id}`,
      details: { setId: set.id, from: source.id, texts: set.entries }
    });
    sendWithLocation(res, 201, `${BASE}/sets/${segment(set.id)}`, set);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets/{setId}/_export:
   *   get:
   *     summary: Download sample texts as a file
   *     description: "`format=jsonl` (default) or `csv` (`id,text,kind,value`; a cell a spreadsheet would read as a formula starts with `'`). Every export is an audit entry with the set id and the count."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The file
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   */
  app.get(buildServerPath(`${BASE}/sets/:setId/_export`), adminAuth, async (req, res) => {
    req._auditLogged = true;
    const format = req.query.format === 'csv' ? 'csv' : 'jsonl';
    const set = await getSet(req.params.setId);
    const entries = set ? await readEntries(set.id) : null;
    if (!set || !entries) throw setNotFound(req.params.setId);
    audit(req, {
      action: 'export',
      resource: 'guardrailEvalSet',
      resourceId: set.id,
      summary: `Exported ${entries.length} texts of evaluation set ${set.id}`,
      details: { setId: set.id, count: entries.length, format }
    });
    res.setHeader(
      'Content-Type',
      format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8'
    );
    // The id, never the name: a name is the admin's text.
    res.setHeader('Content-Disposition', `attachment; filename="${set.id}.${format}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A CSV or JSONL download (attachment, nosniff): never interpreted as HTML.
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
    res.send(format === 'csv' ? toCsv(entries) : toJsonl(entries));
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/sets/{setId}:
   *   delete:
   *     summary: Delete own sample texts and their evaluations
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       204:
   *         description: Deleted
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_SET_READ_ONLY` (shipped) or `GUARDRAIL_EVAL_SET_IN_USE` (an evaluation is measuring it)"
   */
  app.delete(buildServerPath(`${BASE}/sets/:setId`), adminAuth, async (req, res) => {
    req._auditLogged = true;
    const { setId } = req.params;
    const set = await getSet(setId);
    if (!set) throw setNotFound(setId);
    if (!isCustomSetId(setId)) {
      throw new ServiceError('GUARDRAIL_EVAL_SET_READ_ONLY', 'Shipped sets cannot be deleted', {
        details: { setId }
      });
    }
    if ((await activeRunsOf(setId)).length > 0) {
      throw new ServiceError('GUARDRAIL_EVAL_SET_IN_USE', 'An evaluation is measuring this set', {
        details: { setId }
      });
    }
    await deleteSet(setId);
    const runs = (await getRunStore().all()).filter(run => run.setId === setId);
    // The set is gone now: its audit entry is written whatever happens to its runs.
    audit(req, {
      action: 'delete',
      resource: 'guardrailEvalSet',
      resourceId: setId,
      summary: `Deleted evaluation set ${setId} and ${runs.length} evaluations of it`,
      details: { setId, texts: set.entries, runs: runs.length }
    });
    const removed = await Promise.allSettled(runs.map(run => getRunStore().remove(run.id)));
    const failed = removed.filter(outcome => outcome.status === 'rejected').length;
    if (failed > 0) {
      logger.warn('Evaluations of a deleted set could not be removed', {
        component: 'GuardrailEval',
        setId,
        failed
      });
    }
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/detectors:
   *   get:
   *     summary: What can be evaluated now
   *     description: "`{ items }`: the built-in patterns, every guardrail of guardrails.json with a detector that can be evaluated (`{ kind: 'guardrail', guardrailId, name, kinds }`), and every entity model or NER service placed under contents/data/entity-models (`{ kind: 'detector', type: 'entities', model, name, kinds, service, bytes, licence }`)."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The detectors
   */
  app.get(buildServerPath(`${BASE}/detectors`), adminAuth, async (req, res) => {
    res.json({ items: await listEvalDetectors() });
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/runs:
   *   post:
   *     summary: Start an evaluation run
   *     description: |
   *       Body `{ setId, detectors }`, where each detector is
   *       `{ kind: 'guardrail', guardrailId }` or a detector given in full,
   *       `{ kind: 'detector', type: 'builtin', patterns: ['email', 'iban'] }`.
   *       Answers `202` with the queued run and its `Location`; poll it for
   *       progress and the result.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       202:
   *         description: The run, queued; `Location` names it
   *       400:
   *         description: "`VALIDATION_FAILED` or `GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE`"
   *       404:
   *         description: "`GUARDRAIL_EVAL_SET_NOT_FOUND`"
   *       429:
   *         description: "`GUARDRAIL_EVAL_QUEUE_FULL`: five runs wait already; `Retry-After` is set"
   */
  app.post(buildServerPath(`${BASE}/runs`), adminAuth, async (req, res) => {
    req._auditLogged = true;
    const parsed = runRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new ServiceError('VALIDATION_FAILED', 'Invalid evaluation run', {
        details: parsed.error.issues.map(issue => ({
          path: issue.path,
          message: issue.message
        }))
      });
    }
    let run;
    try {
      run = await getEvalRunner().start(parsed.data);
    } catch (error) {
      if (error?.code === 'GUARDRAIL_EVAL_QUEUE_FULL') {
        res.setHeader('Retry-After', String(error.details?.retryAfterSeconds ?? 60));
      }
      throw error;
    }
    audit(req, {
      action: 'create',
      resource: 'guardrailEvalRun',
      resourceId: run.id,
      summary: `Started guardrail evaluation run ${run.id} on set ${run.setId}`,
      details: {
        setId: run.setId,
        detectors: run.detectors.map(detector => detector.key),
        texts: run.progress.total
      }
    });
    sendWithLocation(res, 202, `${BASE}/runs/${segment(run.id)}`, run);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/runs:
   *   get:
   *     summary: List evaluation runs
   *     description: "`{ items, nextCursor }`, newest first, with `limit`, `cursor`, and the filters `setId` and `guardrailId`."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The runs
   */
  app.get(buildServerPath(`${BASE}/runs`), adminAuth, async (req, res) => {
    await getEvalRunner().recoverStale();
    const { setId, guardrailId } = req.query;
    const runs = (await getRunStore().all()).filter(
      run =>
        (typeof setId !== 'string' || run.setId === setId) &&
        (typeof guardrailId !== 'string' ||
          (run.detectors || []).some(detector => detector.key === `guardrail:${guardrailId}`))
    );
    const page = pageOfList(runs, {
      limit: limitFrom(req.query.limit, { fallback: 50, max: 100 }),
      cursor: req.query.cursor
    });
    res.json({ items: page.items.map(runSummary), nextCursor: page.nextCursor });
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/runs/{runId}:
   *   get:
   *     summary: Get an evaluation run
   *     description: State (`queued`, `running`, `done`, `failed`, `cancelled`, `interrupted`), progress, what was measured and, once done, the scores per detector, kind and language. No texts.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The run
   *       404:
   *         description: "`GUARDRAIL_EVAL_RUN_NOT_FOUND`"
   */
  app.get(buildServerPath(`${BASE}/runs/:runId`), adminAuth, async (req, res) => {
    res.json(await findRun(req.params.runId));
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/runs/{runId}/items:
   *   get:
   *     summary: The texts behind a number of a run
   *     description: |
   *       `{ items, nextCursor }` with `limit` (at most 50) and `cursor`. Filters:
   *       `detector` (a detector key of the run), `kind`, and `outcome`
   *       (`right`, `missed`, `invented`, `wrongKind`). Each item has the text,
   *       the expected and the found spans, and what matched. Every read is an
   *       audit entry with the run id and the count.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: One page of texts
   *       400:
   *         description: "`VALIDATION_FAILED`: an unknown outcome"
   *       404:
   *         description: "`GUARDRAIL_EVAL_RUN_NOT_FOUND`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_RUN_STATE` with `reason: notDone` (the run has no result: queued, running, cancelled, failed or interrupted) or `reason: setChanged` (the run's sample texts changed since it ran)"
   */
  app.get(buildServerPath(`${BASE}/runs/:runId/items`), adminAuth, async (req, res) => {
    const run = await findRun(req.params.runId);
    // Texts only for a finished run: a run cancelled after its last batch can
    // have written items its result does not stand for.
    if (run.state !== 'done') {
      throw new ServiceError('GUARDRAIL_EVAL_RUN_STATE', 'This run has no result to show.', {
        details: { runId: run.id, reason: 'notDone' }
      });
    }
    const { detector, kind, outcome } = req.query;
    if (outcome !== undefined && !ITEM_OUTCOMES.includes(outcome)) {
      throw new ServiceError('VALIDATION_FAILED', 'Unknown outcome', {
        details: [{ path: ['outcome'], message: `One of ${ITEM_OUTCOMES.join(', ')}` }]
      });
    }
    // The run keeps offsets, not texts: on changed texts they would point at
    // the wrong characters (an update can change a shipped set).
    const set = await getSet(run.setId);
    if (!set || (run.setContentHash && set.contentHash !== run.setContentHash)) {
      throw new ServiceError(
        'GUARDRAIL_EVAL_RUN_STATE',
        'The sample texts of this run have changed since it ran. Start the evaluation again.',
        { details: { runId: run.id, reason: 'setChanged' } }
      );
    }
    const entries = (await readEntries(run.setId)) || [];
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    const kindsOf = new Map((run.detectors || []).map(d => [d.key, new Set(d.kinds || [])]));
    const matched = [];
    for (const item of await getRunStore().items(run.id)) {
      if (typeof detector === 'string' && item.detector !== detector) continue;
      const entry = byId.get(item.entryId);
      if (!entry) continue;
      const covered = kindsOf.get(item.detector);
      const expected = (Array.isArray(entry.expect) ? entry.expect : []).map(
        ({ start, end, kind: k }) => ({ start, end, kind: k })
      );
      const inScope = expected.filter(span => !covered || covered.has(span.kind));
      const result = matchFindings(inScope, item.found, { text: entry.text });
      const groups = {
        right: result.right.map(pair => pair.expected),
        missed: result.missed,
        invented: result.invented,
        wrongKind: result.wrongKind.map(pair => pair.expected)
      };
      // A text the detector could not check has no outcome: it shows only
      // without an outcome filter, with its error.
      if (outcome && item.error) continue;
      const relevant = outcome ? groups[outcome] : [...expected, ...item.found];
      if (typeof kind === 'string' && !relevant.some(span => span.kind === kind)) continue;
      if (outcome && relevant.length === 0) continue;
      matched.push({
        entryId: entry.id,
        detector: item.detector,
        text: entry.text,
        tags: entry.tags || [],
        expected,
        found: item.found,
        right: result.right.map(pair => ({ expected: pair.expected, found: pair.found })),
        missed: result.missed,
        invented: result.invented,
        wrongKind: result.wrongKind,
        ...(item.error ? { error: item.error } : {})
      });
    }
    const page = pageOfList(matched, {
      limit: limitFrom(req.query.limit, { fallback: 20, max: 50 }),
      cursor: req.query.cursor
    });
    audit(req, {
      action: 'read',
      resource: 'guardrailEvalRun',
      resourceId: run.id,
      summary: `Read ${page.items.length} texts of guardrail evaluation run ${run.id}`,
      details: { runId: run.id, setId: run.setId, count: page.items.length }
    });
    res.json(page);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/runs/{runId}/_cancel:
   *   post:
   *     summary: Cancel an evaluation run
   *     description: A queued run ends at once; a running run ends after the current batch of texts.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The run, `cancelled` or with `cancelRequested`
   *       404:
   *         description: "`GUARDRAIL_EVAL_RUN_NOT_FOUND`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_RUN_STATE`: the run has already ended"
   */
  app.post(buildServerPath(`${BASE}/runs/:runId/_cancel`), adminAuth, async (req, res) => {
    if (!isRunId(req.params.runId)) throw runNotFound(req.params.runId);
    const run = await getEvalRunner().cancel(req.params.runId);
    audit(req, {
      action: 'update',
      resource: 'guardrailEvalRun',
      resourceId: run.id,
      summary: `Cancelled guardrail evaluation run ${run.id}`
    });
    res.json(run);
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/runs/{runId}:
   *   delete:
   *     summary: Delete an evaluation run
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       204:
   *         description: Deleted
   *       404:
   *         description: "`GUARDRAIL_EVAL_RUN_NOT_FOUND`"
   *       409:
   *         description: "`GUARDRAIL_EVAL_RUN_STATE`: the run is queued or running; cancel it first"
   */
  app.delete(buildServerPath(`${BASE}/runs/:runId`), adminAuth, async (req, res) => {
    const run = await findRun(req.params.runId);
    if (ACTIVE_STATES.has(run.state)) {
      throw new ServiceError('GUARDRAIL_EVAL_RUN_STATE', 'Cancel the run before deleting it', {
        details: { runId: run.id, state: run.state }
      });
    }
    await getRunStore().remove(run.id);
    audit(req, {
      action: 'delete',
      resource: 'guardrailEvalRun',
      resourceId: run.id,
      summary: `Deleted guardrail evaluation run ${run.id}`
    });
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/guardrail-eval/guardrails/{guardrailId}/last-result:
   *   get:
   *     summary: The newest evaluation result of a guardrail
   *     description: "`{ lastResult }`: `{ runId, setId, endedAt, overall, errors, stale }` of the newest finished run that measured this guardrail, or `null` when it was never evaluated. `stale` is true when its detectors changed since."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The result, `lastResult` null when there is none
   */
  app.get(
    buildServerPath(`${BASE}/guardrails/:guardrailId/last-result`),
    adminAuth,
    async (req, res) => {
      await getEvalRunner().recoverStale();
      const runs = await getRunStore().all();
      res.json({ lastResult: lastResultOf(req.params.guardrailId, runs) });
    }
  );

  /**
   * @swagger
   * /api/admin/guardrail-eval/last-results:
   *   get:
   *     summary: The newest evaluation result of every guardrail
   *     description: "`{ items }`: one `{ guardrailId, runId, setId, endedAt, overall, errors, stale }` per guardrail that was evaluated, in one read of the runs. A guardrail that was never evaluated has no item. The list holds at most one item per guardrail, so `nextCursor` is always null."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The results
   */
  app.get(buildServerPath(`${BASE}/last-results`), adminAuth, async (req, res) => {
    await getEvalRunner().recoverStale();
    const runs = await getRunStore().all();
    const items = [];
    for (const guardrail of getCompiledGuardrails()) {
      const result = lastResultOf(guardrail.id, runs);
      if (result) items.push({ guardrailId: guardrail.id, ...result });
    }
    res.json({ items, nextCursor: null });
  });
}

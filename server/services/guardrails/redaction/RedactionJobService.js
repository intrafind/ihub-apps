// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The life of a redaction job (#4436).
 *
 * `analysing → review → applying → ready`, or `failed` at any step. A job
 * belongs to the person who uploaded it; anyone else, an admin included, is
 * told it does not exist. It is deleted `retentionHours` after the upload, or
 * when its owner deletes it.
 *
 * Slice 1 takes text files (`.txt`, `.md`, `.csv`, UTF-8). The engines run in
 * the background; the person reviews the findings (untick, add a selection,
 * "every occurrence"), then the job writes the result, checks it, and only
 * then lets it be downloaded. A result that still holds a redacted value
 * where the original did not keep it is deleted and the job fails.
 *
 * Never logged, counted or put on a span: the file name, a value, the text.
 *
 * @module services/guardrails/redaction/RedactionJobService
 */
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ACCEPTED_EXTENSIONS,
  DOCX_EXTENSIONS,
  PDF_EXTENSIONS,
  REDACTION_ENGINES,
  REDACTION_KINDS,
  REDACTION_OUTPUTS,
  TEXT_EXTENSIONS
} from '../../../../shared/redaction/kinds.js';
import { runRedactionDocx, runRedactionPdf } from '../../projects/extractionPool.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import logger from '../../../utils/logger.js';
import { startSpan, errorTypeOf } from '../../../telemetry/spans.js';
import { recordRedactionJob, recordRedactionStage } from '../../../telemetry/metrics.js';
import {
  availableEntityModel,
  findWithEntities,
  findWithPatterns,
  mergeFindings,
  ownDetectorsOf
} from './detect.js';
import {
  applyToText,
  decodeText,
  encodeText,
  labelKey,
  labelsOf,
  lineById,
  linesOf,
  verifyText
} from './textDocument.js';
import {
  boxesFromBytes,
  boxesOfRange,
  boxesToBytes,
  buildRedactedPdf,
  inkOfRange,
  isScannedPage,
  joinLayout,
  pageIndexAt
} from './pdfDocument.js';
import { findWithModel, modelNameOf, resolveSearchModel } from './modelSearch.js';
import {
  allJobs,
  createJob,
  deleteJobDocument,
  getJobFile,
  isJobId,
  listJobsOf,
  newJobId,
  newJobKey,
  putJobFile,
  readJob,
  removeBlob,
  removeJobFiles,
  updateJob
} from './redactionStore.js';

const COMPONENT = 'RedactionJobService';
const HOUR_MS = 60 * 60 * 1000;

/** Jobs that analyse or apply at the same time in one process; the others wait. */
export const MAX_RUNNING_PER_PROCESS = 2;

/** How often expired jobs are looked for. */
export const SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/**
 * How long a job may stay in `analysing` or `applying`. Longer means the
 * process that ran it is gone (a restart, a deploy): the sweep fails it, and
 * it no longer holds back the owner's next upload.
 */
export const STALE_RUNNING_MS = 30 * 60 * 1000;

/** Findings and lines one page of the review API returns at most. */
export const MAX_PAGE = 500;

/** Lines a text file may have (its "pages" for the limit are 50 lines each). */
export const TEXT_LINES_PER_PAGE = 50;

const RUNNING_STATES = new Set(['analysing', 'applying']);

/** How long one call on a Word file may take in the pool. */
const DOCX_TIMEOUT_MS = 2 * 60 * 1000;

/** How long text recognition of one scanned page may take in the pool. */
const OCR_PAGE_TIMEOUT_MS = 90 * 1000;

/** How long reading the layout of a whole PDF may take in the pool. */
const PDF_LAYOUT_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The most a PDF result's drawn pages may take, compressed. The server holds
 * the result a few times over while it builds, encrypts and checks it, and a
 * scanned page compresses badly, so a long scan at a high resolution stops
 * here with a clear error instead of running the server out of memory.
 */
export const MAX_PDF_RESULT_BYTES = 256 * 1024 * 1024;

/** Widths the review may ask a page picture in. */
export const PAGE_IMAGE_WIDTHS = Object.freeze({ min: 300, max: 1600, default: 1000 });

// ---------------------------------------------------------------- a small queue

let running = 0;
const waiting = [];

async function inTurn(work) {
  if (running >= MAX_RUNNING_PER_PROCESS) {
    await new Promise(resolve => waiting.push(resolve));
  }
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

/**
 * Give the slot of a job in turn back while `work` waits on something
 * outside this process, such as the AI search waiting for a model for
 * minutes, and take a slot again afterwards. Other jobs go on meanwhile.
 */
async function outOfTurn(work) {
  running -= 1;
  waiting.shift()?.();
  try {
    return await work();
  } finally {
    if (running >= MAX_RUNNING_PER_PROCESS) {
      await new Promise(resolve => waiting.push(resolve));
    }
    running += 1;
  }
}

// ---------------------------------------------------------------- helpers

function notFound() {
  return new ServiceError('REDACTION_JOB_NOT_FOUND', 'No such redaction job');
}

function notReady(state) {
  return new ServiceError('REDACTION_JOB_NOT_READY', `The job is ${state}`, {
    details: { state }
  });
}

/** The format of an upload, from its name; null when the app does not take it. */
export function formatOf(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (TEXT_EXTENSIONS.includes(ext)) return 'text';
  if (PDF_EXTENSIONS.includes(ext)) return 'pdf';
  if (DOCX_EXTENSIONS.includes(ext)) return 'docx';
  return null;
}

/** The name of the result: the original's, with `-redacted` before the extension. */
export function resultNameOf(fileName) {
  const base = path.basename(String(fileName || 'document.txt'));
  const ext = path.extname(base);
  const stem = (ext ? base.slice(0, -ext.length) : base) || 'document';
  return `${stem}-redacted${ext || '.txt'}`;
}

const CONTENT_TYPES = Object.freeze({
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
});

function contentTypeOf(fileName) {
  return CONTENT_TYPES[path.extname(String(fileName || '')).toLowerCase()] || CONTENT_TYPES['.txt'];
}

function isExpired(job, now = Date.now()) {
  return Date.parse(job.expiresAt) <= now;
}

/** Whether a running job was left behind by a process that is gone. */
function isStale(job, now = Date.now()) {
  const since = Date.parse(job.stateSince || job.createdAt);
  return RUNNING_STATES.has(job.state) && now - since > STALE_RUNNING_MS;
}

function countsOf(findings) {
  const counts = {};
  for (const finding of findings) {
    if (finding.state === 'removed') continue;
    counts[finding.kind] = (counts[finding.kind] || 0) + 1;
  }
  return counts;
}

function acceptedOf(findings) {
  return findings.filter(finding => finding.state !== 'removed');
}

/** Whether a finding is a range of the text (a box drawn on a page or a picture is not). */
function isText(finding) {
  return !finding.area && !finding.picture;
}

/** The accepted findings that are text. */
function acceptedTextOf(findings) {
  return acceptedOf(findings).filter(isText);
}

/**
 * What the API shows of a job: never its key, file references or values.
 *
 * @param {Object} job
 * @returns {Object}
 */
export function publicJob(job) {
  return {
    id: job.id,
    appId: job.appId,
    format: job.format,
    fileName: job.fileName,
    size: job.size,
    state: job.state,
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
    engines: job.engines,
    progress: job.progress || null,
    counts: job.counts || {},
    findings: job.findingCount ?? 0,
    truncated: job.truncated || 0,
    lines: job.lines ?? null,
    pages: job.pages || null,
    warnings: job.warnings || [],
    output: job.output || null,
    outputs: job.outputs,
    resultName: job.state === 'ready' ? resultNameOf(job.fileName) : null,
    hasOriginal: Boolean(job.files?.original),
    hasMapping: Boolean(job.files?.mapping),
    userChanges: job.userChanges || null,
    ...(job.error ? { error: { code: job.error.code } } : {})
  };
}

async function ownedJob(user, jobId) {
  if (!user?.id || !isJobId(jobId)) throw notFound();
  const found = await readJob(jobId);
  if (!found || found.data.owner !== user.id) throw notFound();
  if (isExpired(found.data)) {
    await purgeJob(found.data).catch(() => {});
    throw notFound();
  }
  return found.data;
}

async function readFindings(job) {
  const bytes = await getJobFile(job, 'findings');
  return bytes ? JSON.parse(bytes.toString('utf8')) : [];
}

async function readOriginalText(job) {
  const bytes = await getJobFile(job, 'original');
  if (!bytes) throw notReady('without its original');
  return decodeText(bytes);
}

/**
 * The text a job is reviewed on. A text file is its own text; a PDF is the
 * text of its pages, joined, with the box of each character (`doc`); a Word
 * file is the text of its paragraphs, read once at analysis.
 *
 * @returns {Promise<{text: string, bom?: boolean, doc?: {pages: Object[], boxes: Uint16Array}}>}
 */
async function readDocument(job) {
  if (job.format === 'docx') {
    const layout = await getJobFile(job, 'layout');
    if (!layout) throw notReady('without its original');
    return { text: JSON.parse(layout.toString('utf8')).text };
  }
  if (job.format !== 'pdf') return readOriginalText(job);
  const [layout, boxes] = await Promise.all([getJobFile(job, 'layout'), getJobFile(job, 'boxes')]);
  if (!layout || !boxes) throw notReady('without its original');
  const { text, pages } = JSON.parse(layout.toString('utf8'));
  return { text, doc: { pages, boxes: boxesFromBytes(boxes) } };
}

/** What a Word error from the pool means for the person. */
function docxError(error) {
  if (error?.code === 'encrypted') {
    return new ServiceError(
      'REDACTION_ENCRYPTED_FILE',
      'The Word file is protected with a password'
    );
  }
  if (error?.code === 'unreadable') {
    return new ServiceError('REDACTION_UNSUPPORTED_FILE', 'The Word file could not be read', {
      details: { types: ACCEPTED_EXTENSIONS.join(', ') }
    });
  }
  return error;
}

/** What a PDF error from the pool means for the person. */
function pdfError(error) {
  if (error?.code === 'encrypted') {
    return new ServiceError('REDACTION_ENCRYPTED_FILE', 'The PDF is protected with a password');
  }
  if (error?.code === 'tooManyPages') {
    return new ServiceError('REDACTION_TOO_MANY_PAGES', 'The document is too long');
  }
  if (error?.code === 'unreadable') {
    return new ServiceError('REDACTION_UNSUPPORTED_FILE', 'The PDF could not be read', {
      details: { types: ACCEPTED_EXTENSIONS.join(', ') }
    });
  }
  return error;
}

/**
 * Store a new version of a job's findings and point the job at it. When the
 * job changed meanwhile (another review step), the step is done again on the
 * newer findings.
 *
 * @returns {Promise<{job: Object, findings: Object[], result: *}>}
 */
async function changeStoredFindings(jobId, owner, step) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const found = await readJob(jobId);
    if (!found || found.data.owner !== owner) throw notFound();
    const job = found.data;
    if (job.state !== 'review') throw notReady(job.state);
    const findings = await readFindings(job);
    const { findings: next, result, nextFinding } = await step(job, findings);
    const ref = await putJobFile(job, 'findings', Buffer.from(JSON.stringify(next), 'utf8'));
    let stale = false;
    const stored = await updateJob(jobId, current => {
      if (current.files?.findings?.blobKey !== job.files?.findings?.blobKey) {
        stale = true;
        return null;
      }
      return {
        ...current,
        files: { ...current.files, findings: ref },
        counts: countsOf(next),
        findingCount: next.length,
        nextFinding: nextFinding ?? current.nextFinding
      };
    });
    if (stale || !stored) {
      await removeBlob(ref.blobKey);
      continue;
    }
    await removeBlob(job.files?.findings?.blobKey);
    return { job: stored, findings: next, result };
  }
  throw new ServiceError('CONFLICT', 'The review kept changing; reload it');
}

// ---------------------------------------------------------------- create and analyse

/**
 * Start a job from an upload.
 *
 * @param {Object} params
 * @param {Object} params.user - The signed-in person
 * @param {Object} params.app - A redaction app the person may use
 * @param {{buffer: Buffer, originalname: string, size: number}} params.file
 * @param {Object} [deps] - Tests: `analyse: false` keeps the job in `analysing`
 * @returns {Promise<Object>} The public job
 */
export async function createRedactionJob({ user, app, file }, deps = {}) {
  const config = app.redactionConfig || {};
  const format = formatOf(file?.originalname);
  if (!format) {
    recordRedactionJob('rejected', 'other');
    throw new ServiceError('REDACTION_UNSUPPORTED_FILE', 'This file type is not taken', {
      details: { types: ACCEPTED_EXTENSIONS.join(', ') }
    });
  }
  const maxBytes = (config.maxFileSizeMB ?? 50) * 1024 * 1024;
  if (!file.buffer || file.buffer.length > maxBytes) {
    recordRedactionJob('rejected', format);
    throw new ServiceError('REDACTION_FILE_TOO_LARGE', 'The file is too large', {
      details: { maxFileSizeMB: config.maxFileSizeMB ?? 50 }
    });
  }
  // Read before anything is stored: a file that is not what it says is refused now.
  const maxPages = config.maxPages ?? 200;
  let lines = null;
  let pageCount = null;
  if (format === 'pdf') {
    try {
      ({ pageCount } = await runRedactionPdf('info', file.buffer));
    } catch (error) {
      recordRedactionJob('rejected', format);
      throw pdfError(error);
    }
  } else if (format === 'docx') {
    try {
      const { text } = await runRedactionDocx(
        'read',
        file.buffer,
        {},
        { timeoutMs: DOCX_TIMEOUT_MS }
      );
      lines = linesOf(text).length;
      pageCount = Math.ceil(lines / TEXT_LINES_PER_PAGE);
    } catch (error) {
      recordRedactionJob('rejected', format);
      throw docxError(error);
    }
  } else {
    const { text } = decodeText(file.buffer);
    lines = linesOf(text).length;
    pageCount = Math.ceil(lines / TEXT_LINES_PER_PAGE);
  }
  if (pageCount > maxPages) {
    recordRedactionJob('rejected', format);
    throw new ServiceError('REDACTION_TOO_MANY_PAGES', 'The document is too long', {
      details: { maxPages }
    });
  }
  // One job at a time per person: a second upload waits for the first.
  const mine = await listJobsOf(user.id, { limit: 1000 });
  if (mine.items.some(job => RUNNING_STATES.has(job.state) && !isExpired(job) && !isStale(job))) {
    recordRedactionJob('rejected', format);
    throw new ServiceError('REDACTION_LIMIT_REACHED', 'A redaction of yours is still running');
  }

  const now = Date.now();
  const id = newJobId(now);
  const { dataKey, key } = await newJobKey(id);
  const engines = (config.engines || ['patterns']).filter(engine =>
    REDACTION_ENGINES.includes(engine)
  );
  const job = {
    id,
    owner: user.id,
    appId: app.id,
    format,
    fileName: path.basename(String(file.originalname)).slice(0, 255),
    size: file.buffer.length,
    lines,
    pageCount,
    ...(format === 'pdf'
      ? { pdfDpi: config.pdfDpi ?? 150, maxPages, ocr: config.ocr !== false }
      : {}),
    state: 'analysing',
    createdAt: new Date(now).toISOString(),
    stateSince: new Date(now).toISOString(),
    expiresAt: new Date(now + (config.retentionHours ?? 24) * HOUR_MS).toISOString(),
    engines: engines.map(engine => ({ engine, state: 'waiting' })),
    outputs: config.outputs || [...REDACTION_OUTPUTS],
    progress: null,
    counts: {},
    findingCount: 0,
    nextFinding: 0,
    key,
    files: {}
  };
  job.files.original = await putJobFile(job, 'original', file.buffer, dataKey);
  try {
    await createJob(job);
  } catch (error) {
    await removeJobFiles(id);
    throw error;
  }
  if (deps.analyse !== false) {
    // In the background: the upload answers 202 at once and the page polls.
    setImmediate(() => {
      analyseJob(id, app, { user: userOfJob(user) }).catch(error =>
        logger.warn('Redaction analysis failed', {
          component: COMPONENT,
          jobId: id,
          error: errorTypeOf(error)
        })
      );
    });
  }
  return publicJob(job);
}

/**
 * Run the engines over a job's original and store the findings.
 *
 * @param {string} jobId
 * @param {Object} app
 * @param {Object} [deps] - Tests: `entityModel` (null: none), `ownDetectors`
 */
export async function analyseJob(jobId, app, deps = {}) {
  return inTurn(async () => {
    const started = performance.now();
    const found = await readJob(jobId);
    if (!found || found.data.state !== 'analysing') return;
    const job = found.data;
    const span = startSpan('redaction.analyse', {
      root: true,
      attributes: { 'redaction.format': job.format, 'redaction.engines': job.engines.length }
    });
    let outcome = 'review';
    try {
      const read =
        job.format === 'pdf'
          ? await readPdfOnce(job, deps)
          : job.format === 'docx'
            ? await readDocxOnce(job)
            : await readOriginalText(job);
      if (read.stopped) return;
      const { text, layoutRefs, pages, warnings, pictures } = read;
      const raw = [];
      const engines = [];
      for (const { engine } of job.engines) {
        if (engine === 'patterns') {
          const ownDetectors = deps.ownDetectors ?? ownDetectorsOf(app.redactionConfig?.wordLists);
          raw.push(...findWithPatterns(text, ownDetectors));
          engines.push({ engine, state: 'used' });
        } else if (engine === 'entities') {
          const model =
            deps.entityModel === undefined ? await availableEntityModel() : deps.entityModel;
          if (!model) {
            // Not installed (yet): the job goes on with the other engines and
            // the review says that names and addresses were not looked for.
            engines.push({ engine, state: 'unavailable' });
            continue;
          }
          try {
            const find = deps.findEntities ?? findWithEntities;
            raw.push(...(await find(text, model.id)));
            engines.push({ engine, state: 'used', model: model.info?.name || model.id });
          } catch (error) {
            engines.push({ engine, state: 'failed' });
            logger.warn('Redaction entity model failed', {
              component: COMPONENT,
              jobId,
              error: errorTypeOf(error)
            });
          }
        } else if (engine === 'llm') {
          const entry = await outOfTurn(() => searchWithModel(job, app, text, deps));
          if (entry.stopped) return;
          raw.push(...entry.found);
          engines.push(entry.engine);
        }
      }
      const merged = mergeFindings(text, raw);
      const { truncated } = merged;
      // Pictures of a Word file are findings of their own, ticked (Q4), in text order.
      const findings = pictures?.length
        ? [...merged.findings, ...pictures].sort((a, b) => a.start - b.start)
        : merged.findings;
      const numbered = findings.map((finding, index) => ({
        id: `f_${index.toString(36)}`,
        ...finding,
        state: 'proposed'
      }));
      const ref = await putJobFile(job, 'findings', Buffer.from(JSON.stringify(numbered), 'utf8'));
      const stored = await updateJob(jobId, current =>
        current.state === 'analysing'
          ? {
              ...current,
              state: 'review',
              progress: null,
              engines,
              ...(pages ? { pages } : {}),
              ...(warnings ? { warnings } : {}),
              files: { ...current.files, ...layoutRefs, findings: ref },
              counts: countsOf(numbered),
              findingCount: numbered.length,
              nextFinding: numbered.length,
              truncated
            }
          : null
      );
      if (stored?.state !== 'review') {
        await removeBlob(ref.blobKey);
        await removeBlob(layoutRefs?.layout?.blobKey);
        await removeBlob(layoutRefs?.boxes?.blobKey);
      }
      span.setAttributes({ 'redaction.findings': numbered.length });
    } catch (error) {
      outcome = 'failed';
      span.fail(error);
      await failJob(
        jobId,
        error?.code && String(error.code).startsWith('REDACTION_') ? error.code : 'INTERNAL_ERROR'
      );
      throw error;
    } finally {
      span.end();
      recordRedactionStage(
        'analyse',
        job.format,
        (performance.now() - started) / 1000,
        outcome === 'failed' ? 'error' : undefined
      );
    }
  });
}

/** What the AI search needs of the person: who they are, for usage and guardrails. */
function userOfJob(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    groups: user.groups,
    authMode: user.authMode,
    permissions: user.permissions
  };
}

/**
 * The AI search of a job (`llm` engine). Each piece it reads moves the job's
 * progress on, which also keeps the job from counting as left behind. A job
 * the person stopped and deleted in the meantime ends the search.
 *
 * @returns {Promise<{found: Object[], engine: Object, stopped?: boolean}>}
 */
async function searchWithModel(job, app, text, deps) {
  const config = app.redactionConfig || {};
  const model =
    deps.searchModel === undefined ? resolveSearchModel(config.llmModel) : deps.searchModel;
  if (!model) return { found: [], engine: { engine: 'llm', state: 'unavailable' } };
  // As the model is named, in every language it has: the page shows the person's.
  const name =
    typeof model.name === 'object' && model.name ? { ...model.name } : modelNameOf(model);
  const controller = new AbortController();
  const onProgress = async (done, total) => {
    const stored = await updateJob(job.id, current =>
      current.state === 'analysing'
        ? {
            ...current,
            stateSince: new Date().toISOString(),
            progress: { engine: 'llm', model: name, done, total }
          }
        : null
    ).catch(() => null);
    if (stored?.state !== 'analysing') controller.abort();
  };
  try {
    const find = deps.findWithModel ?? findWithModel;
    const found = await find(
      text,
      model,
      { user: deps.user, appId: app.id, llmInstruction: config.llmInstruction, onProgress },
      { signal: controller.signal }
    );
    return { found, engine: { engine: 'llm', state: 'used', model: name } };
  } catch (error) {
    if (controller.signal.aborted) return { found: [], engine: null, stopped: true };
    logger.warn('Redaction AI search failed', {
      component: COMPONENT,
      jobId: job.id,
      error: error?.code || errorTypeOf(error)
    });
    return { found: [], engine: { engine: 'llm', state: 'failed', model: name } };
  }
}

/**
 * Read the pages of a PDF job in the pool and store their text and boxes.
 *
 * @returns {Promise<{text: string, layoutRefs: Object, pages: Object[], warnings: Object[]}>}
 */
async function readPdfOnce(job, deps = {}) {
  const original = await getJobFile(job, 'original');
  if (!original) throw notReady('without its original');
  let layout;
  try {
    layout = await runRedactionPdf(
      'layout',
      original,
      { maxPages: job.maxPages ?? 200 },
      { timeoutMs: PDF_LAYOUT_TIMEOUT_MS }
    );
  } catch (error) {
    throw pdfError(error);
  }
  const read =
    job.ocr === false ? { stopped: false } : await recognisePages(job, original, layout, deps);
  if (read.stopped) return { stopped: true };
  const joined = joinLayout(layout);
  const layoutRefs = {
    layout: await putJobFile(
      job,
      'layout',
      Buffer.from(JSON.stringify({ text: joined.text, pages: joined.pages }), 'utf8')
    ),
    boxes: await putJobFile(job, 'boxes', boxesToBytes(joined.boxes))
  };
  const scanned = joined.pages
    .map((page, index) => (page.scanned ? index + 1 : null))
    .filter(Boolean);
  const recognised = joined.pages
    .map((page, index) => (page.ocr && !page.scanned ? index + 1 : null))
    .filter(Boolean);
  const warnings = [
    ...(recognised.length ? [{ code: 'ocrPages', pages: recognised.slice(0, 50) }] : []),
    ...(scanned.length ? [{ code: 'scannedPages', pages: scanned.slice(0, 50) }] : []),
    ...(layout.signatures > 0 ? [{ code: 'signatureRemoved' }] : [])
  ];
  return {
    text: joined.text,
    layoutRefs,
    pages: joined.pages.map(page => ({
      width: Math.round(page.width * 100) / 100,
      height: Math.round(page.height * 100) / 100,
      scanned: page.scanned,
      ...(page.ocr ? { ocr: true } : {})
    })),
    warnings
  };
}

/**
 * Read each page without text with text recognition (slice 5, tesseract.js),
 * one page per call in the pool. A page it reads gets the recognised text
 * and boxes in the layout; a page it cannot read stays a scan. Each page
 * moves the job's progress on; a job the person deleted in the meantime
 * stops it.
 *
 * @returns {Promise<{stopped: boolean}>}
 */
async function recognisePages(job, original, layout, deps) {
  const scans = layout.pages
    .map((page, index) => (isScannedPage(page) ? index : null))
    .filter(index => index !== null);
  const recognise =
    deps.recognisePage ??
    ((bytes, request) =>
      runRedactionPdf('ocr', bytes, request, { timeoutMs: OCR_PAGE_TIMEOUT_MS }));
  for (const [done, index] of scans.entries()) {
    const stored = await updateJob(job.id, current =>
      current.state === 'analysing'
        ? {
            ...current,
            stateSince: new Date().toISOString(),
            progress: { engine: 'ocr', done, total: scans.length }
          }
        : null
    ).catch(() => null);
    if (stored?.state !== 'analysing') return { stopped: true };
    try {
      const page = layout.pages[index];
      const read = await recognise(original, { page: index, pageWidth: page.width });
      if (read.text.trim()) Object.assign(page, { text: read.text, boxes: read.boxes, ocr: true });
    } catch (error) {
      logger.warn('Redaction text recognition failed on a page', {
        component: COMPONENT,
        jobId: job.id,
        error: error?.code || errorTypeOf(error)
      });
    }
  }
  return { stopped: false };
}

/**
 * Read a Word job in the pool once and store its text. Its pictures become
 * findings; what cleaning took out becomes warnings.
 *
 * @returns {Promise<{text: string, layoutRefs: Object, pictures: Object[], warnings: Object[]}>}
 */
async function readDocxOnce(job) {
  const original = await getJobFile(job, 'original');
  if (!original) throw notReady('without its original');
  let read;
  try {
    read = await runRedactionDocx('read', original, {}, { timeoutMs: DOCX_TIMEOUT_MS });
  } catch (error) {
    throw docxError(error);
  }
  const layoutRefs = {
    layout: await putJobFile(
      job,
      'layout',
      Buffer.from(JSON.stringify({ text: read.text }), 'utf8')
    )
  };
  const pictures = read.pictures.map(picture => ({
    kind: 'picture',
    label: null,
    text: picture.name || '',
    start: picture.offset,
    end: picture.offset,
    picture: { part: picture.part, index: picture.index },
    engines: ['document']
  }));
  const warnings = [
    ...(read.removed.revisions > 0 ? [{ code: 'trackedChangesAccepted' }] : []),
    ...(read.removed.objects > 0 ? [{ code: 'embeddedRemoved' }] : [])
  ];
  return { text: read.text, layoutRefs, pictures, warnings };
}

async function failJob(jobId, code) {
  const stored = await updateJob(jobId, current => ({
    ...current,
    state: 'failed',
    error: { code }
  })).catch(() => null);
  if (stored) {
    await removeBlob(stored.files?.result?.blobKey);
    recordRedactionJob('failed', stored.format);
  }
}

// ---------------------------------------------------------------- read

/** One of the person's jobs. */
export async function getRedactionJob(user, jobId) {
  return publicJob(await ownedJob(user, jobId));
}

/**
 * The person's jobs, newest last.
 *
 * @param {Object} user
 * @param {{limit?: number, cursor?: string}} [options]
 */
export async function listRedactionJobs(user, { limit = 50, cursor } = {}) {
  const page = await listJobsOf(user.id, { limit: Math.min(Math.max(limit, 1), 100), cursor });
  return {
    items: page.items.filter(job => !isExpired(job)).map(publicJob),
    nextCursor: page.nextCursor
  };
}

function pageOf(list, { limit = 200, cursor } = {}) {
  const start = cursor === undefined || cursor === null || cursor === '' ? 0 : Number(cursor);
  if (!Number.isInteger(start) || start < 0) {
    throw new ServiceError('VALIDATION_FAILED', 'cursor is not one this API gave', {
      details: { field: 'cursor' }
    });
  }
  const size = Math.min(Math.max(Number(limit) || 200, 1), MAX_PAGE);
  const items = list.slice(start, start + size);
  const next = start + items.length;
  return { items, nextCursor: next < list.length ? String(next) : null };
}

/** The findings of a job in review (or later), in text order, with each finding's line. */
export async function listRedactionFindings(user, jobId, paging) {
  const job = await ownedJob(user, jobId);
  if (job.state === 'analysing') throw notReady(job.state);
  const findings = await readFindings(job);
  const readable = job.format === 'text' ? job.files?.original : job.files?.layout;
  const { text, doc } = readable ? await readDocument(job) : { text: null };
  const lines = text === null ? null : linesOf(text);
  const withUnits = findings
    .slice()
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map(finding => publicFinding(finding, lines, doc));
  return pageOf(withUnits, paging);
}

function lineIndexAt(lines, offset) {
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lines[mid].start <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Where a finding is on the pages of a PDF: its boxes, by page from 1. */
function placesOnPages(finding, doc) {
  if (finding.area) return [{ page: finding.page, box: finding.box }];
  const places = [];
  for (const [page, { rects }] of boxesOfRange(doc, finding.start, finding.end)) {
    for (const box of rects) places.push({ page: page + 1, box });
  }
  return places;
}

function publicFinding(finding, lines, doc = null) {
  // A picture sits on the line of its paragraph, as a place of no length.
  const line = lines && !finding.area ? lines[lineIndexAt(lines, finding.start)] : null;
  return {
    id: finding.id,
    kind: finding.kind,
    label: finding.label || null,
    text: finding.text,
    engines: finding.engines,
    ...(typeof finding.confidence === 'number' ? { confidence: finding.confidence } : {}),
    state: finding.state,
    added: Boolean(finding.added),
    start: finding.start,
    end: finding.end,
    ...(line ? { unit: line.id, unitStart: finding.start - line.start } : {}),
    ...(finding.area ? { area: true } : {}),
    ...(finding.picture ? { picture: true } : {}),
    ...(doc ? { boxes: placesOnPages(finding, doc) } : {})
  };
}

/** The lines of a text job, for the review. */
export async function listRedactionUnits(user, jobId, paging) {
  const job = await ownedJob(user, jobId);
  if (job.state === 'analysing') throw notReady(job.state);
  const { text, doc } = await readDocument(job);
  const units = linesOf(text).map(line => ({
    id: line.id,
    start: line.start,
    text: text.slice(line.start, line.end),
    ...(doc ? { page: pageIndexAt(doc.pages, line.start) + 1 } : {})
  }));
  return pageOf(units, paging);
}

// ---------------------------------------------------------------- review

/** Every place a value appears in a text, case left aside. */
function placesOf(text, value) {
  const places = [];
  if (!value) return places;
  // A case-insensitive search on the text itself, so every offset fits the
  // text, whatever other characters change length when lowercased.
  const pattern = new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  for (const match of text.matchAll(pattern)) {
    places.push({ start: match.index, end: match.index + match[0].length });
  }
  return places;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** Whether a place is not part of a longer word ("Anna" in "Annabel" is not Anna). */
function wholeWordAt(text, { start, end }) {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  const first = text[start];
  const last = text[end - 1];
  if (before && WORD_CHAR.test(first) && WORD_CHAR.test(before)) return false;
  if (after && WORD_CHAR.test(last) && WORD_CHAR.test(after)) return false;
  return true;
}

/** Tick a finding again; true when it was unticked. */
function restore(finding) {
  if (!finding || finding.state !== 'removed') return false;
  finding.state = finding.added ? 'added' : 'proposed';
  return true;
}

/** A finding the person added by selecting text on a line. */
function selectedFinding(text, lines, selection) {
  const line = lineById(lines, selection.unit);
  const length = line ? line.end - line.start : -1;
  if (
    !line ||
    !Number.isInteger(selection.start) ||
    !Number.isInteger(selection.end) ||
    selection.start < 0 ||
    selection.end > length ||
    selection.start >= selection.end
  ) {
    throw new ServiceError('VALIDATION_FAILED', 'The selection is not on that line', {
      details: { field: 'addText' }
    });
  }
  if (!REDACTION_KINDS.includes(selection.kind) || selection.kind === 'picture') {
    throw new ServiceError('VALIDATION_FAILED', 'Unknown kind', { details: { field: 'kind' } });
  }
  const start = line.start + selection.start;
  const end = line.start + selection.end;
  return {
    kind: selection.kind,
    label: selection.kind === 'custom' ? selection.label || null : null,
    text: text.slice(start, end),
    start,
    end,
    engines: ['manual'],
    state: 'added',
    added: true
  };
}

/** A box the person drew on a PDF page. */
function areaFinding(doc, area) {
  const page = doc.pages[area.page - 1];
  const [x0, y0, x1, y1] = area.box;
  if (!page || !(x1 > x0 && y1 > y0)) {
    throw new ServiceError('VALIDATION_FAILED', 'The box is not on a page', {
      details: { field: 'addArea' }
    });
  }
  // A box sorts where its page starts; it covers no text offsets.
  return {
    kind: 'other',
    label: null,
    text: '',
    start: page.start,
    end: page.start,
    area: true,
    page: area.page,
    box: area.box.map(value => Math.round(value * 1e6) / 1e6),
    engines: ['manual'],
    state: 'added',
    added: true
  };
}

/**
 * The other whole-word places of a finding's value, as new findings. A place
 * another finding covers already is left to it (the name in an e-mail address
 * goes with the address), and so is a place the person unticked: they decided
 * to keep it.
 */
function otherOccurrences(text, list, source) {
  const covered = list.filter(isText);
  return placesOf(text, source.text)
    .filter(place => wholeWordAt(text, place))
    .filter(
      place => !covered.some(finding => finding.start < place.end && place.start < finding.end)
    )
    .map(place => ({
      kind: source.kind,
      label: source.label || null,
      text: text.slice(place.start, place.end),
      start: place.start,
      end: place.end,
      engines: ['manual'],
      state: 'added',
      added: true
    }));
}

/**
 * Change the review: untick (`remove`), tick again (`restore`), add a
 * selection of a line (`addText`), and redact every occurrence of a finding's
 * value (`everyOccurrence`).
 *
 * @param {Object} user
 * @param {string} jobId
 * @param {{remove?: string[], restore?: string[], addText?: Array<{unit: string, start: number, end: number, kind: string, label?: string}>, everyOccurrence?: string[]}} changes
 * @returns {Promise<{items: Object[]}>} The findings that changed or were added
 */
export async function changeRedactionFindings(user, jobId, changes) {
  const job = await ownedJob(user, jobId);
  const { text, doc } = await readDocument(job);
  const lines = linesOf(text);
  if (changes.addArea?.length && !doc) {
    throw new ServiceError('VALIDATION_FAILED', 'Boxes are drawn on PDF pages only', {
      details: { field: 'addArea' }
    });
  }
  const { findings, result } = await changeStoredFindings(
    job.id,
    user.id,
    async (current, list) => {
      const byId = new Map(list.map(finding => [finding.id, finding]));
      const changed = new Set();
      let next = current.nextFinding || list.length;
      const add = finding => {
        const id = `f_${next.toString(36)}`;
        next += 1;
        const entry = { id, ...finding };
        list.push(entry);
        byId.set(id, entry);
        changed.add(id);
      };
      for (const id of changes.remove || []) {
        const finding = byId.get(id);
        if (finding && finding.state !== 'removed') {
          finding.state = 'removed';
          changed.add(id);
        }
      }
      for (const id of changes.restore || []) {
        if (restore(byId.get(id))) changed.add(id);
      }
      for (const selection of changes.addText || []) add(selectedFinding(text, lines, selection));
      for (const area of changes.addArea || []) add(areaFinding(doc, area));
      for (const id of changes.everyOccurrence || []) {
        const source = byId.get(id);
        if (!source || !isText(source)) continue;
        for (const finding of otherOccurrences(text, list, source)) add(finding);
        if (restore(source)) changed.add(id);
      }
      return { findings: list, result: changed, nextFinding: next };
    }
  );
  return {
    items: findings
      .filter(finding => result.has(finding.id))
      .map(finding => publicFinding(finding, lines, doc))
  };
}

// ---------------------------------------------------------------- apply

/**
 * Write the result, check it, and make it downloadable.
 *
 * @param {Object} user
 * @param {string} jobId
 * @param {{output: string, deleteOriginal?: boolean}} options
 * @returns {Promise<Object>} The public job, `applying` (or `ready` when done at once)
 */
export async function applyRedactionJob(user, jobId, { output, deleteOriginal = true }, deps = {}) {
  const job = await ownedJob(user, jobId);
  if (job.state !== 'review') throw notReady(job.state);
  if (!job.outputs.includes(output)) {
    throw new ServiceError('VALIDATION_FAILED', 'This app does not write that output', {
      details: { field: 'output', allowed: job.outputs }
    });
  }
  const stored = await updateJob(jobId, current =>
    current.state === 'review'
      ? {
          ...current,
          state: 'applying',
          stateSince: new Date().toISOString(),
          output,
          deleteOriginal: deleteOriginal !== false
        }
      : null
  );
  if (stored?.state !== 'applying' || stored.output !== output) throw notReady(stored?.state);
  const work = () =>
    writeResult(jobId).catch(error =>
      logger.warn('Redaction apply failed', {
        component: COMPONENT,
        jobId,
        error: errorTypeOf(error)
      })
    );
  if (deps.wait) await work();
  else setImmediate(work);
  return publicJob(stored);
}

async function writeResult(jobId) {
  return inTurn(async () => {
    const started = performance.now();
    const found = await readJob(jobId);
    if (!found || found.data.state !== 'applying') return;
    const job = found.data;
    const span = startSpan('redaction.apply', {
      root: true,
      attributes: { 'redaction.format': job.format, 'redaction.output': job.output }
    });
    let outcome = 'ready';
    try {
      const findings = await readFindings(job);
      const {
        bytes: resultBytes,
        mapping,
        check
      } = job.format === 'pdf'
        ? await writePdfResult(job, findings, span)
        : job.format === 'docx'
          ? await writeDocxResult(job, findings, span)
          : await writeTextResult(job, findings, span);
      if (!check.ok) {
        outcome = 'verify_failed';
        await failJob(jobId, 'REDACTION_VERIFY_FAILED');
        logger.error('A redacted result still held values; it was deleted', {
          component: COMPONENT,
          jobId,
          leaked: check.leaked
        });
        return;
      }
      const resultRef = await putJobFile(job, 'result', resultBytes);
      const mappingRef =
        mapping.length > 0
          ? await putJobFile(job, 'mapping', Buffer.from(mappingCsv(mapping), 'utf8'))
          : null;
      const userChanges = {
        removed: findings.filter(finding => finding.state === 'removed' && !finding.added).length,
        added: findings.filter(finding => finding.added && finding.state !== 'removed').length
      };
      const stored = await updateJob(jobId, current =>
        current.state === 'applying'
          ? {
              ...current,
              state: 'ready',
              files: {
                ...current.files,
                result: resultRef,
                ...(mappingRef ? { mapping: mappingRef } : {})
              },
              userChanges
            }
          : null
      );
      if (stored?.state !== 'ready') {
        await removeBlob(resultRef.blobKey);
        await removeBlob(mappingRef?.blobKey);
        return;
      }
      recordRedactionJob('ready', job.format);
    } catch (error) {
      outcome = 'failed';
      span.fail(error);
      if (error?.code === 'REDACTION_RESULT_TOO_LARGE') {
        await failJob(jobId, error.code);
        logger.warn('A redacted PDF was too large to keep', { component: COMPONENT, jobId });
        return;
      }
      await failJob(jobId, 'INTERNAL_ERROR');
      throw error;
    } finally {
      span.setAttributes({ 'redaction.outcome': outcome });
      span.end();
      recordRedactionStage(
        'apply',
        job.format,
        (performance.now() - started) / 1000,
        outcome === 'ready' ? undefined : outcome === 'verify_failed' ? 'verify_failed' : 'error'
      );
    }
  });
}

/**
 * Run the check of a result in its own span (`redaction.verify`), a child of
 * the job's apply span, ended whatever happens.
 */
async function verifying(parent, check) {
  const span = startSpan('redaction.verify', { parentContext: parent.context });
  try {
    const result = await check();
    span.setAttributes({ 'redaction.verify.ok': result.ok });
    return result;
  } catch (error) {
    span.fail(error);
    throw error;
  } finally {
    span.end();
  }
}

/** The result of a text job, and its check. */
async function writeTextResult(job, findings, parent) {
  const { text, bom } = await readOriginalText(job);
  const accepted = acceptedTextOf(findings);
  const { text: result, mapping } = applyToText(text, accepted, job.output);
  const check = await verifying(parent, async () =>
    verifyText(
      text,
      result,
      accepted,
      mapping.map(entry => entry.label)
    )
  );
  return { bytes: encodeText(result, bom), mapping, check };
}

/**
 * The result of a PDF job: every page drawn with its boxes burned in, and
 * its check. The check counts, and fails the job on, any of:
 * - a character of an accepted finding, other than a space, that has no box,
 *   so nothing could be painted over it;
 * - such a character whose box holds no ink on the page as drawn, so the box
 *   is not where the character is shown;
 * - a pixel of a hidden box that is not black after painting;
 * - a redacted value in the text of the result (it holds the labels at most).
 */
async function writePdfResult(job, findings, parent) {
  const original = await getJobFile(job, 'original');
  if (!original) throw notReady('without its original');
  const { text, doc } = await readDocument(job);
  const accepted = acceptedTextOf(findings);
  const labels = job.output === 'labels' ? labelsOf(accepted) : null;
  const perPage = doc.pages.map(() => ({ cover: [], hidden: [], inked: [], labels: [] }));
  let unplaced = 0;
  for (const finding of accepted) {
    const ink = inkOfRange(doc, text, finding.start, finding.end);
    unplaced += ink.missing;
    for (const [page, boxes] of ink.byPage) perPage[page].inked.push(...boxes);
    let labelled = false;
    for (const [page, { chars, rects }] of boxesOfRange(doc, finding.start, finding.end)) {
      perPage[page].cover.push(...rects);
      perPage[page].hidden.push(...chars);
      if (labels && !labelled && rects.length) {
        perPage[page].labels.push({ text: labels.get(labelKey(finding)), box: rects[0] });
        labelled = true;
      }
    }
  }
  for (const finding of acceptedOf(findings).filter(item => item.area)) {
    const entry = perPage[finding.page - 1];
    if (!entry) continue;
    entry.cover.push(finding.box);
    entry.hidden.push(finding.box);
  }
  const drawn = [];
  let uncovered = 0;
  let size = 0;
  for (const [page, { cover, hidden, inked, labels: pageLabels }] of perPage.entries()) {
    const result = await runRedactionPdf('draw', original, {
      page,
      dpi: job.pdfDpi ?? 150,
      cover,
      hidden,
      inked
    });
    uncovered += result.uncovered;
    unplaced += result.blank;
    size += result.pixels.byteLength;
    if (size > MAX_PDF_RESULT_BYTES) {
      throw new ServiceError('REDACTION_RESULT_TOO_LARGE', 'The redacted PDF is too large');
    }
    drawn.push({ ...result, labels: pageLabels });
  }
  const bytes = await buildRedactedPdf(drawn);
  const mapping = labels
    ? [...labels.entries()].map(([key, label]) => {
        const [kind, , value] = key.split('\u0000');
        return { label, kind, value };
      })
    : [];
  const check = await verifying(parent, async () => {
    // What the result's own text layer says: only the labels, if anything.
    const read = await runRedactionPdf('layout', bytes, {}, { timeoutMs: PDF_LAYOUT_TIMEOUT_MS });
    const resultText = read.pages.map(page => page.text).join('\n');
    const textCheck = verifyText(
      text,
      resultText,
      accepted,
      mapping.map(entry => entry.label)
    );
    const leaked = textCheck.leaked + uncovered + unplaced;
    return { ok: leaked === 0, leaked };
  });
  return { bytes, mapping, check };
}

/**
 * The result of a Word job: each accepted range replaced in its text
 * elements, each ticked picture replaced by a grey one. The check reads the
 * written file again, its text and everything else a reader could see (link
 * targets, field codes, picture descriptions, properties), and looks for the
 * redacted values there.
 */
async function writeDocxResult(job, findings, parent) {
  const original = await getJobFile(job, 'original');
  if (!original) throw notReady('without its original');
  const { text } = await readDocument(job);
  const accepted = acceptedTextOf(findings).map(({ kind, label, text: value, start, end }) => ({
    kind,
    label,
    text: value,
    start,
    end
  }));
  const pictures = acceptedOf(findings)
    .filter(finding => finding.picture)
    .map(finding => finding.picture);
  const written = await runRedactionDocx(
    'write',
    original,
    { accepted, pictures, output: job.output },
    { timeoutMs: DOCX_TIMEOUT_MS }
  );
  const bytes = Buffer.from(written.bytes);
  const check = await verifying(parent, async () => {
    const { text: seen } = await runRedactionDocx(
      'visible',
      bytes,
      {},
      { timeoutMs: DOCX_TIMEOUT_MS }
    );
    return verifyText(
      text,
      seen,
      accepted,
      written.mapping.map(entry => entry.label)
    );
  });
  return { bytes, mapping: written.mapping, check };
}

/** A cell of the label map: quoted, and never read as a formula by a spreadsheet. */
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** The label map as CSV: label, kind, value. */
export function mappingCsv(mapping) {
  const rows = [['label', 'kind', 'value'], ...mapping.map(m => [m.label, m.kind, m.value])];
  return `${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------- download and delete

/**
 * The redacted file. With "Delete the original now", the original and the
 * findings (which hold the values) go with the first download.
 *
 * @returns {Promise<{bytes: Buffer, fileName: string, contentType: string}>}
 */
export async function readRedactionResult(user, jobId) {
  const job = await ownedJob(user, jobId);
  if (job.state !== 'ready') throw notReady(job.state);
  const bytes = await getJobFile(job, 'result');
  if (!bytes) throw notFound();
  const keptNames = ['original', 'findings', 'layout', 'boxes'];
  if (job.deleteOriginal && keptNames.some(name => job.files[name])) {
    const stored = await updateJob(jobId, current => ({
      ...current,
      files: {
        ...current.files,
        original: undefined,
        findings: undefined,
        layout: undefined,
        boxes: undefined
      }
    }));
    if (stored) {
      for (const name of keptNames) await removeBlob(job.files[name]?.blobKey);
    }
  }
  return { bytes, fileName: resultNameOf(job.fileName), contentType: contentTypeOf(job.fileName) };
}

/**
 * The label map, once: it is deleted with this read, so the values it pairs
 * with the labels are not kept next to the result.
 *
 * @returns {Promise<{bytes: Buffer, fileName: string}>}
 */
export async function takeRedactionMapping(user, jobId) {
  const job = await ownedJob(user, jobId);
  if (job.state !== 'ready' || !job.files?.mapping) {
    throw new ServiceError('NOT_FOUND', 'There is no label map (any more)');
  }
  let taken = null;
  await updateJob(jobId, current => {
    if (!current.files?.mapping) return null;
    taken = current.files.mapping;
    return { ...current, files: { ...current.files, mapping: undefined } };
  });
  if (!taken || taken.blobKey !== job.files.mapping.blobKey) {
    throw new ServiceError('NOT_FOUND', 'There is no label map (any more)');
  }
  const bytes = await getJobFile(job, 'mapping');
  await removeBlob(taken.blobKey);
  if (!bytes) throw new ServiceError('NOT_FOUND', 'There is no label map (any more)');
  const stem = resultNameOf(job.fileName).replace(/\.[^.]*$/, '');
  return { bytes, fileName: `${stem}-labels.csv` };
}

/**
 * One page of a PDF job as a picture, for the review. Drawn from the original
 * each time and never stored.
 *
 * @param {Object} user
 * @param {string} jobId
 * @param {number} page - From 1
 * @param {number} [width]
 * @returns {Promise<Buffer>} PNG
 */
export async function readRedactionPageImage(user, jobId, page, width) {
  const job = await ownedJob(user, jobId);
  if (job.format !== 'pdf') throw notFound();
  if (job.state === 'analysing') throw notReady(job.state);
  if (!Number.isInteger(page) || page < 1 || page > (job.pageCount ?? 0)) {
    throw new ServiceError('NOT_FOUND', 'The document has no such page');
  }
  const original = await getJobFile(job, 'original');
  if (!original) throw new ServiceError('NOT_FOUND', 'The original is deleted');
  const wanted = Math.min(
    PAGE_IMAGE_WIDTHS.max,
    Math.max(PAGE_IMAGE_WIDTHS.min, Number(width) || PAGE_IMAGE_WIDTHS.default)
  );
  const { png } = await runRedactionPdf('preview', original, { page: page - 1, width: wanted });
  return Buffer.from(png);
}

async function purgeJob(job) {
  await deleteJobDocument(job.id);
  await removeJobFiles(job.id);
}

/** Delete a job and all its files. */
export async function deleteRedactionJob(user, jobId) {
  const job = await ownedJob(user, jobId);
  await purgeJob(job);
  recordRedactionJob('deleted', job.format);
}

/**
 * Delete every job of a person, with its files: the user cleanup when an
 * account is deleted (`server/services/userDeletion.js`).
 *
 * @param {string} userId
 * @returns {Promise<number>} Jobs deleted
 */
export async function deleteRedactionJobsOf(userId) {
  let removed = 0;
  // Deleting changes the pages, so the first page is read until it is empty.
  for (;;) {
    const { items } = await listJobsOf(String(userId), { limit: 100 });
    if (items.length === 0) return removed;
    for (const job of items) {
      await purgeJob(job);
      recordRedactionJob('deleted', job.format);
      removed += 1;
    }
  }
}

// ---------------------------------------------------------------- retention

/**
 * Delete every job past its `expiresAt`, and fail every job a restart left
 * in `analysing` or `applying` (see {@link STALE_RUNNING_MS}).
 *
 * @returns {Promise<number>} Jobs deleted or failed
 */
export async function sweepRedactionJobs(now = Date.now()) {
  let count = 0;
  for await (const job of allJobs()) {
    if (isExpired(job, now)) {
      await purgeJob(job).catch(() => {});
      recordRedactionJob('expired', job.format);
      count += 1;
      continue;
    }
    if (isStale(job, now)) {
      await failJob(job.id, 'INTERNAL_ERROR');
      count += 1;
    }
  }
  return count;
}

let sweepTimer = null;
let firstSweep = null;

/** Start the retention sweep of this process (idempotent). */
export function startRedactionSweep() {
  if (sweepTimer) return;
  const sweep = () =>
    sweepRedactionJobs().catch(error =>
      logger.warn('Redaction sweep failed', { component: COMPONENT, error: errorTypeOf(error) })
    );
  sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
  // Soon after a start too: jobs the last process left running fail then.
  firstSweep = setTimeout(sweep, 60 * 1000);
  firstSweep.unref?.();
}

/** Tests. */
export function _stopRedactionSweep() {
  if (sweepTimer) clearInterval(sweepTimer);
  clearTimeout(firstSweep);
  sweepTimer = null;
  firstSweep = null;
}

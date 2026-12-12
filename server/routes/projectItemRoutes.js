// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The item handlers the user and the admin projects routers share (spec 3
 * §2, §4, §9): the multipart upload, the refresh of a picked document, the
 * text of an item, and the pickers (iFinder search and metadata, the page
 * list, the URL check, preview and site crawl).
 *
 * The upload goes to disk first (multer `diskStorage` into a private
 * directory per request under `contents/data/tmp/project-uploads/`), never
 * into memory; `fileFilter` runs the type and quota checks before the first
 * byte is accepted; the route answers `202` with the item as soon as the file is
 * on disk and the item document written, and extraction continues on the
 * ingest queue.
 *
 * @module routes/projectItemRoutes
 */
import fs from 'node:fs/promises';
import {
  interactiveTimeoutMs,
  isIFinderConfigured
} from '../services/integrations/ifinderConfig.js';
import {
  fromFailure,
  isIFinderFailure,
  outcomeOf,
  toServiceError
} from '../services/integrations/ifinder/IFinderError.js';
import { isTimeoutReason } from '../telemetry/networkErrors.js';
import { interactiveSignal, untilAborted } from '../utils/requestSignal.js';
import logger from '../utils/logger.js';
import {
  IFINDER_NOT_GRANTED_MESSAGE,
  checkIFinderGrant
} from '../services/integrations/ifinderGrant.js';
import {
  INVALID_IFINDER_DOCUMENT_ID_MESSAGE,
  isIFinderDocumentId
} from '../utils/ifinderDocumentId.js';
import multer from 'multer';
import configCache from '../configCache.js';
import { listCloudStorageProvidersFor } from '../services/integrations/cloudStorageConfig.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import { requireFeature } from '../featureRegistry.js';
import { logAudit } from '../services/AuditLogService.js';
import { auditItemName } from '../services/projects/projectAudit.js';
import { recordIFinderBrowserRequest, recordUpload } from '../telemetry/metrics.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import { assertValidId } from '../utils/pathSecurity.js';
import { getItemText } from '../services/knowledge/ItemTextService.js';
import { readOriginal } from '../services/projects/ItemTextStore.js';
import { importFile } from '../services/projects/itemImport.js';
import {
  declaredRecognizableImageType,
  ocrSettings,
  recognizableImageTypeOf
} from '../services/ocr/textRecognition.js';
import { readChatArtifact } from '../services/artifacts/artifactAccess.js';
import { sendWithLocation } from '../utils/created.js';
import { servedMediaType } from '../services/artifacts/artifactPolicy.js';
import { setUserFileContentType } from '../utils/activeContentHeaders.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import { ProjectError, getProjectService } from '../services/projects/ProjectService.js';
import { PROJECTS_FEATURE, projectSettings } from '../services/projects/projectSettings.js';
import { ACCEPTED_TYPES, acceptedTypeOf, sniffBytes } from '../services/projects/extractText.js';
import { projectName, serializeItem } from '../services/projects/projectView.js';
import {
  ifinderPickerSchema,
  itemTextUpdateSchema,
  urlCheckSchema,
  urlCrawlSchema,
  urlPreviewSchema
} from '../validators/projectSchema.js';

/** Field name of the uploaded file. */
export const UPLOAD_FIELD = 'file';

function platformOf() {
  return configCache.getPlatform?.() || {};
}

/**
 * Whether the request carries a multipart body (an upload) rather than JSON.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
export function isMultipart(req) {
  return typeof req.is === 'function'
    ? Boolean(req.is('multipart/form-data'))
    : /^multipart\/form-data/i.test(String(req.headers?.['content-type'] || ''));
}

/**
 * The multer middleware of one request, built on the current settings (the
 * limits are configuration, and tests change them between requests).
 *
 * @param {import('express').Request} req - With `req.project` loaded.
 * @param {import('express').Response} res
 * @param {Function} next
 */
export function receiveUpload(req, res, next, { allowArchives = false } = {}) {
  const service = getProjectService();
  const ingest = service.ingest;
  if (!ingest) {
    return next(
      new ProjectError('INGEST_UNAVAILABLE', 'Uploads are not available on this installation')
    );
  }
  const { limits } = projectSettings(platformOf());
  const project = req.project;
  const storage = multer.diskStorage({
    destination: (request, _file, cb) => {
      ingest.newTempDir().then(dir => {
        request.projectUploadDir = dir;
        cb(null, dir);
      }, cb);
    },
    filename: (_request, _file, cb) => cb(null, 'upload')
  });
  const upload = multer({
    storage,
    // Browsers send file names as UTF-8; multer reads them as latin1 unless told
    // (an en dash in a name arrived as the three characters "â", "€" and a quote).
    defParamCharset: 'utf8',
    limits: { fileSize: limits.maxFileBytes, files: 1, fields: 10 },
    fileFilter: (request, file, cb) => {
      const accepted =
        acceptedTypeOf({ contentType: file.mimetype, name: file.originalname }) ||
        // An image, when the OCR model reads it (#3986); its bytes are checked after receive.
        (ocrSettings(platformOf()).enabled &&
          declaredRecognizableImageType({ contentType: file.mimetype, name: file.originalname })) ||
        (allowArchives && declaredZip(file));
      if (!accepted) {
        recordUpload('project', 'rejected_type');
        return cb(
          new ProjectError(
            'UNSUPPORTED_TYPE',
            `${file.originalname || 'The file'} has an unsupported type. Supported: ${ACCEPTED_TYPES.summary}.`,
            { accepted: ACCEPTED_TYPES }
          )
        );
      }
      const items = project?.items || [];
      if (items.length >= limits.maxFiles) {
        recordUpload('project', 'rejected_quota');
        return cb(
          new ProjectError('QUOTA_FILES', `A project holds at most ${limits.maxFiles} items`, {
            limit: limits.maxFiles,
            used: items.length
          })
        );
      }
      // The declared length bounds the file; the real size is checked again
      // after receive and once more in the pipeline.
      const declared = Number(request.headers?.['content-length']) || 0;
      const used = project?.usage?.bytes || 0;
      if (declared > 0 && used + declared > limits.maxProjectBytes + 64 * 1024) {
        recordUpload('project', 'rejected_quota');
        return cb(
          new ProjectError(
            'QUOTA_PROJECT_BYTES',
            `This project may hold at most ${Math.floor(limits.maxProjectBytes / (1024 * 1024))} MB`,
            { limit: limits.maxProjectBytes, used, size: declared }
          )
        );
      }
      cb(null, true);
    }
  });
  upload.single(UPLOAD_FIELD)(req, res, async error => {
    if (!error) return next();
    await removeUploadDir(req);
    // A callback of multer: the refusal goes to `next`, a throw here would not reach Express.
    if (error instanceof ProjectError) return next(error);
    if (error?.code === 'LIMIT_FILE_SIZE') {
      recordUpload('project', 'rejected_size');
      return next(
        new ProjectError(
          'QUOTA_FILE_BYTES',
          `A file may be at most ${Math.floor(limits.maxFileBytes / (1024 * 1024))} MB`,
          { limit: limits.maxFileBytes }
        )
      );
    }
    if (error?.code === 'LIMIT_FILE_COUNT' || error?.code === 'LIMIT_UNEXPECTED_FILE') {
      return next(
        new ServiceError('BAD_REQUEST', `Send exactly one file in the "${UPLOAD_FIELD}" field`)
      );
    }
    return next(error);
  });
}

/**
 * The multer middleware of `POST …/items/_import`: as {@link receiveUpload},
 * and a ZIP archive is let through to be unpacked.
 */
export function receiveImport(req, res, next) {
  return receiveUpload(req, res, next, { allowArchives: true });
}

/** A file declared as a ZIP archive (the bytes are checked after receive). */
function declaredZip(file) {
  const name = String(file?.originalname || '').toLowerCase();
  const type = String(file?.mimetype || '').toLowerCase();
  return (
    name.endsWith('.zip') || type === 'application/zip' || type === 'application/x-zip-compressed'
  );
}

/** The first bytes of the received file, for the magic-byte check. */
async function headOf(filePath, length = 16) {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function removeUploadDir(req) {
  if (!req.projectUploadDir) return;
  try {
    await fs.rm(req.projectUploadDir, { recursive: true, force: true });
  } catch {
    // Already gone.
  }
}

/**
 * Add the uploaded file as an item (after {@link receiveUpload}).
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{project: Object, authorize?: Function, admin?: boolean}} options
 */
export async function addUploadedItem(req, res, { project, authorize, admin = false }) {
  const file = req.file;
  if (!file) {
    await removeUploadDir(req);
    throw new ServiceError('BAD_REQUEST', `A multipart upload needs a "${UPLOAD_FIELD}" field`);
  }
  try {
    // `fileFilter` saw only the declared type; the bytes decide what the
    // file is. An image, media, archive or executable is refused here,
    // before the item exists, whatever the client declared.
    const head = await headOf(file.path);
    const readableImage = ocrSettings(platformOf()).enabled && recognizableImageTypeOf(head);
    if (sniffBytes(head) === 'refused' && !readableImage) {
      recordUpload('project', 'rejected_type', file.size);
      throw new ProjectError(
        'UNSUPPORTED_TYPE',
        `${file.originalname || 'The file'} is an image, media, archive or binary file. Supported: ${ACCEPTED_TYPES.summary}.`,
        { accepted: ACCEPTED_TYPES }
      );
    }
    const service = getProjectService();
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 300) : '';
    const pinned = req.body?.pinned === true || req.body?.pinned === 'true';
    const { item } = await service.addItem(
      project.id,
      {
        kind: 'upload',
        ref: {},
        ...(name ? { name } : {}),
        pinned,
        file: {
          path: file.path,
          contentType: file.mimetype,
          name: file.originalname || name || 'upload',
          bytes: file.size,
          cleanupDir: req.projectUploadDir
        }
      },
      { user: req.user, authorize }
    );
    recordUpload('project', 'accepted', file.size);
    logAudit({
      req,
      action: 'create',
      resource: 'projectItem',
      resourceId: project.id,
      summary: `Uploaded "${item.name}" (${file.size} bytes) to ${admin ? 'admin ' : ''}project "${projectName(project)}"`
    });
    res.status(202).json(serializeItem(item, project));
  } catch (error) {
    // The upload directory goes whatever failed; the refusal is answered by the error middleware.
    await removeUploadDir(req);
    throw error;
  }
}

/**
 * Import a file into a project (`POST …/items/_import`, after
 * {@link receiveImport}): an uploaded file, or the bytes of a chat artifact
 * the caller may read (`{ source: { kind: 'chat-artifact', ref } }`, user
 * projects only). A ZIP archive becomes one document per file it holds; the
 * answer lists what was added and what was skipped, and why.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{project: Object, authorize?: Function, admin?: boolean, location: string}} options
 */
export async function importItems(req, res, { project, authorize, admin = false, location }) {
  let file;
  let from = null;
  if (req.file) {
    try {
      file = {
        bytes: await fs.readFile(req.file.path),
        name: req.file.originalname || 'upload',
        contentType: req.file.mimetype
      };
    } finally {
      await removeUploadDir(req);
    }
  } else {
    const source = req.body?.source;
    if (admin || !source || typeof source !== 'object' || source.kind !== 'chat-artifact') {
      throw new ServiceError(
        'BAD_REQUEST',
        admin
          ? `Send the file as multipart in the "${UPLOAD_FIELD}" field`
          : `Send a file in the "${UPLOAD_FIELD}" field, or { "source": { "kind": "chat-artifact", "ref": { "chatId" | "shareId", "artifactId" } } }`
      );
    }
    const artifact = await readChatArtifact(source.ref, req.user);
    file = { bytes: artifact.bytes, name: artifact.name, contentType: artifact.mimeType };
    from = artifact.from;
  }
  const pinned = req.body?.pinned === true || req.body?.pinned === 'true';
  const { limits } = projectSettings(platformOf());
  const service = getProjectService();
  const { items, skipped } = await importFile(service, project, file, {
    user: req.user,
    authorize,
    pinned,
    from,
    limits
  });
  recordUpload('project', 'accepted', file.bytes.length);
  logAudit({
    req,
    action: 'create',
    resource: 'projectItem',
    resourceId: project.id,
    summary: `Imported "${file.name}"${from ? ` from a ${from.type === 'share' ? 'shared ' : ''}chat` : ''} into ${admin ? 'admin ' : ''}project "${projectName(project)}": ${items.length} added, ${skipped.length} skipped`
  });
  const stored = (await service.repository.get(project.id)) || project;
  sendWithLocation(res, 202, location, {
    items: items.map(item => serializeItem(item, stored)),
    skipped
  });
}

/**
 * Refresh a picked document.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{project: Object, authorize?: Function}} options
 */
export async function refreshItem(req, res, { project, authorize }) {
  const { itemId } = req.params;
  assertValidId(itemId, 'item');
  const { item, project: stored } = await getProjectService().refreshItem(project.id, itemId, {
    user: req.user,
    authorize,
    wait: req.query?.wait === '1' || req.query?.wait === 'true'
  });
  logAudit({
    req,
    action: 'update',
    resource: 'projectItem',
    resourceId: project.id,
    summary: `Refreshed ${item.kind} item "${auditItemName(item)}" in project "${projectName(project)}"`
  });
  res
    .status(item.status === 'pending' || item.status === 'extracting' ? 202 : 200)
    .json(serializeItem(item, stored));
}

/**
 * Replace the text of a written, uploaded or imported item (`PUT …/text`,
 * user and admin routes): the text is stored like written text and the item
 * becomes `written` by the caller.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{project: Object, authorize?: Function}} options
 */
export async function replaceItemText(req, res, { project, authorize }) {
  const { itemId } = req.params;
  assertValidId(itemId, 'item');
  const parsed = itemTextUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    throw new ServiceError('BAD_REQUEST', parsed.error.issues[0]?.message || 'Invalid text');
  }
  const { item } = await getProjectService().replaceItemText(project.id, itemId, parsed.data.text, {
    user: req.user,
    authorize
  });
  logAudit({
    req,
    action: 'update',
    resource: 'projectItem',
    resourceId: project.id,
    summary: `Edited the text of ${item.kind} item "${auditItemName(item)}" in project "${projectName(project)}"`
  });
  res.json(serializeItem(item));
}

/**
 * The text of an item as `text/plain` (preview and download), audited as a
 * `read` when `platform.audit.logReads` is on.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{project: Object}} options
 */
export async function sendItemText(req, res, { project }) {
  const { itemId } = req.params;
  assertValidId(itemId, 'item');
  const item = (project.items || []).find(entry => entry.id === itemId);
  if (!item) throw new ServiceError('NOT_FOUND', 'Item not found');
  const { text } = await getItemText(project, item, {
    user: req.user,
    chatId: `project-text-${project.id}-${item.id}`,
    language: req.query?.lang || req.user?.language || 'en',
    purpose: 'read'
  });
  const maxChars = Math.max(0, parseInt(req.query?.maxChars, 10) || 0);
  const body = maxChars > 0 && text.length > maxChars ? text.slice(0, maxChars) : text;
  if (platformOf().audit?.logReads === true) {
    logAudit({
      req,
      action: 'read',
      resource: 'projectItem',
      resourceId: project.id,
      summary: `Read ${item.kind} item "${auditItemName(item)}" (${item.text?.format || 'link'}) of project "${projectName(project)}"`
    });
  }
  const download = req.query?.download === '1' || req.query?.download === 'true';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Item-Chars', String(text.length));
  if (maxChars > 0 && text.length > maxChars) res.setHeader('X-Item-Truncated', 'true');
  if (download) {
    const base = String(item.name || item.id)
      .replace(/\.[A-Za-z0-9]{1,8}$/, '')
      .replace(/[^\w.\- ]+/g, '_')
      .slice(0, 120);
    res.setHeader('Content-Disposition', `attachment; filename="${base || item.id}.txt"`);
  }
  res.send(body);
}

/**
 * Send the original file of an upload, when the installation kept it
 * (`platform.uploads.storageMode` is `original_and_text`). Inline by default,
 * `?download=1` as an attachment. Served like a chat file: under its own
 * type with `nosniff`, and an HTML, SVG or XML file with a `sandbox` policy,
 * so it cannot run script on this origin.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{project: Object}} options
 */
export async function sendItemOriginal(req, res, { project }) {
  const { itemId } = req.params;
  assertValidId(itemId, 'item');
  const item = (project.items || []).find(entry => entry.id === itemId);
  if (!item) throw new ServiceError('NOT_FOUND', 'Item not found');
  if (!item.originalFile?.blobKey) {
    throw new ServiceError(
      'ORIGINAL_DISCARDED',
      'This document keeps only its text; the original file was not stored'
    );
  }
  const body = await readOriginal(project, item, { platform: platformOf() });
  if (platformOf().audit?.logReads === true) {
    logAudit({
      req,
      action: 'read',
      resource: 'projectItem',
      resourceId: project.id,
      summary: `Downloaded the original of "${item.name}" of project "${projectName(project)}"`
    });
  }
  const download = req.query?.download === '1' || req.query?.download === 'true';
  setUserFileContentType(res, servedMediaType(item.originalFile.contentType));
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader(
    'Content-Disposition',
    download ? buildContentDisposition(item.originalFile.name || item.name) : 'inline'
  );
  res.send(body);
}

// --- pickers ----------------------------------------------------------------

function ifinderConfigured() {
  return isIFinderConfigured();
}

/**
 * The gate of every `/api/projects/pickers/ifinder/*` route, after sign-in:
 *
 * 1. the caller's groups grant the iFinder integration (`*`, `ifinder` or
 *    `com.intrafind/ifinder`), else 403 `INTEGRATION_NOT_GRANTED`
 *    (counted as the security event `integration_not_granted` and audited);
 * 2. iFinder is configured, else 404.
 *
 * The grant is checked first, so a user without it learns nothing about
 * whether iFinder is set up. A refusal of the grant is counted as outcome
 * `not_granted` of `ihub.ifinder.browser.requests`, an installation without
 * iFinder as `not_configured`.
 *
 * @param {string} operation - The `ihub.ifinder.operation` of the route.
 * @returns {import('express').RequestHandler}
 */
function ifinderPickerGate(operation) {
  return (req, _res, next) => {
    if (!checkIFinderGrant(req.user)) {
      logAudit({
        req,
        action: 'read',
        resource: 'integration',
        resourceId: 'ifinder',
        result: 'failure',
        summary: 'Refused an iFinder project picker: the groups do not grant iFinder'
      });
      recordIFinderBrowserRequest({ operation, outcome: 'not_granted' });
      throw new ServiceError('INTEGRATION_NOT_GRANTED', IFINDER_NOT_GRANTED_MESSAGE);
    }
    if (!ifinderConfigured()) {
      recordIFinderBrowserRequest({ operation, outcome: 'not_configured' });
      throw new ServiceError('NOT_FOUND', 'iFinder not found');
    }
    next();
  };
}

/**
 * How long a picker waits, once its signal fired, for its work to fail by
 * itself: an iFinder call listening to the signal fails at once (and has hung
 * up by then); one still waiting for a throttle slot does not, and is not
 * waited for longer.
 */
const PICKER_ABORT_GRACE_MS = 250;

/**
 * Run one interactive iFinder picker request: abort on client disconnect,
 * a deadline, one error mapping and the baseline metrics (plan S1b).
 *
 * - `work(signal)` runs with a signal that fires when the client closes the
 *   connection or the interactive deadline (`interactiveTimeoutMs`, at most
 *   10 s) runs out; it returns `{ body, outcome }` (`ok`, `empty`, `fallback`).
 *   The route stops waiting for it at most {@link PICKER_ABORT_GRACE_MS} after
 *   the signal fired, so the answer comes on time even while the iFinder call
 *   waits in a throttle queue (which then sends nothing once it gets its
 *   slot, see `httpFetch`).
 * - A client that went away gets no answer, the outcome is `aborted`, and
 *   nothing is logged as an error (plan 4.4).
 * - An iFinder failure (`isIFinderFailure`: an `IFinderError`, a wrapper of
 *   one, a `ServiceError`) is mapped once by `toServiceError` (plan 4.4) and
 *   thrown for the error middleware; the outcome comes from `outcomeOf`.
 * - Any other failure is iHub's own fault (a `TypeError`, a failed import):
 *   it is rethrown as it is, so the error middleware answers 500 and logs it,
 *   and the outcome is `other`. It is not answered as iFinder's failure.
 * - `ihub.ifinder.browser.requests` / `.duration` record the operation and the
 *   outcome only: no query, profile, document id or user.
 *
 * @param {import('express').Response} res
 * @param {string} operation - `profiles`, `search` or `metadata`.
 * @param {{queryPointer?: string, target?: 'profile'|'document'}} mapping - see `toServiceError`.
 * @param {(signal: AbortSignal) => Promise<{body: Object, outcome?: string}>} work
 * @returns {Promise<void>}
 */
async function runPickerRequest(res, operation, mapping, work) {
  const startedAt = performance.now();
  const seconds = () => (performance.now() - startedAt) / 1000;
  const signal = interactiveSignal(res, interactiveTimeoutMs());
  const clientLeft = () => signal.aborted && !isTimeoutReason(signal.reason);
  let result;
  try {
    result = await untilAborted(
      work(signal),
      signal,
      fired => fromFailure(operation, fired.reason, fired),
      { graceMs: PICKER_ABORT_GRACE_MS }
    );
  } catch (error) {
    if (clientLeft()) {
      recordIFinderBrowserRequest({ operation, outcome: 'aborted' });
      logger.debug('The client left before the iFinder picker answered', {
        component: 'ProjectPickers',
        operation
      });
      return;
    }
    if (!isIFinderFailure(error)) {
      recordIFinderBrowserRequest({ operation, outcome: 'other', seconds: seconds() });
      throw error;
    }
    // The outcome of the answer the caller gets: a 400 of a query call is
    // `invalid_query` only once the route's mapping (`queryPointer`) applies.
    const answer = toServiceError(error, mapping);
    recordIFinderBrowserRequest({ operation, outcome: outcomeOf(answer), seconds: seconds() });
    throw answer;
  }
  if (clientLeft()) {
    recordIFinderBrowserRequest({ operation, outcome: 'aborted' });
    return;
  }
  recordIFinderBrowserRequest({ operation, outcome: result.outcome || 'ok', seconds: seconds() });
  res.json(result.body);
}

/**
 * The search profile a picker request searches in: the requested one checked
 * like a profile picked in the chat input (`iFinderScopes.validateScope`), and a
 * profile the installation pins in place of whatever was asked for. `undefined`
 * means the configured default.
 *
 * @param {Object} user
 * @param {string|undefined} requested - The profile the client named.
 * @param {AbortSignal} [signal] - The request's signal, for the profile list read.
 * @returns {Promise<string|undefined>}
 * @throws {ServiceError} 403 `INTEGRATION_SCOPE_NOT_ALLOWED` for a profile the caller may not use.
 */
async function pickerSearchProfile(user, requested, signal) {
  const { default: iFinderScopes, SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE } =
    await import('../services/integrations/scopes/iFinderScopes.js');
  const check = await iFinderScopes.validateScope({
    scopeId: requested || undefined,
    user,
    app: null,
    signal
  });
  if (!check.ok) {
    // Not `check.message`, which names the requested profile: the `detail`
    // of an answer is logged and forwarded (plan 4.8, control C21).
    throw new ServiceError(check.code || 'FORBIDDEN', SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE, {
      status: 403,
      ...(check.available ? { details: { available: check.available } } : {})
    });
  }
  // The validated profile is the one searched: a pinned profile replaces the
  // requested one.
  return check.scopeId ?? (requested || undefined);
}

function readablePage(pageConfig, user) {
  const { authRequired = false, allowedGroups } = pageConfig || {};
  if (authRequired && (!user || user.id === 'anonymous')) return false;
  if (Array.isArray(allowedGroups) && allowedGroups.length > 0 && !allowedGroups.includes('*')) {
    return (user?.groups || []).some(group => allowedGroups.includes(group));
  }
  return true;
}

/** The longest search profile id the iFinder pickers take, as `ifinderPickerSchema` does. */
const MAX_PICKER_PROFILE_CHARS = 200;

/** Users with a site crawl running in this process. */
const crawlsRunning = new Set();

/**
 * Register the picker endpoints under `/api/projects/pickers`.
 *
 * @param {import('express').Express} app
 */
export function registerProjectPickerRoutes(app) {
  const route = suffix => buildServerPath(`/api/projects/pickers${suffix}`);
  const gate = [requireFeature(PROJECTS_FEATURE), authenticatedOnly];

  app.get(route('/pages'), ...gate, (req, res) => {
    const { data: uiConfig } = configCache.getUI();
    const pages = Object.entries(uiConfig?.pages || {})
      .filter(([, config]) => readablePage(config, req.user))
      .map(([id, config]) => ({
        id,
        title: config?.title || id,
        languages: Object.keys(config?.filePath || {})
      }));
    res.json({ items: pages });
  });

  // The search profiles the caller may search in, as the chat input offers
  // them (`services/integrations/scopes/iFinderScopes.js`): their own, narrowed
  // to the admin's allow-list, or the configured default when iFinder cannot
  // say. No app is involved, so no app pins one.
  const ifinderGate = operation => [...gate, ifinderPickerGate(operation)];

  app.get(route('/ifinder/profiles'), ...ifinderGate('profiles'), (req, res) =>
    runPickerRequest(res, 'profiles', {}, async signal => {
      const { default: iFinderScopes } =
        await import('../services/integrations/scopes/iFinderScopes.js');
      const listing = await iFinderScopes.listScopes({ user: req.user, app: null, signal });
      return {
        // The user's own list could not be read: the configured default is offered.
        outcome: listing.source === 'configured-default' ? 'fallback' : 'ok',
        body: {
          profiles: listing.scopes,
          defaultProfile: listing.defaultScope,
          fixed: listing.fixed,
          ...(listing.hint ? { hint: listing.hint } : {})
        }
      };
    })
  );

  app.get(route('/ifinder/search'), ...ifinderGate('search'), (req, res) =>
    runPickerRequest(res, 'search', { queryPointer: '/q', target: 'profile' }, async signal => {
      const parsed = ifinderPickerSchema.safeParse(req.query || {});
      if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'A search query is required');
      const { q, profile, limit } = parsed.data;
      const searchProfile = await pickerSearchProfile(req.user, profile, signal);
      const { default: IFinderHandler } = await import('../sources/IFinderHandler.js');
      const handler = new IFinderHandler();
      const results = await handler.searchDocuments({
        query: q,
        user: req.user,
        chatId: `project-picker-${req.user.id}`,
        maxResults: limit,
        signal,
        // No run listens to a picker: no progress event (control C9).
        progress: false,
        ...(searchProfile ? { searchProfile } : {})
      });
      return { outcome: results.length === 0 ? 'empty' : 'ok', body: { items: results } };
    })
  );

  app.get(route('/ifinder/metadata'), ...ifinderGate('metadata'), (req, res) =>
    runPickerRequest(res, 'metadata', { target: 'document' }, async signal => {
      // Not trimmed: the id is looked up as it will be stored (`ifinderDocumentIdSchema`
      // keeps spaces around an id, which are part of it). A list (`?documentId=a&documentId=b`)
      // is not an id.
      const documentId = typeof req.query?.documentId === 'string' ? req.query.documentId : '';
      if (!documentId) throw new ServiceError('BAD_REQUEST', 'documentId is required');
      // The one document id rule, before any iFinder call.
      if (!isIFinderDocumentId(documentId)) {
        throw new ServiceError('BAD_REQUEST', INVALID_IFINDER_DOCUMENT_ID_MESSAGE);
      }
      // A profile id longer than the search picker takes is refused, not cut:
      // a cut id names another profile, or none.
      const rawProfile = typeof req.query?.profile === 'string' ? req.query.profile.trim() : '';
      if (rawProfile.length > MAX_PICKER_PROFILE_CHARS) {
        throw new ServiceError(
          'BAD_REQUEST',
          `profile may hold at most ${MAX_PICKER_PROFILE_CHARS} characters`
        );
      }
      const requested = rawProfile || undefined;
      const searchProfile = await pickerSearchProfile(req.user, requested, signal);
      const { default: iFinder } = await import('../services/integrations/iFinderService.js');
      const metadata = await iFinder.getMetadata({
        documentId,
        chatId: `project-picker-${req.user.id}`,
        user: req.user,
        signal,
        progress: false,
        ...(searchProfile ? { searchProfile } : {})
      });
      return { body: metadata };
    })
  );

  app.post(route('/url/_check'), ...gate, async (req, res) => {
    const parsed = urlCheckSchema.safeParse(req.body || {});
    if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'A http(s) URL is required');
    try {
      const { createSourceManager } = await import('../sources/index.js');
      const result = await createSourceManager().testSource('url', { url: parsed.data.url });
      // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
      res.json({ ok: true, ...result });
    } catch (error) {
      // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
      res.status(200).json({
        ok: false,
        error: error.message,
        ...(error.code ? { errorCode: error.code } : {})
      });
    }
  });

  // The text a URL item would give the model, before the item exists: read
  // through the same handler a URL item is read with. Not through the
  // handler's own cache, which keeps every entry: the page reader's bounded
  // page cache below it still answers a repeated preview.
  app.post(route('/url/_preview'), ...gate, async (req, res) => {
    const parsed = urlPreviewSchema.safeParse(req.body || {});
    if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'A http(s) URL is required');
    try {
      const { createSourceManager } = await import('../sources/index.js');
      const { content, metadata } = await createSourceManager()
        .getHandler('url')
        .loadContent({ url: parsed.data.url });
      // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
      res.json({
        ok: true,
        title: metadata?.title || '',
        finalUrl: metadata?.finalUrl || parsed.data.url,
        text: content || '',
        chars: (content || '').length,
        truncated: metadata?.truncated === true
      });
    } catch (error) {
      // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
      res.status(200).json({ ok: false, error: error.message });
    }
  });

  // The pages of a site below a start URL, for picking several at once. One
  // crawl per user at a time (per server process), cancelled when the client
  // goes away.
  app.post(route('/url/_crawl'), ...gate, async (req, res) => {
    const parsed = urlCrawlSchema.safeParse(req.body || {});
    if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'A http(s) URL is required');
    const userId = req.user.id;
    if (crawlsRunning.has(userId)) {
      // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
      return res.status(200).json({
        ok: false,
        code: 'CRAWL_RUNNING',
        error: 'A search for pages is already running. Wait for it to finish.'
      });
    }
    crawlsRunning.add(userId);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const { crawlSite } = await import('../services/projects/siteCrawler.js');
      const { keepCrawledPage, newCrawlId } = await import('../services/projects/crawlHandover.js');
      // Every page the crawl reads is kept for the add step (#3622): a picked
      // page added with this `crawlId` is stored without another fetch.
      const crawlId = newCrawlId();
      const result = await crawlSite(
        { ...parsed.data, signal: controller.signal },
        { keepPage: page => keepCrawledPage({ ownerId: userId, crawlId, ...page }) }
      );
      // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
      if (!controller.signal.aborted) res.json({ ok: true, ...result, crawlId });
    } catch (error) {
      if (!controller.signal.aborted) {
        // api-guidelines-ignore: a URL check, preview or crawl answers 200 with its outcome (`ok`): that it failed is the result
        res.status(200).json({
          ok: false,
          error: error.message,
          ...(error.code ? { errorCode: error.code } : {})
        });
      }
    } finally {
      crawlsRunning.delete(userId);
    }
  });

  app.get(route('/cloud'), ...gate, (req, res) => {
    // Which cloud providers the picker may offer: the enabled ones the
    // user's groups grant (`permissions.integrations`). The file browsing
    // itself goes through the existing integration routes.
    const providers = listCloudStorageProvidersFor(req.user)
      .filter(provider => provider && provider.enabled !== false)
      .map(provider => ({
        id: provider.id,
        type: provider.type,
        displayName: provider.displayName || provider.name || provider.id
      }));
    res.json({ items: providers });
  });
}

export default registerProjectPickerRoutes;

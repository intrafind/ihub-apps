// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Switch-over (feature `switchOver`): assistants of another AI
 * product become apps, with a report of everything the export held, and both
 * sides answer the same questions.
 *
 *   POST   /api/admin/switch-overs                                   read an export
 *   GET    /api/admin/switch-overs                                   newest first
 *   GET    /api/admin/switch-overs/{switchOverId}                    assistants, counts, last import
 *   DELETE /api/admin/switch-overs/{switchOverId}                    apps that were imported stay
 *   GET    …/{switchOverId}/assistants/{key}                         one assistant as an iHub app
 *   GET    …/{switchOverId}/report?format=csv|json                   what became of every value
 *   POST   …/{switchOverId}/_import                                  202 + Location
 *   GET    …/{switchOverId}/imports/{importId}
 *   POST   …/{switchOverId}/imports/{importId}/_cancel
 *   POST   …/{switchOverId}/_compare                                 202 + Location
 *   GET    …/{switchOverId}/comparisons
 *   GET    …/{switchOverId}/comparisons/{comparisonId}               blind until rated or revealed
 *   DELETE …/{switchOverId}/comparisons/{comparisonId}
 *   POST   …/{switchOverId}/comparisons/{comparisonId}/_cancel
 *   POST   …/{switchOverId}/comparisons/{comparisonId}/_rate
 *   POST   …/{switchOverId}/comparisons/{comparisonId}/_reveal
 *
 * Content admins; connections are created only when a full admin imports.
 */
import multer from 'multer';
import configCache from '../../configCache.js';
import { isFeatureEnabled, requireFeature } from '../../featureRegistry.js';
import { contentAdminAuth } from '../../middleware/contentAdminAuth.js';
import { logAudit } from '../../services/AuditLogService.js';
import { isModelPermitted } from '../../services/inference/modelIdentifier.js';
import {
  comparisonSummaryOf,
  comparisonWork,
  comparedQuestions,
  comparisonsOf,
  makeRoomForComparison,
  newComparison,
  questionsOf,
  rate,
  removeComparison,
  reveal,
  viewOf
} from '../../services/switchOver/comparison.js';
import { connectionHost, connectionUrl } from '../../services/switchOver/connections.js';
import { importWork } from '../../services/switchOver/importer.js';
import { leftoversOf, retryLeftovers, stillThere } from '../../services/switchOver/importParts.js';
import { isActive } from '../../services/switchOver/JobRunner.js';
import { switchOverJobs } from '../../services/switchOver/jobs.js';
import { SWITCH_OVER_LIMITS } from '../../services/switchOver/limits.js';
import { knownModel, modelFitsApp } from '../../services/switchOver/models.js';
import {
  compareSchema,
  importSchema,
  rateSchema,
  uploadFieldsSchema
} from '../../services/switchOver/schemas.js';
import { isCreator, jobStore, switchOverStore } from '../../services/switchOver/store.js';
import {
  assertRoom,
  createSwitchOver,
  whileReceiving,
  withReadingSlot
} from '../../services/switchOver/upload.js';
import { isAdmin } from '../../utils/authorization.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertMayManageContent, mayManageContent } from '../../utils/contentAdminScope.js';
import { lineIn, REPORT_LANGUAGES } from '../../../shared/switchover/messages.js';
import { segment, sendWithLocation } from '../../utils/created.js';
import { buildCsv } from '../../utils/csv.js';
import { limitFrom, pageOfList } from '../../utils/pagination.js';
import { ServiceError } from '../../utils/ServiceError.js';

const BASE = '/api/admin/switch-overs';
const REPORT_COLUMNS = [
  'assistant',
  'what',
  'outcome',
  'why',
  'to',
  'file',
  'path',
  'preview',
  'record',
  'count',
  'parts'
];
/** The most a spreadsheet cell takes is 32,767 characters. */
const CELL_LENGTH = 32000;

/** Lines of the report in one answer. */
const REPORT_PAGE = { fallback: 200, max: 1000 };

/** The values of a line, one per row of a spreadsheet cell. */
function partsCell({ parts, moreParts }) {
  const text = parts
    .map(({ path, value, record, file }) =>
      [[record, file, path].filter(Boolean).join(' '), value].join(': ')
    )
    .join('\n');
  const more = moreParts > 0 ? `\n… (${moreParts} more values are only counted)` : '';
  if (text.length <= CELL_LENGTH) return `${text}${more}`;
  return `${text.slice(0, CELL_LENGTH)}\n… (more values: format=json)${more}`;
}

/** The language of the report for a request: `en` when it asks for one there is no report in. */
function reportLanguage(req, report) {
  const wanted =
    req.query.lang || req.headers['accept-language']?.split(',')[0]?.split(';')[0] || 'en';
  const language = String(wanted).toLowerCase().split('-')[0];
  // A report from before the translations is in English only.
  const available = REPORT_LANGUAGES.includes(language) && report.every(line => line.translations);
  return available ? language : 'en';
}

/** Keeps the files of an upload in memory, up to one size for all of them together. */
const uploadStorage = {
  _handleFile(req, file, done) {
    const chunks = [];
    file.stream.on('data', chunk => {
      req.switchOverBytes = (req.switchOverBytes || 0) + chunk.length;
      if (req.switchOverBytes <= SWITCH_OVER_LIMITS.uploadBytes) chunks.push(chunk);
      else chunks.length = 0;
    });
    file.stream.on('error', done);
    file.stream.on('end', () => {
      if (req.switchOverBytes > SWITCH_OVER_LIMITS.uploadBytes) {
        done(new multer.MulterError('LIMIT_FILE_SIZE', file.fieldname));
      } else done(null, { buffer: Buffer.concat(chunks) });
    });
  },
  _removeFile(_req, file, done) {
    delete file.buffer;
    done(null);
  }
};

const upload = multer({
  storage: uploadStorage,
  defParamCharset: 'utf8',
  limits: {
    fileSize: SWITCH_OVER_LIMITS.uploadBytes,
    files: SWITCH_OVER_LIMITS.uploadFiles,
    fields: 5,
    fieldSize: 100_000
  }
});

function receiveFiles(req, res) {
  return new Promise((resolve, reject) => {
    // A sender that went silent must not keep its place.
    let seen = req.socket.bytesRead;
    const { idleMs } = SWITCH_OVER_LIMITS.receiving;
    const watch = setInterval(() => {
      if (req.socket.bytesRead !== seen) {
        seen = req.socket.bytesRead;
        return;
      }
      clearInterval(watch);
      req.unpipe();
      res.setHeader('Connection', 'close');
      reject(new ServiceError('REQUEST_TIMEOUT', 'The upload stood still for too long'));
    }, idleMs);
    upload.array('files')(req, res, error => {
      clearInterval(watch);
      if (!error) return resolve();
      if (error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FILE_COUNT') {
        const { uploadBytes, uploadFiles } = SWITCH_OVER_LIMITS;
        return reject(
          new ServiceError('SWITCH_OVER_TOO_LARGE', 'The upload is too large', {
            details: { maxBytes: uploadBytes, maxFiles: uploadFiles }
          })
        );
      }
      reject(new ServiceError('BAD_REQUEST', 'Invalid upload'));
    });
  });
}

const invalid = (path, message) =>
  new ServiceError('VALIDATION_FAILED', message, { details: { issues: [{ path, message }] } });

const stateError = (reason, message, details = {}) =>
  new ServiceError('SWITCH_OVER_STATE', message, { details: { reason, ...details } });

function assertModels(models = {}) {
  for (const [name, id] of Object.entries(models)) {
    if (!knownModel(id)) throw invalid(['models', name], `Unknown model "${id}"`);
  }
}

/** A model the caller lets answer or judge. */
function assertMayUseModel(req, field) {
  const id = req.body?.[field];
  if (!id) return;
  const model = knownModel(id);
  if (!model || !isModelPermitted(req.user, model)) throw invalid([field], `Unknown model "${id}"`);
}

/**
 * A model that cannot answer for the app an assistant becomes: the chat would replace it.
 *
 * @param {object} req
 * @param {object[]} assistants - Converted assistants to import
 * @param {Record<string, string>} [models] - The choice of this import
 */
function assertModelsFit(req, assistants, models = {}) {
  const connects = isAdmin(req.user) && isFeatureEnabled('integrations', configCache.getFeatures());
  for (const { name, model: old, app } of assistants) {
    const id = Object.hasOwn(models, old) ? models[old] : app.preferredModel;
    const model = id && knownModel(id);
    if (!model) continue;
    const planned = { ...app, preferredModel: id, integrations: connects ? app.integrations : {} };
    if (!modelFitsApp(model, planned)) {
      throw invalid(
        ['models', old],
        `Model "${id}" cannot run "${name}": it lacks something the app needs, such as tools`
      );
    }
  }
}

/**
 * Credentials are the full admin's: a content admin neither sees nor uses them. The export says
 * where a connection leads, so the admin confirms the host with the credential.
 */
function assertCredentials(user, assistants, credentials = {}) {
  const chosen = Object.entries(credentials);
  if (chosen.length === 0) return;
  if (!isAdmin(user)) {
    throw new ServiceError('FORBIDDEN', 'Only a full administrator can use stored credentials');
  }
  const stored = configCache.getCredentials().credentials || {};
  const planned = assistants.flatMap(({ integrations }) => integrations);
  for (const [integration, { credential, host }] of chosen) {
    const path = ['credentials', integration];
    if (!Object.hasOwn(stored, credential)) {
      throw invalid([...path, 'credential'], `Unknown credential "${credential}"`);
    }
    const connections = planned.filter(({ instanceId }) => instanceId === integration);
    if (connections.length === 0) {
      throw invalid(path, `These assistants have no connection "${integration}"`);
    }
    if (connections.some(connection => connectionHost(connection) !== host)) {
      throw invalid(
        [...path, 'host'],
        `The connection "${integration}" does not lead to "${host}"`
      );
    }
  }
}

const isInUse = appId => (configCache.getApps(true)?.data || []).some(app => app.id === appId);

/** It holds what one person uploaded: that person and full admins decide when it goes. */
const mayDelete = (run, user) => isAdmin(user) || isCreator(run, user);

/** What a switch-over answers: without its key, the names of its blobs and who uploaded it. */
function summaryView(run, user) {
  const { key: _key, blobs: _blobs, creator: _creator, assistants, ...rest } = run;
  return {
    ...rest,
    canDelete: mayDelete(run, user),
    counts: {
      assistants: assistants.length,
      imported: assistants.filter(assistant => assistant.imported).length
    }
  };
}

async function fullView(run, user) {
  const imports = (await jobStore.list(run.id)).filter(job => job.kind === 'import');
  return {
    ...summaryView(run, user),
    assistants: await Promise.all(
      run.assistants.map(async assistant => ({
        ...assistant,
        imported: assistant.imported && {
          ...assistant.imported,
          // Someone may have deleted the app since, and not what belonged to it.
          appExists: isInUse(assistant.imported.appId),
          stillThere: await stillThere(assistant.imported)
        }
      }))
    ),
    lastImport: imports.length > 0 ? importView(imports[0]) : null,
    leftovers: imports.flatMap(leftoversView)
  };
}

/** What of failed imports could not be removed yet, but for the lines of the report. */
const leftoversView = job =>
  leftoversOf(job)
    .filter(({ type }) => type !== 'report')
    .map(({ type, id }) => ({ type, id }));

const importView = job => ({
  id: job.id,
  switchOverId: job.switchOverId,
  state: job.state,
  progress: job.progress,
  createdAt: job.createdAt,
  startedAt: job.startedAt,
  endedAt: job.endedAt,
  cancelRequested: job.cancelRequested,
  assistants: job.assistants.map(({ leftovers: _leftovers, ...assistant }) => ({
    ...assistant,
    leftovers: leftoversView({ assistants: [{ leftovers: _leftovers }] })
  }))
});

function audit(req, action, run, summary, details = {}) {
  req._auditLogged = true;
  logAudit({
    req,
    action,
    resource: 'switchOver',
    resourceId: run.id,
    summary,
    details: { product: run.product, ...details }
  });
}

function assistantOf(run, key) {
  const assistant = run.assistants.find(candidate => candidate.key === key);
  if (!assistant) {
    throw new ServiceError('NOT_FOUND', 'This switch-over has no assistant with this key');
  }
  return assistant;
}

/** `429` with the time to wait. */
async function withRetryAfter(res, work) {
  try {
    return await work();
  } catch (error) {
    if (error?.code === 'SWITCH_OVER_BUSY') {
      res.setHeader('Retry-After', String(error.details?.retryAfterSeconds ?? 60));
    }
    throw error;
  }
}

async function findJob(req, kind, param) {
  await switchOverJobs.recoverStale();
  return jobStore.get(req.params.switchOverId, kind, req.params[param]);
}

export default function registerAdminSwitchOverRoutes(app) {
  const featureOn = requireFeature('switchOver');
  const route = path => buildServerPath(`${BASE}${path}`);

  /**
   * @swagger
   * /api/admin/switch-overs:
   *   post:
   *     summary: Read an export of another AI product
   *     description: "`multipart/form-data`: `files` (one or more), optional `language` (the language the texts are stored under) and `models` (JSON, old model name to iHub model ID). Nothing is imported yet."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       201:
   *         description: The switch-over, with `Location`
   *       400:
   *         description: "`SWITCH_OVER_EXPORT_INVALID` (`details.reason`), `VALIDATION_FAILED` or `BAD_REQUEST`"
   *       409:
   *         description: "`SWITCH_OVER_LIMIT`: too many are stored"
   *       413:
   *         description: "`SWITCH_OVER_TOO_LARGE`, or `PAYLOAD_TOO_LARGE` for a request that states more than the limit"
   *       429:
   *         description: "`SWITCH_OVER_BUSY`: another export is being read; `Retry-After` is set"
   */
  app.post(route(''), featureOn, contentAdminAuth, async (req, res) => {
    req._auditLogged = true;
    const run = await withRetryAfter(res, () =>
      whileReceiving(async () => {
        await assertRoom();
        await receiveFiles(req, res);
        const { language, models = {} } = uploadFieldsSchema.parse({ ...req.body });
        assertModels(models);
        if (!req.files?.length) throw invalid(['files'], 'Send at least one file');
        return withReadingSlot(async () => {
          await assertRoom();
          return createSwitchOver(
            req.files.map(file => ({
              name: file.originalname,
              bytes: new Uint8Array(file.buffer)
            })),
            {
              language: language || configCache.getPlatform()?.defaultLanguage || 'en',
              models,
              userId: req.user.id
            }
          );
        });
      })
    );
    audit(req, 'create', run, `Read an export with ${run.assistants.length} assistants`, {
      assistants: run.assistants.length
    });
    sendWithLocation(res, 201, `${BASE}/${segment(run.id)}`, await fullView(run, req.user));
  });

  /**
   * @swagger
   * /api/admin/switch-overs:
   *   get:
   *     summary: List the switch-overs
   *     description: "`{ items, nextCursor }`, newest first, with `limit` (default 50, at most 100) and `cursor`. Without the assistants."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The switch-overs
   */
  app.get(route(''), featureOn, contentAdminAuth, async (req, res) => {
    const page = pageOfList(await switchOverStore.list(), {
      limit: limitFrom(req.query.limit, { fallback: 50, max: 100 }),
      cursor: req.query.cursor
    });
    res.json({ ...page, items: page.items.map(run => summaryView(run, req.user)) });
  });

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}:
   *   get:
   *     summary: Get a switch-over
   *     description: Its assistants with the counts of their report lines, what was imported, and the last import.
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The switch-over
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND`"
   */
  app.get(route('/:switchOverId'), featureOn, contentAdminAuth, async (req, res) => {
    await switchOverJobs.recoverStale();
    res.json(await fullView(await switchOverStore.get(req.params.switchOverId), req.user));
  });

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}:
   *   delete:
   *     summary: Delete a switch-over
   *     description: Removes the converted export, its files, the report and the comparisons. Apps, projects and connections that were imported stay.
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       204:
   *         description: Deleted
   *       403:
   *         description: "`FORBIDDEN`: the caller neither uploaded it nor is a full administrator"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: `details.reason` is `jobActive` (an import or comparison is waiting or running) or `leftovers` (a failed import left something behind that could not be removed)"
   */
  app.delete(route('/:switchOverId'), featureOn, contentAdminAuth, async (req, res) => {
    req._auditLogged = true;
    const run = await switchOverStore.get(req.params.switchOverId);
    if (!mayDelete(run, req.user)) {
      throw new ServiceError(
        'FORBIDDEN',
        'Only who uploaded this export, or a full administrator, can delete it'
      );
    }
    await switchOverJobs.recoverStale();
    if ((await jobStore.list(run.id)).some(isActive)) {
      throw stateError('jobActive', 'An import or comparison of this switch-over is running');
    }
    // What a failed import left behind is known only here: it goes first.
    await switchOverJobs.whenIdle(() => retryLeftovers(run.id));
    const leftovers = (await jobStore.list(run.id)).flatMap(leftoversView);
    if (leftovers.length > 0) {
      throw stateError(
        'leftovers',
        `A failed import left something behind: ${leftovers
          .map(({ type, id }) => `${type} "${id}"`)
          .join(', ')}. Delete it by hand, then delete this export`,
        { leftovers }
      );
    }
    await switchOverStore.remove(run);
    audit(req, 'delete', run, 'Deleted a switch-over');
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/assistants/{key}:
   *   get:
   *     summary: Get an assistant as an iHub app
   *     description: "The app as it would be created, the files and web pages of its project, its connections and its past answers."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The assistant
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `NOT_FOUND`"
   */
  app.get(
    route('/:switchOverId/assistants/:key'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      const run = await switchOverStore.get(req.params.switchOverId);
      const { key } = assistantOf(run, req.params.key);
      const { assistants } = await switchOverStore.content(run);
      const assistant = assistants.find(candidate => candidate.key === key);
      res.json({
        key,
        name: assistant.name,
        model: assistant.model,
        app: { ...assistant.app, enabled: false },
        project: assistant.project && {
          name: assistant.project.name,
          files: assistant.project.files.map(({ name, bytes }) => ({ name, bytes })),
          webPages: assistant.project.links.map(({ url, title }) => ({ url, title: title || '' }))
        },
        integrations: assistant.integrations.map(integration => ({
          id: integration.instanceId,
          name: integration.name,
          source: integration.source,
          url: connectionUrl(integration),
          host: connectionHost(integration),
          signIn: integration.signIn?.type || 'unknown',
          actions: integration.actions.map(({ name, description, sideEffect }) => ({
            name,
            description: description || null,
            sideEffect: sideEffect || null
          }))
        })),
        pastAnswers: assistant.pastAnswers.map(({ question, answer, variables }) => ({
          question,
          answer,
          ...(variables && { variables })
        }))
      });
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/report:
   *   get:
   *     summary: Get the report of a switch-over
   *     description: "Every value of the export with its outcome (`moved`, `changed`, `manual`, `lost`, `info`). `format=json` (default) returns `{ totals, language, items, nextCursor }`, with `limit` (default 200, at most 1000) and `cursor`; `format=csv` a file with every line. `lang` (`en` or `de`, else the first language of `Accept-Language`) is the language of `what`, `why`, `to`, `record` and of the words of the importer in `preview` and `parts`; `language` says which one it is. A language there is no report in answers in English. Values of the export stay as they are. After an import the lines say what really happened. `record` names what a line is about, `count` how many entries it stands for, `parts` the values behind it (`{ path, value }`, with `record` and `file` when they come from several; empty when `preview` shows all), at most 5000; `moreParts` says how many more there are. `assistant` limits it to one assistant's key."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The report
   *       400:
   *         description: "`VALIDATION_FAILED`: unknown format; `INVALID_CURSOR`"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `NOT_FOUND`"
   */
  app.get(route('/:switchOverId/report'), featureOn, contentAdminAuth, async (req, res) => {
    const { format = 'json', assistant: key, cursor } = req.query;
    if (!['json', 'csv'].includes(format)) throw invalid(['format'], 'Use csv or json');
    const run = await switchOverStore.get(req.params.switchOverId);
    if (key !== undefined) assistantOf(run, key);
    const { report } = await switchOverStore.content(run);
    const language = reportLanguage(req, report);
    const lines = report.filter(line => key === undefined || line.assistant === key);
    const page =
      format === 'json'
        ? pageOfList(lines, { limit: limitFrom(req.query.limit, REPORT_PAGE), cursor })
        : { items: lines };
    const items = page.items
      .map(line => lineIn(line, language))
      .map(line => ({
        assistantKey: line.assistant,
        assistant: line.assistantName,
        what: line.what,
        outcome: line.outcome,
        why: line.why,
        to: line.to,
        file: line.file,
        path: line.path,
        preview: line.preview,
        record: line.record || '',
        values: line.leaves,
        // A report from before these fields has none of them.
        count: line.count ?? 1,
        parts: line.parts ?? [],
        moreParts: line.moreParts ?? 0
      }));
    res.setHeader('Content-Language', language);
    res.vary('Accept-Language');
    if (format === 'json') {
      return res.json({ totals: run.totals, language, items, nextCursor: page.nextCursor });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="switch-over-${run.id}.csv"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // The byte order mark makes Excel read the file as UTF-8.
    res.send(
      `\uFEFF${buildCsv(
        REPORT_COLUMNS,
        items.map(item =>
          REPORT_COLUMNS.map(column => (column === 'parts' ? partsCell(item) : item[column]))
        ),
        // The values come from another product: no part of one may start a cell of its own.
        { quoteAll: true }
      )}`
    );
  });

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/_import:
   *   post:
   *     summary: Import assistants as apps
   *     description: "JSON `{ assistants: [key], language?, models?, credentials? }`. `credentials` maps a planned connection to `{ credential, host }`: a stored credential and the host the connection leads to (`integrations[].host` of the assistant). Runs in the background: for each assistant its connections, an admin project with its files and web pages, then the app, all but the project switched off. One that fails is taken back and does not stop the others; `leftovers` names what could not be removed yet. Connections are created only for a full administrator."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       202:
   *         description: The import, with `Location`
   *       400:
   *         description: "`VALIDATION_FAILED`: an unknown assistant, model or credential, a model that cannot run the app, or a `host` the connection does not lead to"
   *       403:
   *         description: "`FORBIDDEN`: `credentials` without being a full administrator"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: `details.reason` is `importActive` or `alreadyImported`"
   *       429:
   *         description: "`SWITCH_OVER_BUSY`; `Retry-After` is set"
   */
  app.post(route('/:switchOverId/_import'), featureOn, contentAdminAuth, async (req, res) => {
    req._auditLogged = true;
    const run = await switchOverStore.get(req.params.switchOverId);
    const body = importSchema.parse(req.body || {});
    const keys = [...new Set(body.assistants)];
    for (const [index, key] of keys.entries()) {
      if (!run.assistants.some(assistant => assistant.key === key)) {
        throw invalid(['assistants', index], `Unknown assistant "${key}"`);
      }
    }
    assertModels(body.models);
    const assistants = (await switchOverStore.content(run)).assistants.filter(({ key }) =>
      keys.includes(key)
    );
    assertModelsFit(req, assistants, body.models);
    assertCredentials(req.user, assistants, body.credentials);
    const present = run.assistants.filter(
      ({ key, imported }) => keys.includes(key) && imported && isInUse(imported.appId)
    );
    if (present.length > 0) {
      throw stateError('alreadyImported', 'Some of these assistants are imported already', {
        assistants: present.map(({ key }) => key)
      });
    }
    const job = await withRetryAfter(res, () =>
      switchOverJobs.start(
        {
          kind: 'import',
          switchOverId: run.id,
          product: run.product,
          language: body.language || run.language,
          models: body.models || {},
          credentials: body.credentials || {},
          progress: { done: 0, total: keys.length },
          parts: [],
          assistants: keys.map(key => ({
            key,
            state: 'waiting',
            appId: null,
            projectId: null,
            integrationIds: [],
            earlier: null,
            error: null,
            leftovers: []
          }))
        },
        importWork(run, req)
      )
    );
    audit(req, 'import', run, `Started the import of ${keys.length} assistants`, {
      importId: job.id,
      assistants: keys.length
    });
    sendWithLocation(
      res,
      202,
      `${BASE}/${segment(run.id)}/imports/${segment(job.id)}`,
      importView(job)
    );
  });

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/imports/{importId}:
   *   get:
   *     summary: Get an import
   *     description: State, progress, and what became of each assistant.
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The import
   *       404:
   *         description: "`SWITCH_OVER_JOB_NOT_FOUND`"
   */
  app.get(
    route('/:switchOverId/imports/:importId'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      res.json(importView(await findJob(req, 'import', 'importId')));
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/imports/{importId}/_cancel:
   *   post:
   *     summary: Cancel an import
   *     description: The assistant being imported is finished first; what was imported stays.
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The import
   *       404:
   *         description: "`SWITCH_OVER_JOB_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: it has ended"
   */
  app.post(
    route('/:switchOverId/imports/:importId/_cancel'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      res.json(importView(await switchOverJobs.cancel(await findJob(req, 'import', 'importId'))));
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/_compare:
   *   post:
   *     summary: Compare the answers of both sides
   *     description: "JSON `{ assistant, questions?: [{ question, oldAnswer?, variables? }], skipCompared?, modelId?, judgeModelId? }`. The imported app answers in the background as the caller; without `questions` those of the export, the first 100. `skipCompared: true` leaves out what the app answered in earlier comparisons. With `judgeModelId` a model compares the answers without knowing which is which."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       202:
   *         description: The comparison, with `Location`
   *       400:
   *         description: "`VALIDATION_FAILED`: an unknown assistant or model, a model that cannot run this app, or no questions"
   *       403:
   *         description: "`FORBIDDEN`: the caller's groups do not grant the app"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: `details.reason` is `notImported` or `allCompared`"
   *       429:
   *         description: "`SWITCH_OVER_BUSY`; `Retry-After` is set"
   */
  app.post(route('/:switchOverId/_compare'), featureOn, contentAdminAuth, async (req, res) => {
    req._auditLogged = true;
    const run = await switchOverStore.get(req.params.switchOverId);
    const body = compareSchema.parse(req.body || {});
    const assistant = run.assistants.find(({ key }) => key === body.assistant);
    if (!assistant) throw invalid(['assistant'], `Unknown assistant "${body.assistant}"`);
    assertMayUseModel(req, 'modelId');
    assertMayUseModel(req, 'judgeModelId');
    if (!assistant.imported || !isInUse(assistant.imported.appId)) {
      throw stateError('notImported', 'Import this assistant first');
    }
    const { appId } = assistant.imported;
    assertMayManageContent(req.user, 'apps', appId);
    const chosen = body.modelId && knownModel(body.modelId);
    const target = chosen && configCache.getAppForRequest(appId, req.user);
    if (target && !modelFitsApp(chosen, target)) {
      throw invalid(
        ['modelId'],
        `Model "${body.modelId}" cannot run this app: it lacks something the app needs, such as tools`
      );
    }
    const past = body.questions
      ? []
      : (await switchOverStore.content(run)).assistants.find(({ key }) => key === assistant.key)
          .pastAnswers;
    const { fields, texts } = newComparison({
      run,
      assistant,
      questions: questionsOf(
        body.questions,
        past,
        body.skipCompared ? await comparedQuestions(run, assistant) : undefined
      ),
      modelId: body.modelId,
      judgeModelId: body.judgeModelId
    });
    const job = await withRetryAfter(res, () =>
      switchOverJobs.start(fields, comparisonWork(run, texts, req.user), async created => {
        // Only one that is taken on may cost an old one.
        await makeRoomForComparison(run);
        await switchOverStore.putComparisonTexts(run, created.id, texts);
      })
    );
    audit(req, 'execute', run, `Started a comparison of ${texts.length} questions`, {
      comparisonId: job.id,
      questions: texts.length
    });
    sendWithLocation(
      res,
      202,
      `${BASE}/${segment(run.id)}/comparisons/${segment(job.id)}`,
      viewOf(job, texts)
    );
  });

  /** A comparison holds answers of its app: it is for those who may manage the app. */
  const findComparison = async req => {
    const job = await findJob(req, 'comparison', 'comparisonId');
    assertMayManageContent(req.user, 'apps', job.appId);
    return job;
  };
  /** With its texts, read after the job: a text is stored before the job says it is there. */
  const comparisonView = async (req, job) => {
    const run = await switchOverStore.get(req.params.switchOverId);
    return viewOf(job, await switchOverStore.comparisonTexts(run, job.id));
  };

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/comparisons:
   *   get:
   *     summary: List the comparisons of a switch-over
   *     description: "`{ items, nextCursor }`, newest first, with `limit` (default and at most 50) and `cursor`. Without questions and answers. Only those with apps the caller may manage. The newest 50 are kept."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The comparisons
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND`"
   */
  app.get(route('/:switchOverId/comparisons'), featureOn, contentAdminAuth, async (req, res) => {
    await switchOverJobs.recoverStale();
    const run = await switchOverStore.get(req.params.switchOverId);
    const comparisons = (await comparisonsOf(run)).filter(job =>
      mayManageContent(req.user, 'apps', job.appId)
    );
    const page = pageOfList(comparisons, {
      limit: limitFrom(req.query.limit, { fallback: 50, max: 50 }),
      cursor: req.query.cursor
    });
    res.json({ ...page, items: page.items.map(comparisonSummaryOf) });
  });

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/comparisons/{comparisonId}:
   *   get:
   *     summary: Get a comparison
   *     description: "A question with two answers that nobody rated yet is `blind`: it has `answers.A` and `answers.B`, and nothing that says which is which. `counted` is `false` for a question without two whole answers; `incomplete` (`time` or `length`) says why, once it is not blind any more. The old answers of questions that are not answered yet are left out while it runs."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The comparison
   *       403:
   *         description: "`FORBIDDEN`: the caller's groups do not grant the app"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `SWITCH_OVER_JOB_NOT_FOUND`"
   */
  app.get(
    route('/:switchOverId/comparisons/:comparisonId'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      res.json(await comparisonView(req, await findComparison(req)));
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/comparisons/{comparisonId}:
   *   delete:
   *     summary: Delete a comparison
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       204:
   *         description: Deleted
   *       403:
   *         description: "`FORBIDDEN`: the caller's groups do not grant the app"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `SWITCH_OVER_JOB_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: it is waiting or running"
   */
  app.delete(
    route('/:switchOverId/comparisons/:comparisonId'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      req._auditLogged = true;
      const run = await switchOverStore.get(req.params.switchOverId);
      const job = await findComparison(req);
      if (isActive(job)) throw stateError('jobActive', 'This comparison is running');
      await removeComparison(run, job);
      audit(req, 'delete', run, 'Deleted a comparison', { comparisonId: job.id });
      res.status(204).end();
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/comparisons/{comparisonId}/_cancel:
   *   post:
   *     summary: Cancel a comparison
   *     description: The question being answered is finished first; the answers so far stay.
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The comparison
   *       403:
   *         description: "`FORBIDDEN`: the caller's groups do not grant the app"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `SWITCH_OVER_JOB_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: it has ended"
   */
  app.post(
    route('/:switchOverId/comparisons/:comparisonId/_cancel'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      const job = await switchOverJobs.cancel(await findComparison(req));
      res.json(await comparisonView(req, job));
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/comparisons/{comparisonId}/_rate:
   *   post:
   *     summary: Rate two answers without knowing which is which
   *     description: "JSON `{ question: n, better: 'A' | 'B' | 'same' }`. The answer shows the sides of this question. A rating is final."
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The comparison
   *       400:
   *         description: "`VALIDATION_FAILED`"
   *       403:
   *         description: "`FORBIDDEN`: the caller's groups do not grant the app"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `SWITCH_OVER_JOB_NOT_FOUND`"
   *       409:
   *         description: "`SWITCH_OVER_STATE`: `details.reason` is `notRatable`, `rated` or `revealed`"
   */
  app.post(
    route('/:switchOverId/comparisons/:comparisonId/_rate'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      const job = await findComparison(req);
      res.json(await comparisonView(req, await rate(job, rateSchema.parse(req.body || {}))));
    }
  );

  /**
   * @swagger
   * /api/admin/switch-overs/{switchOverId}/comparisons/{comparisonId}/_reveal:
   *   post:
   *     summary: Show which answer is which
   *     description: For all questions. What nobody rated by then can no longer be rated.
   *     tags: [Admin - Switch-over]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The comparison
   *       403:
   *         description: "`FORBIDDEN`: the caller's groups do not grant the app"
   *       404:
   *         description: "`SWITCH_OVER_NOT_FOUND` or `SWITCH_OVER_JOB_NOT_FOUND`"
   */
  app.post(
    route('/:switchOverId/comparisons/:comparisonId/_reveal'),
    featureOn,
    contentAdminAuth,
    async (req, res) => {
      res.json(await comparisonView(req, await reveal(await findComparison(req))));
    }
  );
}

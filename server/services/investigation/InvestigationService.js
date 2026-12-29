// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Cases: their documents, the run that reads them, the review of the result and its export. A
 * case belongs to one person; for everybody else it does not exist.
 *
 * @module services/investigation/InvestigationService
 */
import { randomUUID } from 'node:crypto';
import configCache from '../../configCache.js';
import { canSearchWith, runsOutsideOrganisation } from '../../../shared/redaction/modelHosting.js';
import { canUserAccessResource } from '../../utils/authorization.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { renderInWorker } from '../documents/renderService.js';
import { personPrincipalRefOf } from '../run/jobs/JobStore.js';
import { formatOf, readCaseFile } from './caseDocuments.js';
import { reportFileName, reportSpec } from './exportReport.js';
import { importFromIFinder } from './ifinderImport.js';
import { CASE_FILES, getInvestigationRepository } from './InvestigationRepository.js';
import {
  INVESTIGATION_JOB_KIND,
  INVESTIGATION_LIMITS,
  INVESTIGATION_POOL,
  INVESTIGATION_SOURCE,
  investigationSettings,
  isActiveInvestigation
} from './investigationSettings.js';
import { newLoadBudget, readLoadFile } from './loadFile.js';
import { newReviewFile, recordReview } from './review.js';

/** How often an export reads the case again when it changes at the same time. */
const EXPORT_READS = 3;

const notFound = () => new ServiceError('INVESTIGATION_NOT_FOUND', 'There is no such case');
const running = () =>
  new ServiceError('INVESTIGATION_RUNNING', 'This case is being worked through. Stop it first.');
const limitReached = (message, details) =>
  new ServiceError('INVESTIGATION_LIMIT_REACHED', message, { details });

function assertDocuments({ documentCount }) {
  if (!documentCount) {
    throw new ServiceError('INVESTIGATION_NO_DOCUMENTS', 'Add documents to the case first');
  }
}

function assertIdle({ status }) {
  if (isActiveInvestigation(status)) throw running();
}

/** Throws when the documents do not fit into the case. */
function assertRoom(record, added) {
  assertIdle(record);
  const { documents, pages } = INVESTIGATION_LIMITS;
  if (record.documentCount + added.length > documents) {
    throw limitReached(`A case holds ${documents} documents at most`, {
      max: documents,
      isFull: record.documentCount >= documents
    });
  }
  const pageCount = added.reduce((sum, document) => sum + document.pages.length, 0);
  if (record.pageCount + pageCount > pages) {
    throw limitReached(`A case holds ${pages} pages at most`, {
      max: pages,
      isFull: record.pageCount >= pages
    });
  }
}

export class InvestigationService {
  /** @param {Object} [deps] - For tests. */
  constructor({ repository, executor, llmClient, readContext = {}, ifinder = {} } = {}) {
    this.deps = { repository, executor, llmClient, readContext, ifinder };
  }

  get repository() {
    return this.deps.repository || getInvestigationRepository();
  }

  async _executor() {
    return this.deps.executor || (await import('../run/jobs/RunExecutor.js')).getRunExecutor();
  }

  async _llmClient() {
    return this.deps.llmClient || (await import('../loop/LLMClient.js')).default;
  }

  /** The case, for its owner. Everybody else gets the same answer as for an unknown id. */
  async get(user, id) {
    const record = await this.repository.get(id);
    if (record?.ownerId !== String(user.id)) throw notFound();
    return record;
  }

  list(user) {
    return this.repository.list(String(user.id));
  }

  async create(user, info) {
    const { casesPerUser } = INVESTIGATION_LIMITS;
    return this.repository.create(String(user.id), info, ({ length }) => {
      if (length >= casesPerUser) {
        throw limitReached(`You can keep ${casesPerUser} cases at most`, { max: casesPerUser });
      }
    });
  }

  /** Change title, reference or language. */
  async change(user, id, info) {
    await this.get(user, id);
    return this._updated(id, record => {
      assertIdle(record);
      return info;
    });
  }

  async _updated(id, change) {
    const record = await this.repository.update(id, change);
    if (!record) throw notFound();
    return record;
  }

  async remove(user, id) {
    await this.stop(user, id);
    await this.repository.remove(id);
  }

  // ── Documents ────────────────────────────────────────────────────────────

  /**
   * Read files and add them. One that cannot be read does not cost the others.
   *
   * @param {Object} user
   * @param {string} id
   * @param {Array<{ name: string, data: Buffer }>} files
   * @returns {Promise<{ items: Object[], skipped: Array<{ name: string, code: string }> }>}
   * @throws {ServiceError} When not a single document could be added.
   */
  async addFiles(user, id, files) {
    const record = await this.get(user, id);
    assertRoom(record, []);
    const context = { user, ...this.deps.readContext };
    const documents = [];
    const skipped = [];
    const budget = newLoadBudget();
    let firstError = null;
    for (const file of files) {
      try {
        if (formatOf(file.name) === 'zip') {
          const maxDocuments =
            INVESTIGATION_LIMITS.documents - record.documentCount - documents.length;
          const read = await readLoadFile(file.data, context, { maxDocuments, budget });
          documents.push(...read.documents);
          skipped.push(...read.skipped);
        } else documents.push(await readCaseFile(file, context));
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
        firstError ??= error;
        skipped.push({ name: file.name, code: error.code });
      }
    }
    if (!documents.length && firstError) throw firstError;
    return { items: await this._add(id, documents), skipped };
  }

  /** Add documents from iFinder, read with the person's own rights. */
  async importDocuments(user, id, request) {
    const record = await this.get(user, id);
    assertRoom(record, []);
    const known = new Set(
      (await this.repository.listDocuments(record))
        .filter(({ origin }) => origin?.type === 'ifinder')
        .map(({ origin }) => origin.id)
    );
    const { documents, skipped } = await importFromIFinder(user, request, {
      known,
      ...this.deps.ifinder
    });
    return { items: await this._add(id, documents), skipped };
  }

  async _add(id, documents) {
    if (!documents.length) return [];
    const entries = await this.repository.addDocuments(id, documents, assertRoom);
    if (!entries) throw notFound();
    return entries;
  }

  /** The case with the list of its documents; {@link pages} reads the text of one. */
  async documents(user, id) {
    const record = await this.get(user, id);
    return { record, documents: await this.repository.listDocuments(record) };
  }

  pages(record, document) {
    return this.repository.readPages(record, document);
  }

  async removeDocument(user, id, docId) {
    await this.get(user, id);
    const removed = await this.repository.removeDocument(id, docId, assertIdle);
    if (removed === null) throw notFound();
    if (!removed) {
      throw new ServiceError('INVESTIGATION_DOCUMENT_NOT_FOUND', 'There is no such document');
    }
  }

  // ── The run ──────────────────────────────────────────────────────────────

  /** The model a person asked for, when they and this installation allow it for cases. */
  async _modelFor(user, modelId) {
    const llmClient = await this._llmClient();
    const model = llmClient.resolveModel({
      modelId,
      requireTextCapable: true,
      fallbackToDefault: false
    });
    if (!model || !canSearchWith(model) || !canUserAccessResource(user, 'models', model.id)) {
      throw new ServiceError(
        'INVESTIGATION_MODEL_UNAVAILABLE',
        'This model cannot be used for a case. It needs to answer in a fixed form.'
      );
    }
    const { allowCloudModels } = investigationSettings(configCache.getPlatform?.());
    if (!allowCloudModels && runsOutsideOrganisation(model)) {
      throw new ServiceError(
        'INVESTIGATION_CLOUD_MODEL_REFUSED',
        'This model runs outside the organisation. Cases are only read by models of your own.'
      );
    }
    return model;
  }

  /** Read the case with a model. */
  async run(user, id, { modelId }) {
    const before = await this.get(user, id);
    assertIdle(before);
    assertDocuments(before);
    const model = await this._modelFor(user, modelId);
    const jobRunId = `investigation-${randomUUID()}`;
    const record = await this._updated(id, current => {
      assertIdle(current);
      assertDocuments(current);
      return {
        status: 'queued',
        step: null,
        progress: null,
        error: null,
        startedAt: null,
        jobRunId,
        modelId: model.id
      };
    });
    try {
      const executor = await this._executor();
      await executor.submit({
        runId: jobRunId,
        kind: INVESTIGATION_JOB_KIND,
        origin: 'person',
        recipe: { source: INVESTIGATION_SOURCE, investigationId: id, modelId: model.id },
        principalRef: personPrincipalRefOf(user),
        principal: user,
        pool: INVESTIGATION_POOL,
        resumable: true
      });
    } catch (error) {
      const { status, error: previousError = null } = before;
      await this.repository.update(id, current =>
        current.jobRunId === jobRunId ? { status, error: previousError } : null
      );
      throw error;
    }
    return record;
  }

  /** Stop the run. A result of an earlier run stays. */
  async stop(user, id) {
    const record = await this.get(user, id);
    if (!isActiveInvestigation(record.status)) return record;
    await (await this._executor()).cancel(record.jobRunId, { by: 'owner' });
    // A queued job ends without its host. For a running one the host writes the same.
    const stopped = await this.repository.update(id, current =>
      current.jobRunId === record.jobRunId && isActiveInvestigation(current.status)
        ? { status: 'cancelled', step: null, error: { code: 'CANCELLED' } }
        : null
    );
    return stopped || this.get(user, id);
  }

  // ── The result and its review ────────────────────────────────────────────

  async result(user, id) {
    const record = await this.get(user, id);
    const result = await this.repository.readFile(record, CASE_FILES.result);
    if (!result) throw new ServiceError('INVESTIGATION_NOT_READY', 'The case has no result yet');
    return { record, result };
  }

  async review(user, id) {
    const { record } = await this.result(user, id);
    return (await this.repository.readFile(record, CASE_FILES.review)) || newReviewFile();
  }

  /**
   * Store the whole review.
   *
   * @param {Object} user
   * @param {string} id
   * @param {{ revision: number, review: Object }} request - `revision` is the one the review was
   *   made from.
   * @throws {ServiceError} `INVESTIGATION_REVIEW_CONFLICT` when there is a newer one.
   */
  async saveReview(user, id, { revision, review }) {
    await this.result(user, id);
    let next;
    await this._updated(id, async record => {
      const [stored, result] = await Promise.all([
        this.repository.readFile(record, CASE_FILES.review),
        this.repository.readFile(record, CASE_FILES.result)
      ]);
      const current = stored || newReviewFile();
      if (current.revision !== revision) {
        throw new ServiceError(
          'INVESTIGATION_REVIEW_CONFLICT',
          'The review was changed meanwhile. Load it again.',
          { details: { revision: current.revision } }
        );
      }
      next = recordReview(current, review, {
        by: { id: String(user.id), name: user.name || user.username || String(user.id) },
        at: new Date().toISOString(),
        result
      });
      return { files: { [CASE_FILES.review]: next } };
    });
    return next;
  }

  /** The result, the documents and the review as they belong together. */
  async _readForExport(user, id) {
    for (let attempt = 0; attempt < EXPORT_READS; attempt += 1) {
      const { record, result } = await this.result(user, id);
      const [documents, stored] = await Promise.all([
        this.repository.listDocuments(record),
        this.repository.readFile(record, CASE_FILES.review)
      ]);
      // A run that ended or a review saved meanwhile replaced one of them: read them again.
      const { files } = await this.get(user, id);
      if (
        Object.values(CASE_FILES).every(
          name => files[name]?.version === record.files[name]?.version
        )
      ) {
        return { record, result, documents, stored };
      }
    }
    throw new ServiceError('INVESTIGATION_REVIEW_CONFLICT', 'The case was changed meanwhile');
  }

  /** @returns {Promise<{ name: string, data: Buffer }>} The report as a Word file. */
  async export(user, id) {
    const { record, result, documents, stored } = await this._readForExport(user, id);
    const spec = reportSpec({
      caseInfo: record,
      documents,
      result,
      stored: stored || newReviewFile(),
      isOutdated: isResultOutdated(record)
    });
    const { buffer } = await renderInWorker('docx', { spec, assets: {} });
    return { name: reportFileName(record), data: buffer };
  }
}

/** Whether documents were added or removed since the result was made. */
export const isResultOutdated = record =>
  Boolean(record.files.result) && record.resultRevision !== record.documentsRevision;

let service = null;

export function getInvestigationService() {
  service ??= new InvestigationService();
  return service;
}

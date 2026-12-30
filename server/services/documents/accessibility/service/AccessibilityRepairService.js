// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairing PDFs so that screen readers can follow them, for everybody who can
 * start it: one file, a few, or archives with thousands. The app and other
 * programs use the same API and get the same job.
 *
 * @module services/documents/accessibility/service/AccessibilityRepairService
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import configCache from '../../../../configCache.js';
import {
  isActiveRepair,
  isRepaired,
  LANGUAGE_TAG
} from '../../../../../shared/pdfAccessibility/repair.js';
import { recordCorrectedPage } from '../../../../telemetry/metrics.js';
import logger from '../../../../utils/logger.js';
import {
  limitFrom,
  nextOffsetCursor,
  offsetFromCursor,
  pageOfList
} from '../../../../utils/pagination.js';
import { ServiceError } from '../../../../utils/ServiceError.js';
import { personPrincipalRefOf } from '../../../run/jobs/JobStore.js';
import {
  FILE_CONTENTS,
  getAccessibilityRepairRepository
} from './AccessibilityRepairRepository.js';
import { correctPage, pageViewOf } from './pageBlocks.js';
import { FileFailure } from './repairInWorker.js';
import { repairJobSpec } from './repairJob.js';
import { repairOneFile, statusFieldsOf } from './repairOneFile.js';
import { reportOf } from './repairReport.js';
import { MAX_REPAIRS_PER_USER, repairSettings } from './repairSettings.js';
import { openUpload } from './uploadedFiles.js';

/** How often a file is written again when somebody keeps changing it meanwhile. */
const MOST_BUILDS = 5;
/** A file that could not be written again is not tried at every download. */
const RETRY_MS = 60 * 60_000;
const MAX_NAME = 200;
/** What became of a correction that was not saved, for the metric. */
const CORRECTION_ENDS = { REPAIR_CORRECTION_REFUSED: 'refused', ETAG_MISMATCH: 'outdated' };

const notFound = () => new ServiceError('REPAIR_NOT_FOUND', 'There is no such repair');
const fileNotFound = () => new ServiceError('REPAIR_FILE_NOT_FOUND', 'There is no such file');

/** `Notice.pdf` is handed back as `Notice.repaired.pdf`: it must not take the place of the original. */
export function resultNameOf({ path: filePath }) {
  const { name, ext } = path.posix.parse(filePath);
  return `${name}.repaired${ext}`;
}

export class AccessibilityRepairService {
  /** @param {Object} [deps] - For tests. */
  constructor({ repository, executor, repair, check } = {}) {
    this.deps = { repository, executor, repair, check };
  }

  get repository() {
    return this.deps.repository || getAccessibilityRepairRepository();
  }

  get settings() {
    return repairSettings(configCache.getPlatform());
  }

  async _executor() {
    return (
      this.deps.executor || (await import('../../../run/jobs/RunExecutor.js')).getRunExecutor()
    );
  }

  /** The repair, for its owner. Everybody else gets the same answer as for an unknown id. */
  async get(user, id) {
    const record = await this.repository.get(id);
    if (record?.ownerId !== String(user.id)) throw notFound();
    return record;
  }

  list(user) {
    return this.repository.list(String(user.id));
  }

  /**
   * Keep the files of an upload and queue their repair.
   *
   * @param {Object} user
   * @param {Object} params
   * @param {Array<{ path: string, originalname: string, size: number }>} params.uploads - On disk;
   *   the caller removes them.
   * @param {Object|null} [params.app] - The app it is started from.
   * @param {string|null} [params.language] - Of the files; without it each file is looked at.
   * @param {boolean} [params.describePictures] - By a model, when there is one that reads images.
   * @param {boolean} [params.reviewPages] - A second look at each page, by the same model. Who wants
   *   no model to see the pictures has to ask for it.
   * @returns {Promise<Object>} The repair, `queued`.
   */
  async create(
    user,
    {
      uploads,
      app = null,
      language = null,
      describePictures = true,
      reviewPages = describePictures
    }
  ) {
    if (!Array.isArray(uploads) || !uploads.length) {
      throw new ServiceError('BAD_REQUEST', 'Send at least one file');
    }
    if (language && !LANGUAGE_TAG.test(language)) {
      throw new ServiceError('BAD_REQUEST', 'Use a language code such as "de" or "en-GB"');
    }
    const { files, close } = await openUpload(uploads, this.settings);
    let record;
    try {
      record = await this.repository.create(
        String(user.id),
        {
          name: (uploads[0].originalname || 'document.pdf').slice(0, MAX_NAME),
          uploads: uploads.length,
          appId: app?.id ?? null,
          language,
          describePictures,
          reviewPages,
          preferredModel: app?.preferredModel ?? null,
          status: 'queued'
        },
        files(),
        { most: MAX_REPAIRS_PER_USER }
      );
    } finally {
      close();
    }
    if (!record) {
      throw new ServiceError('REPAIR_LIMIT_REACHED', 'Too many repairs are kept', {
        details: { max: MAX_REPAIRS_PER_USER }
      });
    }
    try {
      return await this._submit(user, record, () => true);
    } catch (error) {
      await this.repository.remove(record.id);
      throw error;
    }
  }

  async _submit(user, before, canStart) {
    const jobRunId = `accessibility-${randomUUID()}`;
    const record = await this.repository.update(before.id, current =>
      canStart(current)
        ? { status: 'queued', error: null, current: [], effort: null, jobRunId }
        : null
    );
    if (!record) {
      throw new ServiceError(
        'REPAIR_ALREADY_STARTED',
        'This repair is running or finished already'
      );
    }
    try {
      await (
        await this._executor()
      ).submit(
        repairJobSpec(before, {
          runId: jobRunId,
          principal: user,
          principalRef: personPrincipalRefOf(user)
        })
      );
    } catch (error) {
      const { status, error: previousError } = before;
      await this.repository.update(before.id, () => ({ status, error: previousError ?? null }));
      throw error;
    }
    return record;
  }

  /** Go on with the files that wait, and try those again that failed. */
  async resume(user, id) {
    const record = await this.get(user, id);
    const isOpen = ({ status, counts }) =>
      !isActiveRepair(status) && counts.waiting + counts.running + counts.failed > 0;
    if (isOpen(record)) {
      for (const file of await this.repository.files(id)) {
        if (file.status !== 'failed') continue;
        await this.repository.updateFile(id, file.id, () => ({
          status: 'waiting',
          reason: null,
          attempts: 0
        }));
      }
    }
    return this._submit(user, record, isOpen);
  }

  /** Stop the job. What is repaired is kept, and the person can go on later. */
  async cancel(user, id) {
    const record = await this.get(user, id);
    if (!isActiveRepair(record.status)) return record;
    await (await this._executor()).cancel(record.jobRunId, { by: 'owner' });
    // A queued job ends without its host. For a running one the host writes the same.
    const cancelled = await this.repository.update(id, current =>
      current.jobRunId === record.jobRunId && isActiveRepair(current.status)
        ? { status: 'cancelled', current: [], error: { code: 'CANCELLED' } }
        : null
    );
    return cancelled || this.get(user, id);
  }

  async remove(user, id) {
    await this.cancel(user, id);
    await this.repository.remove(id);
  }

  /**
   * The files of a repair in their order.
   *
   * @returns {Promise<{ items: Object[], nextCursor: string|null }>}
   */
  async files(user, id, { status, limit: wanted, cursor } = {}) {
    const { counts } = await this.get(user, id);
    const limit = limitFrom(wanted, { fallback: 50, max: 200 });
    if (status) {
      const files = (await this.repository.files(id)).filter(file => file.status === status);
      return pageOfList(files, { limit, cursor });
    }
    const offset = offsetFromCursor(cursor);
    return {
      items: await this.repository.filesFrom(id, offset, Math.min(limit, counts.files - offset)),
      nextCursor: nextOffsetCursor({ offset, limit, total: counts.files })
    };
  }

  async file(user, id, fileId) {
    await this.get(user, id);
    const file = await this.repository.getFile(id, fileId);
    if (!file) throw fileNotFound();
    return file;
  }

  /** What was found out about a repaired file: its plan, its pictures and its report. */
  async content(user, id, fileId) {
    const file = await this.file(user, id, fileId);
    if (!isRepaired(file.status)) {
      throw new ServiceError('REPAIR_FILE_NOT_READY', 'There is no repaired copy of this file');
    }
    const content = await this.repository.readJson(id, fileId, FILE_CONTENTS.plan);
    if (!content) throw fileNotFound();
    return { file, content };
  }

  /**
   * Change what a person knows better, or mark pages as looked at. The file is
   * written again from its original when it is needed ({@link ensureBuilt}).
   *
   * @param {Object} user
   * @param {string} id
   * @param {string} fileId
   * @param {Object} change
   * @param {string} [change.title]
   * @param {string} [change.language]
   * @param {Array<{ id: number, alt?: string, isDecorative?: boolean }>} [change.pictures]
   * @param {number[]} [change.checkedPages] - All of them; replaces the pages named before.
   * @returns {Promise<Object>} The file.
   */
  async edit(user, id, fileId, { title, language, pictures = [], checkedPages }) {
    const { content: known } = await this.content(user, id, fileId);
    const figures = new Set();
    const collect = nodes =>
      nodes.forEach(node => {
        if (node.role === 'Figure') figures.add(node.id);
        if (node.children) collect(node.children);
      });
    collect(known.plan.children);
    if (pictures.some(picture => !figures.has(picture.id))) {
      throw new ServiceError('BAD_REQUEST', 'The file has no such picture');
    }
    const isWrittenAgain =
      title !== undefined || language !== undefined || Boolean(pictures.length);
    const contents = {};
    const updated = await this.repository.updateFile(
      id,
      fileId,
      async file => {
        const content = await this.repository.readJson(id, fileId, FILE_CONTENTS.plan);
        if (!content) return null;
        const words = new Map(content.descriptions);
        for (const { id: figure, alt = '', isDecorative = false } of pictures) {
          words.set(
            figure,
            isDecorative
              ? { decorative: true, by: 'person' }
              : { alt: alt.trim(), confidence: 1, by: 'person' }
          );
        }
        const next = {
          ...content,
          descriptions: [...words],
          ...(title !== undefined ? { title } : {}),
          ...(language !== undefined ? { language } : {}),
          ...(checkedPages ? { checkedPages: [...new Set(checkedPages)] } : {})
        };
        contents[FILE_CONTENTS.plan] = next;
        return {
          ...statusFieldsOf(next, next.report.check),
          ...(isWrittenAgain ? { revision: file.revision + 1 } : {})
        };
      },
      contents
    );
    if (!updated) throw fileNotFound();
    return updated;
  }

  /** What a person can correct on a page, and the version of the plan it belongs to. */
  async _blocksOf(id, fileId, page, { structureVersion = 0 }) {
    const kept = await this.repository.readJson(id, fileId, FILE_CONTENTS.blocks);
    // The last changes could not be written: nobody knows the blocks of the plan as it is now.
    if (kept?.version !== structureVersion) {
      throw new ServiceError('REPAIR_PAGE_NOT_READY', 'The copy has not caught up yet');
    }
    const blocks = kept.pages[page - 1];
    if (!blocks) throw new ServiceError('REPAIR_PAGE_NOT_FOUND', 'The file has no such page');
    return blocks;
  }

  /**
   * How a page is read, block by block, for somebody who wants to correct it.
   *
   * @param {number} page - From 1.
   * @returns {Promise<{ version: number, view: Object }>} `version`: for {@link correct}.
   */
  async page(user, id, fileId, page) {
    await this.ensureBuilt(user, id, fileId);
    const { content } = await this.content(user, id, fileId);
    const blocks = await this._blocksOf(id, fileId, page, content);
    return { version: content.structureVersion || 0, view: pageViewOf(blocks, content) };
  }

  /**
   * Correct how a page is read: all steps, or none. The page leaves the list of
   * those to look at, and the copy is written again ({@link ensureBuilt}).
   *
   * @param {Object} user
   * @param {string} id
   * @param {string} fileId
   * @param {number} page - From 1.
   * @param {Object} correction - `{ order, roles?, join?, tables? }`, see `pageBlocks.js`.
   * @param {string[]} versions - Of the page the person has seen.
   * @returns {Promise<Object>} The file.
   */
  async correct(user, id, fileId, page, correction, versions) {
    await this.content(user, id, fileId);
    const contents = {};
    try {
      const updated = await this.repository.updateFile(
        id,
        fileId,
        async file => {
          const content = await this.repository.readJson(id, fileId, FILE_CONTENTS.plan);
          if (!content) return null;
          if (!versions.includes(String(content.structureVersion || 0))) {
            throw new ServiceError('ETAG_MISMATCH', 'The file was corrected meanwhile');
          }
          const blocks = await this._blocksOf(id, fileId, page, content);
          const { refused, content: next } = correctPage(content, blocks, correction);
          if (refused.length) {
            throw new ServiceError('REPAIR_CORRECTION_REFUSED', 'This correction is not possible', {
              details: { reasons: [...new Set(refused)] }
            });
          }
          contents[FILE_CONTENTS.plan] = next;
          return { ...statusFieldsOf(next, next.report.check), revision: file.revision + 1 };
        },
        contents
      );
      if (!updated) throw fileNotFound();
      recordCorrectedPage('saved');
      return updated;
    } catch (error) {
      recordCorrectedPage(CORRECTION_ENDS[error?.code] || 'failed');
      throw error;
    }
  }

  /**
   * Write the file again when something in it was changed since.
   *
   * @returns {Promise<Object>} The file. Its `builtRevision` stays behind when it could not be
   *   written again: the copy from before is still there.
   */
  async ensureBuilt(user, id, fileId) {
    const isCurrent = ({ status, builtRevision, revision, failedBuild }) =>
      !isRepaired(status) ||
      builtRevision === revision ||
      (failedBuild?.revision === revision && Date.now() - failedBuild.at < RETRY_MS);
    const before = await this.file(user, id, fileId);
    if (isCurrent(before)) return before;
    return this.repository.withBuild(id, fileId, async () => {
      let file = await this.file(user, id, fileId);
      for (let build = 0; build < MOST_BUILDS && !isCurrent(file); build += 1) {
        await this._build(file);
        file = await this.file(user, id, fileId);
      }
      return file;
    });
  }

  async _build({ repairId: id, id: fileId, ownerId, path: filePath, revision }) {
    const content = await this.repository.readJson(id, fileId, FILE_CONTENTS.plan);
    if (!content) throw fileNotFound();
    const made = await repairOneFile(
      async () => {
        const original = await this.repository.read(id, fileId, FILE_CONTENTS.original);
        if (!original) throw new FileFailure('damaged');
        return original;
      },
      {
        fileName: path.posix.basename(filePath),
        content,
        settings: this.settings,
        share: { of: `build:${ownerId}`, most: 1 }
      },
      this.deps
    ).catch(error => {
      if (!(error instanceof FileFailure)) throw error;
      logger.warn('A repaired PDF could not be written again', {
        component: 'PdfAccessibility',
        repairId: id,
        fileId,
        error: error.code,
        cause: error.cause?.name
      });
      return {};
    });
    if (!made.result) {
      await this.repository.updateFile(id, fileId, () => ({
        failedBuild: { revision, at: Date.now() }
      }));
      return;
    }
    const contents = {};
    await this.repository.updateFile(
      id,
      fileId,
      async file => {
        // Changed meanwhile: what was written shows the words of before.
        if (file.revision !== revision) return null;
        const now = await this.repository.readJson(id, fileId, FILE_CONTENTS.plan);
        const next = { ...made.content, checkedPages: now.checkedPages };
        contents[FILE_CONTENTS.plan] = next;
        contents[FILE_CONTENTS.result] = made.result;
        contents[FILE_CONTENTS.reading] = made.reading;
        contents[FILE_CONTENTS.blocks] = made.blocks;
        return {
          ...made.fields,
          ...statusFieldsOf(next, next.report.check),
          builtRevision: revision,
          failedBuild: null
        };
      },
      contents
    );
  }

  /** What a screen reader says of the repaired copy, `page` from 1 or the whole file. */
  async readingList(user, id, fileId, page) {
    const file = await this.ensureBuilt(user, id, fileId);
    if (!isRepaired(file.status)) {
      throw new ServiceError('REPAIR_FILE_NOT_READY', 'There is no repaired copy of this file');
    }
    const reading = (await this.repository.readJson(id, fileId, FILE_CONTENTS.reading)) || [];
    return reading
      .map(({ page: index, ...entry }) => ({ ...entry, page: index + 1 }))
      .filter(entry => !page || entry.page === page);
  }

  /**
   * The repaired copy. When the last changes could not be written, the copy from before them.
   *
   * @returns {Promise<{ name: string, data: Buffer }>}
   */
  async result(user, id, fileId) {
    const file = await this.ensureBuilt(user, id, fileId);
    if (!isRepaired(file.status)) {
      throw new ServiceError('REPAIR_FILE_NOT_READY', 'There is no repaired copy of this file');
    }
    const data = await this.repository.read(id, fileId, FILE_CONTENTS.result);
    if (!data) throw fileNotFound();
    return { name: resultNameOf(file), data };
  }

  /** @returns {Promise<{ name: string, data: Buffer }>} */
  async original(user, id, fileId) {
    const file = await this.file(user, id, fileId);
    const data = await this.repository.read(id, fileId, FILE_CONTENTS.original);
    if (!data) throw fileNotFound();
    return { name: path.posix.basename(file.path), data };
  }

  /** @param {Set<string>} [originals] - See `archive`. */
  async report(user, id, originals) {
    const record = await this.get(user, id);
    const files = await this.repository.files(id);
    return reportOf(
      record,
      files,
      fileId => this.repository.readJson(id, fileId, FILE_CONTENTS.plan),
      originals
    );
  }

  /**
   * Every file at its old place: repaired where that worked, as it came where
   * not. One at a time, so the archive is never whole in memory. No file can
   * stop the others: one that cannot be written again goes as it was before.
   *
   * @param {Object} user
   * @param {string} id
   * @param {Set<string>} [originals] - Gets the ids of repaired files that have no copy after
   *   all, for the report.
   * @yields {{ path: string, data: Buffer }}
   */
  async *archive(user, id, originals = new Set()) {
    const record = await this.get(user, id);
    for (const { id: fileId } of await this.repository.files(record.id)) {
      await this.ensureBuilt(user, id, fileId).catch(error =>
        logger.warn('A repaired PDF goes into the archive as it was before the last changes', {
          component: 'PdfAccessibility',
          repairId: id,
          fileId,
          error: error?.code || error?.name
        })
      );
      const file = await this.file(user, id, fileId);
      const copy =
        isRepaired(file.status) && (await this.repository.read(id, fileId, FILE_CONTENTS.result));
      if (isRepaired(file.status) && !copy) originals.add(fileId);
      const data = copy || (await this.repository.read(id, fileId, FILE_CONTENTS.original));
      if (data) yield { path: file.path, data };
    }
  }
}

let service = null;

export function getAccessibilityRepairService() {
  service ??= new AccessibilityRepairService();
  return service;
}

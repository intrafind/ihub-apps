// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background job of a repair: one file after the other, each saved as soon
 * as it is done. A restart goes on with the first file that is not finished,
 * and no file can stop those after it.
 *
 * No name and no text of a file reaches the log, a metric or a span.
 *
 * @module services/documents/accessibility/service/repairJob
 */
import path from 'node:path';
import configCache from '../../../../configCache.js';
import { isActiveRepair } from '../../../../../shared/pdfAccessibility/repair.js';
import {
  recordAccessibilityRepair,
  recordRepairedFile,
  recordScannedPages
} from '../../../../telemetry/metrics.js';
import { withSpan } from '../../../../telemetry/spans.js';
import logger from '../../../../utils/logger.js';
import { currentHold, isLeaseLost } from '../../../run/jobs/fencing.js';
import { releasesRun } from '../../../run/jobs/abortCodes.js';
import {
  countsOf,
  FILE_CONTENTS,
  getAccessibilityRepairRepository
} from './AccessibilityRepairRepository.js';
import { createPictureDescriber, pictureModelFor } from './describePictures.js';
import { FileFailure } from './repairInWorker.js';
import { repairOneFile } from './repairOneFile.js';
import { repairSettings } from './repairSettings.js';

const COMPONENT = 'PdfAccessibility';
/** How often the page learns at which page of a file the job is. */
const PROGRESS_MS = 1500;
/** A file that was begun this often and never ended took the server down with it. */
const MOST_ATTEMPTS = 2;

/** The repair was deleted, or started again by another job. */
class RepairGone extends Error {
  constructor() {
    super('The repair is gone');
    this.name = 'RepairGone';
    this.code = 'REPAIR_NOT_FOUND';
  }
}

async function describerOf(record, { llmClient, user, settings, signal }) {
  if (!record.describePictures) return undefined;
  const client = llmClient || (await import('../../../loop/LLMClient.js')).default;
  const model = pictureModelFor(user, {
    llmClient: client,
    wantedIds: [record.preferredModel, settings.modelId]
  });
  return (
    model && createPictureDescriber({ llmClient: client, model, user, appId: record.appId, signal })
  );
}

/** Repair every file that waits. */
async function repairFiles(record, { repository, llmClient, user, settings, signal, deps }) {
  const { id, jobRunId } = record;
  const isMine = current => current.jobRunId === jobRunId;
  const saved = result => {
    if (!result) throw new RepairGone();
    return result;
  };
  let files;
  // Counted again: a process that ended may have stopped between a file and its count.
  saved(
    await repository.update(id, async current => {
      if (!isMine(current)) return null;
      files = await repository.files(id);
      return {
        status: 'running',
        startedAt: current.startedAt || new Date().toISOString(),
        counts: countsOf(files),
        current: []
      };
    })
  );
  const describe = await describerOf(record, { llmClient, user, settings, signal });

  /** Where each thread is: `{ id, path, step, page, pages }`. */
  const places = new Map();
  let shownAt = 0;
  let showing = Promise.resolve();
  const show = () => {
    if (Date.now() - shownAt < PROGRESS_MS) return;
    shownAt = Date.now();
    showing = repository
      .update(id, current => (isMine(current) ? { current: [...places.values()] } : null))
      .catch(() => {});
  };

  async function repairFile(file) {
    const attempts = (file.attempts || 0) + 1;
    const start =
      attempts > MOST_ATTEMPTS
        ? { status: 'failed', reason: 'crashed' }
        : { status: 'running', attempts };
    saved(
      await repository.updateFile(id, file.id, (_, current) => (isMine(current) ? start : null))
    );
    if (start.status === 'failed') return;
    places.set(file.id, { id: file.id, path: file.path, step: 'read', page: 0, pages: 0 });
    show();
    let made;
    try {
      const original = await repository.read(id, file.id, FILE_CONTENTS.original);
      if (!original) throw new FileFailure('damaged');
      made = await repairOneFile(
        original,
        {
          fileName: path.posix.basename(file.path),
          language: record.language,
          settings,
          describe,
          signal,
          onProgress: ({ step, page, total }) => {
            const place = places.get(file.id);
            if (!place) return;
            place.step = step;
            if (page) Object.assign(place, { page, pages: total });
            show();
          }
        },
        deps
      );
    } catch (error) {
      if (signal.aborted) {
        // Stopped from outside: that says nothing about the file.
        await repository
          .updateFile(id, file.id, (_, current) =>
            isMine(current) ? { status: 'waiting', attempts: attempts - 1 } : null
          )
          .catch(() => {});
      }
      if (!(error instanceof FileFailure)) throw error;
      logger.warn('A PDF could not be repaired', {
        component: COMPONENT,
        repairId: id,
        fileId: file.id,
        error: error.code,
        cause: error.cause?.name
      });
      made = { fields: { status: 'failed', reason: error.code, pagesToCheck: 0 } };
    } finally {
      places.delete(file.id);
    }
    signal.throwIfAborted();
    await currentHold()?.check('step');
    saved(
      await repository.updateFile(
        id,
        file.id,
        (_, current) =>
          isMine(current) ? { ...made.fields, attempts, revision: 1, builtRevision: 1 } : null,
        made.result
          ? {
              [FILE_CONTENTS.result]: made.result,
              [FILE_CONTENTS.plan]: made.content,
              [FILE_CONTENTS.reading]: made.reading
            }
          : {}
      )
    );
    recordRepairedFile({
      outcome: made.fields.status,
      pages: made.fields.pages,
      pagesToCheck: made.fields.pagesToCheck,
      seconds: (made.fields.milliseconds || 0) / 1000
    });
    recordScannedPages(made.scans);
    if (made.scans?.failed) {
      logger.warn('Text recognition did not work, so the scans of a PDF were not read', {
        component: COMPONENT,
        repairId: id,
        fileId: file.id,
        error: made.scans.error
      });
    }
  }

  const queue = files.filter(({ status }) => status === 'waiting' || status === 'running');
  const work = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      signal.throwIfAborted();
      await repairFile(file);
    }
  };
  // The first error ends the others too: they find an empty queue.
  await Promise.all(
    Array.from({ length: settings.filesAtOnce }, () =>
      work().catch(error => {
        queue.length = 0;
        throw error;
      })
    )
  );
  await showing;
  saved(
    await repository.update(id, current =>
      isMine(current)
        ? { status: 'done', error: null, current: [], finishedAt: new Date().toISOString() }
        : null
    )
  );
}

/** What a stopped or failed job means for the person, or null when it goes on elsewhere. */
function endOf(error, signal) {
  if (error instanceof RepairGone) return { status: 'cancelled', code: error.code };
  if (signal.aborted) {
    return signal.reason?.code === 'STOP_REQUESTED'
      ? { status: 'cancelled', code: 'CANCELLED' }
      : null;
  }
  return { status: 'failed', code: 'REPAIR_FAILED' };
}

/**
 * Run a repair as the holder of its job (`recipes.js`).
 *
 * @param {Object} params - What the executor hands a host.
 * @param {Object} [deps] - For tests.
 * @returns {Promise<{ state: string, code: string }|{ release: true }>}
 */
export async function executeRepairJob(
  { head, principal, signal },
  { repository = getAccessibilityRepairRepository(), llmClient = null, ...deps } = {}
) {
  const { repairId } = head.recipe;
  const record = await repository.get(repairId);
  if (record?.jobRunId !== head.runId) return { state: 'cancelled', code: 'REPAIR_NOT_FOUND' };
  const settings = repairSettings(configCache.getPlatform());
  const started = Date.now();
  return withSpan(
    'repair_pdf_accessibility',
    { root: true, attributes: { 'ihub.pdf_accessibility.files': record.counts.files } },
    async span => {
      let end = { status: 'done', code: 'DONE' };
      try {
        await repairFiles(record, {
          repository,
          llmClient,
          user: principal,
          settings,
          signal,
          deps
        });
      } catch (error) {
        if (releasesRun(signal.reason)) return { release: true };
        if (isLeaseLost(error)) return { state: 'failed', code: 'LEASE_LOST' };
        end = endOf(error, signal);
        if (!end) return { state: 'failed', code: 'INTERRUPTED' };
        await repository
          .update(repairId, current =>
            current.jobRunId === head.runId
              ? { status: end.status, current: [], error: { code: end.code } }
              : null
          )
          .catch(() => {});
        if (end.status === 'failed') {
          span.setAttributes({ 'error.type': end.code });
          logger.error('A repair of PDFs ended with an error', {
            component: COMPONENT,
            repairId,
            cause: error?.code || error?.name
          });
        }
      }
      recordAccessibilityRepair({
        outcome: end.status,
        seconds: (Date.now() - started) / 1000
      });
      return { state: end.status, code: end.code };
    }
  );
}

/** The job ended without its host: record it where the person sees it. */
export async function repairJobEnded(
  head,
  { state, code },
  { repository = getAccessibilityRepairRepository() } = {}
) {
  await repository.update(head.recipe.repairId, current =>
    current.jobRunId === head.runId && isActiveRepair(current.status)
      ? {
          status: state === 'cancelled' ? 'cancelled' : 'failed',
          current: [],
          error: { code }
        }
      : null
  );
}

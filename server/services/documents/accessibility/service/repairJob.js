// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background job of a repair: one file after the other, each saved as soon
 * as it is done. A restart goes on with the first file that is not finished,
 * and no file can stop those after it. A repair that takes long hands over to
 * the repairs of other people, and one that only burns time ends.
 *
 * No name and no text of a file reaches the log, a metric or a span.
 *
 * @module services/documents/accessibility/service/repairJob
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import configCache from '../../../../configCache.js';
import { isActiveRepair } from '../../../../../shared/pdfAccessibility/repair.js';
import {
  recordAccessibilityRepair,
  recordRepairedFile,
  recordReviewedPages,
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
import { createPageReviewer } from './reviewPages.js';
import {
  BUDGET_FILES,
  BUDGET_SECONDS_PER_PAGE,
  REPAIR_JOB_KIND,
  REPAIR_POOL,
  REPAIR_SOURCE,
  repairSettings,
  SHORT_SHARE,
  SLOW_FILES_IN_A_ROW,
  TURN_MS
} from './repairSettings.js';

const COMPONENT = 'PdfAccessibility';
/** How often the page learns at which page of a file the job is. */
const PROGRESS_MS = 1500;
/** How often a job looks whether somebody else waits, once its turn is over. */
const LOOK_MS = 15_000;
/** A file that ran alone this often and never ended took the server down with it. */
const MOST_ATTEMPTS = 2;

/** The repair was deleted, or started again by another job. */
class RepairGone extends Error {
  constructor() {
    super('The repair is gone');
    this.name = 'RepairGone';
    this.code = 'REPAIR_NOT_FOUND';
  }
}

/** The repair used up its time without much to show for it. */
class OutOfTime extends Error {
  constructor() {
    super('The repair took too long');
    this.name = 'OutOfTime';
    this.code = 'REPAIR_OUT_OF_TIME';
  }
}

/** The job of a repair, as the executor takes it. */
export const repairJobSpec = (record, { runId, principal, principalRef }) => ({
  runId,
  kind: REPAIR_JOB_KIND,
  origin: 'person',
  recipe: {
    source: REPAIR_SOURCE,
    repairId: record.id,
    ...(record.appId ? { appId: record.appId } : {})
  },
  principalRef,
  principal,
  pool: REPAIR_POOL,
  resumable: true
});

/** Whether somebody else has a repair that could run if this one made room. */
async function somebodyWaits(executor, ownerId) {
  const { quotas } = await executor.admission.snapshot();
  return quotas.some(({ principalId, entries }) => {
    const states = entries.filter(({ pool }) => pool === REPAIR_POOL).map(({ state }) => state);
    return principalId !== ownerId && states.includes('queued') && !states.includes('running');
  });
}

/**
 * What a repair has cost, over all its turns. One archive of files made to be
 * slow must not keep the few places busy for days.
 */
function effortOf({ effort }, settings) {
  const { computingMs = 0, pages = 0, slowFiles = 0 } = effort || {};
  const fileMs = settings.maxMinutesPerFile * 60_000;
  const spent = { computingMs, pages, slowFiles };
  return {
    spent,
    isUsedUp: () =>
      spent.computingMs > BUDGET_FILES * fileMs + spent.pages * BUDGET_SECONDS_PER_PAGE * 1000,
    /** The settings for the next file. */
    settings: () =>
      spent.slowFiles < SLOW_FILES_IN_A_ROW
        ? settings
        : { ...settings, maxMinutesPerFile: settings.maxMinutesPerFile * SHORT_SHARE },
    add({ ms = 0, addedPages = 0, isTooSlow = false }) {
      spent.computingMs += ms;
      spent.pages += addedPages;
      spent.slowFiles = isTooSlow ? spent.slowFiles + 1 : 0;
    }
  };
}

/** Who describes pictures and who looks at pages: nobody, or a model that reads images. */
async function helpersOf(record, { llmClient, user, settings, signal }) {
  // A repair from before there was a choice keeps to what it was started with.
  const isReviewed = record.reviewPages === true && settings.reviewPages;
  if (!record.describePictures && !isReviewed) return {};
  const client = llmClient || (await import('../../../loop/LLMClient.js')).default;
  const model = pictureModelFor(user, {
    llmClient: client,
    wantedIds: [record.preferredModel, settings.modelId]
  });
  if (!model) return {};
  const options = { llmClient: client, model, user, appId: record.appId, signal };
  return {
    ...(record.describePictures ? { describe: createPictureDescriber(options) } : {}),
    ...(isReviewed ? { review: createPageReviewer(options) } : {})
  };
}

/**
 * Repair every file that waits.
 *
 * @returns {Promise<boolean>} Whether all are done; false when somebody else goes first.
 */
async function repairFiles(
  record,
  { repository, llmClient, user, settings, signal, executor, deps }
) {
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
  const helpers = await helpersOf(record, { llmClient, user, settings, signal });

  const effort = effortOf(record, settings);
  const saveEffort = () =>
    repository.update(id, current => (isMine(current) ? { effort: effort.spent } : null));
  let lookAt = Date.now() + TURN_MS;
  let isTurnOver = false;
  async function lookForOthers() {
    if (isTurnOver || !executor || Date.now() < lookAt) return;
    lookAt = Date.now() + LOOK_MS;
    isTurnOver = await somebodyWaits(executor, String(record.ownerId)).catch(() => false);
  }

  /** Where each process is: `{ id, path, step, page, pages }`. */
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

  /** `isAlone`: it was open when the server ended, so it may be the one that ended it. */
  async function repairFile(file, { isAlone = false } = {}) {
    const attempts = (file.attempts || 0) + (isAlone ? 1 : 0);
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
      made = await repairOneFile(
        async () => {
          const original = await repository.read(id, file.id, FILE_CONTENTS.original);
          if (!original) throw new FileFailure('damaged');
          return original;
        },
        {
          fileName: path.posix.basename(file.path),
          language: record.language,
          settings: effort.settings(),
          ...helpers,
          signal,
          share: { of: `job:${record.ownerId}`, most: settings.filesAtOnce },
          isAlone,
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
            isMine(current) ? { status: 'waiting', attempts: file.attempts || 0 } : null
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
      made = {
        fields: { status: 'failed', reason: error.code, pagesToCheck: 0 },
        computingMs: error.computingMs
      };
    } finally {
      places.delete(file.id);
    }
    effort.add({
      ms: made.computingMs,
      addedPages: made.result ? made.fields.pages : 0,
      isTooSlow: made.fields.reason === 'timed-out'
    });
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
              [FILE_CONTENTS.reading]: made.reading,
              [FILE_CONTENTS.blocks]: made.blocks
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
    recordReviewedPages(made.review);
    if (made.review?.error) {
      logger.warn(
        'The look at the pages of a PDF ended with an error, so a person has to check them',
        {
          component: COMPONENT,
          repairId: id,
          fileId: file.id,
          error: made.review.error
        }
      );
    }
    if (made.scans?.failed) {
      logger.warn('Text recognition did not work, so the scans of a PDF were not read', {
        component: COMPONENT,
        repairId: id,
        fileId: file.id,
        error: made.scans.error
      });
    }
  }

  const next = (queue, options) => async () => {
    while (queue.length && !isTurnOver) {
      signal.throwIfAborted();
      if (effort.isUsedUp()) throw new OutOfTime();
      await repairFile(queue.shift(), options);
      await lookForOthers();
    }
  };
  // Open when the server ended: one of them may have ended it, the others only ran beside it.
  // Each alone, so that only the right one uses up its attempts.
  const suspects = files.filter(({ status }) => status === 'running');
  const queue = files.filter(({ status }) => status === 'waiting');
  const work = next(queue);
  // The first error ends the others too: they find an empty queue.
  try {
    await next(suspects, { isAlone: true })();
    await Promise.all(
      Array.from({ length: settings.filesAtOnce }, () =>
        work().catch(error => {
          queue.length = 0;
          throw error;
        })
      )
    );
  } finally {
    await showing;
    await saveEffort().catch(() => {});
  }
  if (suspects.length || queue.length) return false;
  saved(
    await repository.update(id, current =>
      isMine(current)
        ? { status: 'done', error: null, current: [], finishedAt: new Date().toISOString() }
        : null
    )
  );
  return true;
}

/** Queue the rest of a repair again, behind those who wait. */
async function handOver(record, { repository, executor, principal, principalRef }) {
  const runId = `accessibility-${randomUUID()}`;
  const queued = await repository.update(record.id, current =>
    current.jobRunId === record.jobRunId ? { status: 'queued', current: [], jobRunId: runId } : null
  );
  if (!queued) throw new RepairGone();
  try {
    await executor.submit(repairJobSpec(record, { runId, principal, principalRef }));
  } catch (error) {
    await repository.update(record.id, current =>
      current.jobRunId === runId ? { jobRunId: record.jobRunId } : null
    );
    throw error;
  }
}

/** What a stopped or failed job means for the person, or null when it goes on elsewhere. */
function endOf(error, signal) {
  if (error instanceof RepairGone) return { status: 'cancelled', code: error.code };
  if (signal.aborted) {
    return signal.reason?.code === 'STOP_REQUESTED'
      ? { status: 'cancelled', code: 'CANCELLED' }
      : null;
  }
  return { status: 'failed', code: error instanceof OutOfTime ? error.code : 'REPAIR_FAILED' };
}

/**
 * Run a repair as the holder of its job (`recipes.js`).
 *
 * @param {Object} params - What the executor hands a host.
 * @param {Object} [deps] - For tests.
 * @returns {Promise<{ state: string, code: string }|{ release: true }>}
 */
export async function executeRepairJob(
  { head, principal, signal, executor },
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
        const isDone = await repairFiles(record, {
          repository,
          llmClient,
          user: principal,
          settings,
          signal,
          executor,
          deps
        });
        if (!isDone) {
          await handOver(record, {
            repository,
            executor,
            principal,
            principalRef: head.principalRef
          });
          end = { status: 'done', code: 'HANDED_OVER', outcome: 'handedOver' };
        }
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
        outcome: end.outcome || end.status,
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

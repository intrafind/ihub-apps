// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background job of a case: read its documents with a model and store the result. A restart
 * goes on where it stopped, because every answer of the model is kept, encrypted, until the run
 * has ended.
 *
 * The state a person sees is in the case; the job only runs it. No text of the case reaches the
 * log, a metric or a span.
 *
 * @module services/investigation/investigationJob
 */
import { setTimeout as sleep } from 'node:timers/promises';
import configCache from '../../configCache.js';
import { runsOutsideOrganisation } from '../../../shared/redaction/modelHosting.js';
import { recordInvestigation } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { currentHold, isLeaseLost } from '../run/jobs/fencing.js';
import { releasesRun } from '../run/jobs/abortCodes.js';
import { CASE_FILES, getInvestigationRepository } from './InvestigationRepository.js';
import { investigationSettings, isActiveInvestigation } from './investigationSettings.js';
import { splitLongPages } from './longPages.js';
import { createCaseCall } from './modelCall.js';
import { carryReview, newReviewFile } from './review.js';

const COMPONENT = 'InvestigationJob';
/** How long to wait before the end of a run is written again when the storage did not take it. */
const END_WAITS_MS = [500, 2000, 5000];
/** The progress is stored this often at most. */
const PROGRESS_EVERY_MS = 3000;

async function defaultClient() {
  return (await import('../loop/LLMClient.js')).default;
}

async function defaultPipeline(args) {
  return (await import('./pipeline.js')).buildWorkspace(args);
}

/** A model of a run, checked again: an admin can change it while the run waits. */
function modelOf(modelId, llmClient, { allowCloudModels }) {
  const model = llmClient.findModel(modelId);
  if (!model) {
    throw new ServiceError('INVESTIGATION_MODEL_UNAVAILABLE', 'The model is no longer available');
  }
  if (!allowCloudModels && runsOutsideOrganisation(model)) {
    throw new ServiceError('INVESTIGATION_CLOUD_MODEL_REFUSED', 'The model runs in a cloud');
  }
  return model;
}

/** Work through one case and store what comes out. */
async function investigate(record, { repository, llmClient, pipeline, principal, signal, waits }) {
  const settings = investigationSettings(configCache.getPlatform?.());
  const model = modelOf(record.modelId, llmClient, settings);
  const { conflictModelId } = settings;
  const conflictModel =
    conflictModelId && conflictModelId !== model.id
      ? modelOf(conflictModelId, llmClient, settings)
      : null;
  // When one part fails the others must not go on asking the model.
  const ended = new AbortController();
  const within = AbortSignal.any([signal, ended.signal]);

  /** Change the case, unless it was deleted or stopped, or another process took over. */
  const save = async change => {
    await currentHold()?.check('step');
    const updated = await repository.update(record.id, current =>
      current.jobRunId === record.jobRunId && isActiveInvestigation(current.status)
        ? change(current)
        : null
    );
    if (!updated) throw new ServiceError('INVESTIGATION_NOT_FOUND', 'The case is gone');
    return updated;
  };

  let saving = null;
  let savedAt = 0;
  let savedStep = null;
  const onProgress = ({ step, done, total }) => {
    const isDue = step !== savedStep || Date.now() - savedAt >= PROGRESS_EVERY_MS;
    if (saving || !isDue || within.aborted) return;
    savedAt = Date.now();
    savedStep = step;
    saving = save(() => ({ step, progress: { done, total } }))
      .catch(error => ended.abort(error))
      .finally(() => (saving = null));
  };

  try {
    await save(() => ({
      status: 'running',
      step: 'documents',
      progress: null,
      startedAt: record.startedAt || new Date().toISOString()
    }));
    const listed = await repository.listDocuments(record);
    const documents = [];
    for (const entry of listed) {
      documents.push({
        id: entry.id,
        title: entry.title,
        pages: await repository.readPages(record, entry)
      });
    }
    const { documents: readable, restore } = splitLongPages(documents);
    const answers = await repository.answers(record);
    const callOf = used =>
      createCaseCall({
        llmClient,
        model: used,
        user: principal,
        signal: within,
        answers,
        allowCloudModels: settings.allowCloudModels,
        ...(waits ? { waits } : {})
      });
    const { complete, unusable } = callOf(model);
    const recheck = conflictModel && callOf(conflictModel);
    const { title, reference, language } = record;
    const made = await pipeline({
      caseInfo: { caseId: record.id, title, reference, language },
      documents: readable,
      complete,
      ...(recheck && { recheck: recheck.complete }),
      concurrency: settings.callsPerJob,
      onProgress
    });
    within.throwIfAborted();
    await saving;
    within.throwIfAborted();

    const facts = new Map(listed.map(entry => [entry.id, entry]));
    const restored = restore(made, language);
    const finishedAt = new Date().toISOString();
    const result = {
      ...restored,
      documents: restored.documents.map(document => {
        const { pageCount, pagesKnown, truncated, emptyPages } = facts.get(document.id);
        return { ...document, pages: pageCount, pagesKnown, truncated, emptyPages };
      }),
      runId: record.jobRunId,
      modelId: model.id,
      ...(conflictModel && { conflictModelId: conflictModel.id }),
      finishedAt,
      /** Answers of the model that could not be read, by step: something may be missing there. */
      unusableAnswers: { ...unusable(), ...recheck?.unusable() }
    };
    await save(async current => {
      const [before, review] = await Promise.all([
        repository.readFile(current, CASE_FILES.result),
        repository.readFile(current, CASE_FILES.review)
      ]);
      const carried =
        before && review
          ? carryReview(review, before, result, { runId: record.jobRunId, at: finishedAt })
          : newReviewFile();
      return {
        status: 'done',
        step: null,
        progress: null,
        error: null,
        finishedAt,
        resultRevision: record.documentsRevision,
        files: { [CASE_FILES.result]: result, [CASE_FILES.review]: carried }
      };
    });
  } catch (error) {
    // What a failed save or a sibling found out first is the reason.
    throw ended.signal.aborted ? ended.signal.reason : error;
  } finally {
    ended.abort();
    await saving;
  }
}

/** What a stopped or failed run means for the person, or null when the run goes on elsewhere. */
function endOf(error, { signal, timedOut }) {
  if (timedOut()) return { status: 'failed', code: 'INVESTIGATION_TIMED_OUT' };
  if (signal.aborted) {
    return signal.reason?.code === 'STOP_REQUESTED'
      ? { status: 'cancelled', code: 'CANCELLED' }
      : null;
  }
  // Goes on when the person has a budget again, with the answers there are.
  if (error?.code === 'QUOTA_EXCEEDED') return { status: 'paused', code: 'QUOTA_EXCEEDED' };
  // Deleted, or started again: this run has nothing to say any more.
  if (error?.code === 'INVESTIGATION_NOT_FOUND') return { status: 'cancelled', code: error.code };
  if (error instanceof ServiceError) return { status: 'failed', code: error.code };
  return { status: 'failed', code: 'INVESTIGATION_MODEL_FAILED' };
}

const JOB_STATES = { done: 'done', failed: 'failed', cancelled: 'cancelled', paused: 'cancelled' };

/**
 * Run a case as the holder of its job (`recipes.js`).
 *
 * @param {Object} params - What the executor hands a host.
 * @param {Object} [deps] - For tests.
 * @returns {Promise<{ state: string, code: string }|{ release: true }>}
 */
export async function executeInvestigationJob(
  { head, principal, signal },
  {
    repository = getInvestigationRepository(),
    llmClient = null,
    pipeline = defaultPipeline,
    waits
  } = {}
) {
  const { investigationId } = head.recipe;
  const record = await repository.get(investigationId);
  if (record?.jobRunId !== head.runId) {
    return { state: 'cancelled', code: 'INVESTIGATION_NOT_FOUND' };
  }
  const timeout = AbortSignal.timeout(
    investigationSettings(configCache.getPlatform?.()).maxJobMinutes * 60_000
  );
  const timedOut = () => timeout.aborted && !signal.aborted;
  const started = Date.now();
  return withSpan('investigate_case', { root: true, attributes: {} }, async span => {
    let end;
    let isStored = true;
    try {
      await investigate(record, {
        repository,
        llmClient: llmClient || (await defaultClient()),
        pipeline,
        principal,
        signal: AbortSignal.any([signal, timeout]),
        waits
      });
      end = { status: 'done', code: 'DONE' };
    } catch (error) {
      if (releasesRun(signal.reason)) return { release: true };
      if (isLeaseLost(error)) return { state: 'failed', code: 'LEASE_LOST' };
      end = endOf(error, { signal, timedOut });
      if (!end) return { state: 'failed', code: 'INTERRUPTED' };
      try {
        // Another server may have taken the run over: then the case and its answers are not ours.
        await currentHold()?.check('step');
      } catch {
        return { state: 'failed', code: 'LEASE_LOST' };
      }
      try {
        isStored = await setEnd(repository, head, end, waits);
      } catch {
        return { state: 'failed', code: 'LEASE_LOST' };
      }
      if (end.status === 'failed') {
        span.setAttributes({ 'error.type': end.code });
        logger.warn('A case could not be worked through', {
          component: COMPONENT,
          investigationId,
          error: end.code,
          cause: error?.code || error?.name
        });
      }
    }
    if (isStored && end.status !== 'paused') await forgetAnswers(repository, head);
    span.setAttributes({ 'ihub.investigation.outcome': end.status });
    recordInvestigation({
      outcome: end.status,
      seconds: (Date.now() - started) / 1000,
      pages: record.pageCount
    });
    return { state: JOB_STATES[end.status], code: end.code };
  });
}

/**
 * Store how a run ended. While that fails the case reads as running; its owner can still stop it.
 *
 * @returns {Promise<boolean>} Whether the case has it.
 * @throws {LeaseLostError} When another server took the run over between two attempts.
 */
async function setEnd(repository, head, { status, code }, waits = END_WAITS_MS) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (attempt > 0) await currentHold()?.check('step');
      await repository.update(head.recipe.investigationId, current =>
        current.jobRunId === head.runId && isActiveInvestigation(current.status)
          ? { status, step: null, error: { code } }
          : null
      );
      return true;
    } catch (error) {
      if (isLeaseLost(error)) throw error;
      if (attempt >= waits.length) {
        logger.error('The end of a case run could not be stored', {
          component: COMPONENT,
          error: error?.code || error?.name
        });
        return false;
      }
      await sleep(waits[attempt]);
    }
  }
}

/** Remove the answers of an ended run, unless a new one has started on the same case. */
async function forgetAnswers(repository, head) {
  try {
    // After a takeover they are the answers of the other server, under the same run id.
    await currentHold()?.check('step');
    await repository.removeAnswers(head.recipe.investigationId, head.runId);
  } catch (error) {
    // The next run, the retention or the deletion of the case removes them.
    logger.warn('The model answers of an ended case run are not removed yet', {
      component: COMPONENT,
      error: error?.code || error?.name
    });
  }
}

/** The job ended without its host: record it where the person sees it. */
export async function investigationJobEnded(
  head,
  { state, code },
  { repository = getInvestigationRepository(), waits } = {}
) {
  const status = state === 'cancelled' ? 'cancelled' : 'failed';
  if (await setEnd(repository, head, { status, code }, waits)) {
    await forgetAnswers(repository, head);
  }
}

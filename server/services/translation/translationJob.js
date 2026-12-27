// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background job of a translation: translate the texts, save them after
 * every answer, write the file. A restart goes on with what is saved.
 *
 * The state a person sees is in the translation's document; the job only
 * runs it. No text of the file reaches the log, a metric or a span.
 *
 * @module services/translation/translationJob
 */
import configCache from '../../configCache.js';
import { isActiveTranslation } from '../../../shared/documentTranslation/translation.js';
import { recordTranslation } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import logger from '../../utils/logger.js';
import { currentHold, isLeaseLost } from '../run/jobs/fencing.js';
import { releasesRun } from '../run/jobs/abortCodes.js';
import { buildDocument } from './documentEngine.js';
import { TranslationError } from './errors.js';
import { getTranslationRepository, TRANSLATION_FILES } from './TranslationRepository.js';
import { createTranslationCall } from './translationCall.js';
import { reviewCounts } from './translationReview.js';
import { translationSettings } from './translationSettings.js';
import { translateSegments } from './translateSegments.js';

const COMPONENT = 'TranslationJob';

async function defaultClient() {
  return (await import('../loop/LLMClient.js')).default;
}

/** Saved texts count only for the same languages and the same instructions. */
const settingsOf = ({ targetLanguage, sourceLanguage, styleNote, modelId }) =>
  JSON.stringify([targetLanguage, sourceLanguage, styleNote, modelId]);

/** Translate, save and write one translation. */
async function translate(record, { repository, llmClient, principal, signal }) {
  const { id, appId, modelId, targetLanguage, sourceLanguage, styleNote } = record;
  const model = llmClient.findModel(modelId);
  if (!model) {
    throw new TranslationError(
      'TRANSLATION_MODEL_UNAVAILABLE',
      'The model of this translation is no longer available.'
    );
  }
  const [{ segments }, saved] = await Promise.all([
    repository.readJson(id, TRANSLATION_FILES.segments),
    repository.readJson(id, TRANSLATION_FILES.progress)
  ]);
  const settings = settingsOf(record);
  const known = new Map(saved?.settings === settings ? saved.translated : []);
  const total = new Set(segments.map(({ source }) => source)).size;

  /** Change the document, unless the translation was deleted or another process took over. */
  const save = async (changes, files) => {
    await currentHold()?.check('step');
    const updated = await repository.update(
      id,
      current => (current.jobRunId === record.jobRunId ? changes : null),
      files
    );
    if (!updated) throw new TranslationError('TRANSLATION_NOT_FOUND', 'The translation is gone.');
  };
  let saving = Promise.resolve();
  const saveTranslated = translated => {
    for (const [source, target] of translated) known.set(source, target);
    // One after the other: the later file holds everything of the earlier one.
    saving = saving.then(() =>
      save(
        { progress: { done: known.size, total } },
        { [TRANSLATION_FILES.progress]: { settings, translated: [...known] } }
      )
    );
    return saving;
  };

  await save({
    status: 'running',
    step: 'translating',
    startedAt: new Date().toISOString(),
    progress: { done: known.size, total }
  });
  const { translations, findings } = await translateSegments(segments, {
    format: record.format,
    targetLanguage,
    sourceLanguage,
    styleNote,
    parallelCalls: translationSettings(configCache.getPlatform()).callsPerJob,
    known,
    onTranslated: saveTranslated,
    complete: createTranslationCall({ llmClient, model, user: principal, appId, signal })
  });
  if (!translations.size) {
    throw new TranslationError(
      'TRANSLATION_MODEL_FAILED',
      'The model did not return a usable translation. Try another model.'
    );
  }

  signal.throwIfAborted();
  await save({ step: 'writing' });
  const original = await repository.readFile(id, TRANSLATION_FILES.original);
  const built = await buildDocument(
    record.format,
    original,
    [...translations],
    targetLanguage,
    record.fonts
  );
  signal.throwIfAborted();
  const texts = {
    translations: Object.fromEntries(translations),
    findings,
    edited: [],
    checked: []
  };
  const fit = { findings: built.findings };
  const counts = reviewCounts(texts, fit);
  const revision = (record.revision || 0) + 1;
  await save(
    {
      status: 'done',
      step: null,
      error: null,
      counts,
      revision,
      builtRevision: revision,
      finishedAt: new Date().toISOString()
    },
    {
      [TRANSLATION_FILES.texts]: texts,
      [TRANSLATION_FILES.fit]: fit,
      [TRANSLATION_FILES.result]: built.buffer
    }
  );
  await repository.removeFile(id, TRANSLATION_FILES.progress).catch(() => {});
  return counts;
}

/** What a stopped or failed run means for the person, or null when the run goes on elsewhere. */
function endOf(error, { signal, timedOut }) {
  if (timedOut()) return { status: 'failed', code: 'TRANSLATION_TIMED_OUT' };
  if (signal.aborted) {
    return signal.reason?.code === 'STOP_REQUESTED'
      ? { status: 'cancelled', code: 'CANCELLED' }
      : null;
  }
  // What is translated is kept, and goes on when the person has a budget again.
  if (error?.code === 'QUOTA_EXCEEDED') return { status: 'paused', code: 'QUOTA_EXCEEDED' };
  // Deleted, or started again: this run has nothing to say any more.
  if (error?.code === 'TRANSLATION_NOT_FOUND') return { status: 'cancelled', code: error.code };
  if (error instanceof TranslationError) return { status: 'failed', code: error.code };
  return { status: 'failed', code: 'TRANSLATION_MODEL_FAILED' };
}

const JOB_STATES = { done: 'done', failed: 'failed', cancelled: 'cancelled', paused: 'cancelled' };

/**
 * Run a translation as the holder of its job (`recipes.js`).
 *
 * @param {Object} params - What the executor hands a host.
 * @param {Object} [deps] - For tests.
 * @returns {Promise<{ state: string, code: string }|{ release: true }>}
 */
export async function executeTranslationJob(
  { head, principal, signal },
  { repository = getTranslationRepository(), llmClient = null } = {}
) {
  const { translationId } = head.recipe;
  const record = await repository.get(translationId);
  if (record?.jobRunId !== head.runId) return { state: 'cancelled', code: 'TRANSLATION_NOT_FOUND' };

  const timeout = AbortSignal.timeout(
    translationSettings(configCache.getPlatform()).maxJobMinutes * 60_000
  );
  const timedOut = () => timeout.aborted && !signal.aborted;
  const started = Date.now();
  return withSpan(
    'translate_document',
    { root: true, attributes: { 'ihub.translation.format': record.format } },
    async span => {
      let end;
      let counts;
      try {
        counts = await translate(record, {
          repository,
          llmClient: llmClient || (await defaultClient()),
          principal,
          signal: AbortSignal.any([signal, timeout])
        });
        end = { status: 'done', code: 'DONE' };
      } catch (error) {
        if (releasesRun(signal.reason)) return { release: true };
        if (isLeaseLost(error)) return { state: 'failed', code: 'LEASE_LOST' };
        end = endOf(error, { signal, timedOut });
        if (!end) return { state: 'failed', code: 'INTERRUPTED' };
        await repository
          .update(translationId, current =>
            current.jobRunId === head.runId
              ? { status: end.status, step: null, error: { code: end.code } }
              : null
          )
          .catch(() => {});
        if (end.status === 'failed') {
          span.setAttributes({ 'error.type': end.code });
          logger.warn('A document could not be translated', {
            component: COMPONENT,
            translationId,
            error: end.code,
            cause: error?.code || error?.name
          });
        }
      }
      recordTranslation({
        format: record.format,
        outcome: end.status,
        seconds: (Date.now() - started) / 1000,
        segments: record.segments,
        findings: counts?.findings
      });
      return { state: JOB_STATES[end.status], code: end.code };
    }
  );
}

/** The job ended without its host: record it where the person sees it. */
export async function translationJobEnded(
  head,
  { state, code },
  { repository = getTranslationRepository() } = {}
) {
  await repository.update(head.recipe.translationId, current =>
    current.jobRunId === head.runId && isActiveTranslation(current.status)
      ? { status: state === 'cancelled' ? 'cancelled' : 'failed', step: null, error: { code } }
      : null
  );
}

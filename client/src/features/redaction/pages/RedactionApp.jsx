// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { useUIConfig } from '../../../shared/contexts/UIConfigContext';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { ACCEPTED_EXTENSIONS } from '../../../../../shared/redaction/kinds.js';
import { fetchModels } from '../../../api/endpoints/models';
import {
  applyRedaction,
  deleteRedaction,
  downloadRedactionMapping,
  downloadRedactionResult,
  fetchRedactionJob,
  startRedaction
} from '../api';
import RedactionReview from '../components/RedactionReview';
import RedactionResult from '../components/RedactionResult';

/** How often a running job is asked for its state. */
const POLL_MS = 1500;

/**
 * The redaction app (app type `redaction`, #4436): upload a file, review what
 * was found, download the redacted copy. The job's id is in the URL (`?job=`),
 * so a reload or the back button returns to the same step.
 */
function RedactionApp({ app }) {
  const { t, i18n } = useTranslation();
  const { resetHeaderColor } = useUIConfig();
  const [params, setParams] = useSearchParams();
  const jobId = params.get('job');
  const [loadedJob, setLoadedJob] = useState(null);
  // Only the job of the URL is shown (the back button can leave another loaded).
  const job = loadedJob && loadedJob.id === jobId ? loadedJob : null;
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  // Changed to load the job again (and follow it) without a new URL.
  const [reload, setReload] = useState(0);
  const announce = useAnnounce();

  useEffect(() => {
    resetHeaderColor();
  }, [resetHeaderColor]);

  // What changes on the page is said through its one live region.
  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);
  useEffect(() => {
    if (busy && !jobId) announce(t('redaction.uploading'));
  }, [busy, jobId, announce, t]);
  const failed = job?.state === 'failed';
  useEffect(() => {
    if (failed) announce(t('redaction.failedTitle'));
  }, [failed, announce, t]);

  const config = app.redactionConfig || {};
  // Users always see which model the AI search reads their file with (Q6).
  const searchModelId = config.engines?.includes('llm') ? config.llmModel : null;
  const [searchModelName, setSearchModelName] = useState(null);
  useEffect(() => {
    if (!searchModelId) return undefined;
    let stopped = false;
    fetchModels()
      .then(models => {
        const model = (models || []).find(each => each.id === searchModelId);
        if (!stopped) {
          setSearchModelName(getLocalizedContent(model?.name, i18n.language) || searchModelId);
        }
      })
      .catch(() => !stopped && setSearchModelName(searchModelId));
    return () => {
      stopped = true;
    };
  }, [searchModelId, i18n.language]);
  const appName = getLocalizedContent(app.name, i18n.language) || app.id;
  const description = getLocalizedContent(app.description, i18n.language);

  const openJob = useCallback(
    id => {
      const next = new URLSearchParams(params);
      if (id) next.set('job', id);
      else next.delete('job');
      setParams(next);
    },
    [params, setParams]
  );

  // Load the job of the URL, and follow it while it runs.
  useEffect(() => {
    if (!jobId) return undefined;
    let stopped = false;
    let timer = null;
    const load = async () => {
      try {
        const next = await fetchRedactionJob(jobId);
        if (stopped) return;
        setLoadedJob(next);
        setError(null);
        if (next.state === 'analysing' || next.state === 'applying') {
          timer = setTimeout(load, POLL_MS);
        }
      } catch (err) {
        if (stopped) return;
        setLoadedJob(null);
        setError(
          err?.response?.status === 404
            ? t('redaction.jobGone')
            : apiErrorMessage(err, t, t('redaction.loadFailed'))
        );
      }
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId, reload, t]);

  const upload = async file => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const created = await startRedaction(app.id, file);
      setLoadedJob(created);
      openJob(created.id);
    } catch (err) {
      setError(apiErrorMessage(err, t, t('redaction.uploadFailed')));
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const apply = async choice => {
    setBusy(true);
    setError(null);
    try {
      setLoadedJob(await applyRedaction(job.id, choice));
      // The effect above follows the job to "ready".
      setReload(n => n + 1);
    } catch (err) {
      setError(apiErrorMessage(err, t, t('redaction.applyFailed')));
    } finally {
      setBusy(false);
    }
  };

  const startOver = async ({ remove } = {}) => {
    if (remove && job) {
      try {
        await deleteRedaction(job.id);
      } catch (err) {
        setError(apiErrorMessage(err, t, t('redaction.deleteFailed')));
        return;
      }
    }
    setLoadedJob(null);
    setError(null);
    openJob(null);
  };

  const download = async kind => {
    setError(null);
    try {
      if (kind === 'mapping') {
        await downloadRedactionMapping(job.id, mappingNameOf(job.resultName));
        setLoadedJob({ ...job, hasMapping: false });
      } else {
        await downloadRedactionResult(job.id, job.resultName);
        // The first download can delete the original: show what is left.
        setReload(n => n + 1);
      }
    } catch (err) {
      setError(apiErrorMessage(err, t, t('redaction.downloadFailed')));
    }
  };

  const accept = ACCEPTED_EXTENSIONS.join(',');

  return (
    <div className="container mx-auto px-4 py-6 max-w-6xl" data-testid="redaction-app">
      <header className="mb-6">
        <h1 className="text-2xl font-bold text-fg-strong flex items-center gap-2">
          <Icon name="eye-slash" className="h-6 w-6" aria-hidden="true" />
          {appName}
        </h1>
        {description && <p className="mt-1 text-fg-muted">{description}</p>}
      </header>

      {error && (
        <div className="mb-4 rounded-md bg-danger-subtle text-danger-strong px-4 py-3 flex items-start gap-2">
          <Icon name="exclamation-circle" className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {!jobId && (
        <section aria-labelledby="redaction-upload-title">
          <h2 id="redaction-upload-title" className="sr-only">
            {t('redaction.uploadTitle')}
          </h2>
          <label
            className={`flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-6 py-12 text-center cursor-pointer ${
              dragging ? 'border-primary bg-primary-subtle' : 'border-line-control bg-surface'
            }`}
            onDragOver={event => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              void upload(event.dataTransfer.files?.[0]);
            }}
          >
            <Icon name="upload" className="h-10 w-10 text-fg-muted" aria-hidden="true" />
            <span className="text-lg font-medium text-fg">{t('redaction.dropHere')}</span>
            <span className="text-sm text-fg-muted">
              {t('redaction.fileHint', {
                types: ACCEPTED_EXTENSIONS.join(', '),
                size: config.maxFileSizeMB ?? 50
              })}
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept={accept}
              className="sr-only"
              data-testid="redaction-file"
              disabled={busy}
              onChange={event => void upload(event.target.files?.[0])}
            />
            {busy && <span className="text-sm text-fg-secondary">{t('redaction.uploading')}</span>}
          </label>
          <p className="mt-4 text-sm text-fg-muted flex items-start gap-2">
            <Icon name="information-circle" className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{t('redaction.privacyNote', { hours: config.retentionHours ?? 24 })}</span>
          </p>
          {searchModelId && (
            <p
              className="mt-2 text-sm text-fg-muted flex items-start gap-2"
              data-testid="redaction-model-note"
            >
              <Icon name="sparkles" className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{t('redaction.modelNote', { model: searchModelName || searchModelId })}</span>
            </p>
          )}
        </section>
      )}

      {jobId && !job && !error && <LoadingSpinner message={t('common.loading')} />}

      {job && (job.state === 'analysing' || job.state === 'applying') && (
        <div data-testid="redaction-running">
          <LoadingSpinner
            message={
              job.state === 'analysing'
                ? t('redaction.analysing', { name: job.fileName })
                : t('redaction.applying')
            }
          />
          {job.state === 'analysing' && job.progress?.engine === 'llm' && (
            <p className="mt-2 text-center text-sm text-fg-muted" data-testid="redaction-progress">
              {t('redaction.modelProgress', {
                model: getLocalizedContent(job.progress.model, i18n.language),
                done: job.progress.done,
                total: job.progress.total
              })}
            </p>
          )}
          {job.state === 'analysing' && job.progress?.engine === 'ocr' && (
            <p className="mt-2 text-center text-sm text-fg-muted" data-testid="redaction-progress">
              {t('redaction.ocrProgress', {
                done: Math.min(job.progress.done + 1, job.progress.total),
                total: job.progress.total
              })}
            </p>
          )}
          <div className="mt-4 text-center">
            <button
              type="button"
              className="px-4 py-2 rounded-control border border-button-secondary-border bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg"
              onClick={() => startOver({ remove: true })}
            >
              {t('redaction.cancelAndDelete')}
            </button>
          </div>
        </div>
      )}

      {job && job.state === 'review' && (
        <RedactionReview
          job={job}
          busy={busy}
          onApply={apply}
          onCancel={() => startOver({ remove: true })}
        />
      )}

      {job && job.state === 'ready' && (
        <RedactionResult
          job={job}
          onDownload={download}
          onDelete={() => startOver({ remove: true })}
          onNew={() => startOver()}
        />
      )}

      {job && job.state === 'failed' && (
        <div className="rounded-lg bg-surface border border-line p-6">
          <h2 className="text-lg font-semibold text-danger mb-2">{t('redaction.failedTitle')}</h2>
          <p className="text-fg-secondary">
            {job.error?.code
              ? t(`apiErrors.${job.error.code}`, { defaultValue: t('redaction.failedText') })
              : t('redaction.failedText')}
          </p>
          <button
            type="button"
            className="mt-4 px-4 py-2 rounded-control bg-primary hover:bg-primary-hover text-on-primary"
            onClick={() => startOver({ remove: true })}
          >
            {t('redaction.startOver')}
          </button>
        </div>
      )}

      {jobId && error && !job && (
        <button
          type="button"
          className="mt-2 px-4 py-2 rounded-control bg-primary hover:bg-primary-hover text-on-primary"
          onClick={() => startOver()}
        >
          {t('redaction.startOver')}
        </button>
      )}
    </div>
  );
}

function mappingNameOf(resultName) {
  const stem = String(resultName || 'document').replace(/\.[^.]+$/, '');
  return `${stem}-labels.csv`;
}

export default RedactionApp;

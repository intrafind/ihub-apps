// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeftIcon, ArrowUpTrayIcon, TrashIcon } from '@heroicons/react/24/outline';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { fetchModels } from '../../../api/endpoints/models';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { errorCodeOf, fetchCaseDocumentList, removeCaseDocument, uploadCaseFile } from '../api';
import { STATUS_TONES } from '../caseStatus';
import IFinderImport from './IFinderImport';
import { EmptyText, FIELD_CLASS } from './parts';
import Spoken from './Spoken';

const ACCEPT = '.pdf,.docx,.txt,.eml,.zip';
/** After these no further file of the same choice can be added. */
const ENDS_UPLOAD = new Set(['INVESTIGATION_RUNNING', 'INVESTIGATION_NOT_FOUND']);
/** A file with too many pages leaves room for a smaller one, unless the case is full. */
const endsUpload = error =>
  !error?.response ||
  ENDS_UPLOAD.has(errorCodeOf(error)) ||
  error.response.data?.details?.isFull === true;

/** The documents of a case, the model, and the run that reads them. */
export default function CaseSetup({
  record,
  active,
  busy,
  error,
  onChanged,
  onRun,
  onStop,
  onDelete,
  onShowResult
}) {
  const { t } = useTranslation();
  const { id } = record;
  const [documents, setDocuments] = useState(null);
  const [failure, setFailure] = useState(null);
  const [skipped, setSkipped] = useState([]);
  const [upload, setUpload] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef(null);
  const listRef = useRef(null);

  const load = useCallback(async () => {
    try {
      setDocuments(await fetchCaseDocumentList(id));
    } catch (caught) {
      setFailure(apiErrorMessage(caught, t));
    }
  }, [id, t]);
  useEffect(() => {
    load();
  }, [load]);
  const changed = () => Promise.all([load(), onChanged()]);
  const reasonOf = code =>
    t(`apiErrors.${code}`, t('investigation.setup.notAdded', 'It could not be added.'));

  const addFiles = async files => {
    setFailure(null);
    setSkipped([]);
    // One request per file: a file that cannot be read does not cost the others.
    for (const [index, file] of files.entries()) {
      setUpload({ name: file.name, done: index + 1, total: files.length });
      try {
        const answer = await uploadCaseFile(id, file);
        setSkipped(before => [
          ...before,
          ...answer.skipped.map(({ name, code }) => ({ name, reason: reasonOf(code) }))
        ]);
      } catch (caught) {
        const reason = apiErrorMessage(caught, t);
        setSkipped(before => [...before, { name: file.name, reason }]);
        if (endsUpload(caught)) break;
      }
    }
    setUpload(null);
    await changed();
  };

  const remove = async documentId => {
    setRemoving(documentId);
    setFailure(null);
    try {
      await removeCaseDocument(id, documentId);
      await changed();
      // The button that had the focus is gone.
      listRef.current?.focus();
    } catch (caught) {
      setFailure(apiErrorMessage(caught, t));
    } finally {
      setRemoving(null);
    }
  };

  const locked = active || Boolean(upload) || Boolean(removing) || importing;
  const heading = 'text-base font-semibold text-fg-strong';
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <Link
          to="/investigations"
          className="inline-flex items-center gap-1.5 text-sm text-fg-muted hover:text-fg"
        >
          <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
          {t('investigation.page.back', 'All cases')}
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-60">
            <h1 className="text-2xl font-semibold break-words text-fg-strong">{record.title}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              {record.reference && <span className="break-words">{record.reference}</span>}
              <Badge tone={STATUS_TONES[record.status]}>
                {t(`investigation.status.${record.status}`, record.status)}
              </Badge>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {onShowResult && (
              <Button variant="secondary" onClick={onShowResult}>
                {t('investigation.setup.showResult', 'Open the result')}
              </Button>
            )}
            <Button variant="ghost" className="max-sm:-ml-3" onClick={onDelete}>
              <TrashIcon className="h-4 w-4" aria-hidden="true" />
              {t('investigation.delete.confirm', 'Delete case')}
            </Button>
          </div>
        </div>

        {active ? (
          <Progress record={record} onStop={onStop} stopping={busy === 'stop'} />
        ) : (
          <EndOfRun record={record} />
        )}
        {error && (
          <Spoken onAppear className="mt-4 text-sm text-danger">
            {error}
          </Spoken>
        )}

        <section className="mt-8" aria-labelledby="case-documents">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="case-documents" ref={listRef} tabIndex={-1} className={heading}>
              {t('investigation.documentCount', {
                count: record.documentCount,
                defaultValue: '{{count}} documents'
              })}
            </h2>
            {!active && (
              <Button
                variant={record.documentCount ? 'secondary' : 'primary'}
                loading={Boolean(upload)}
                disabled={locked}
                onClick={() => fileRef.current?.click()}
              >
                <ArrowUpTrayIcon className="h-4 w-4" aria-hidden="true" />
                {t('investigation.setup.upload', 'Add files')}
              </Button>
            )}
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              accept={ACCEPT}
              aria-label={t('investigation.setup.upload', 'Add files')}
              onChange={event => {
                const files = [...event.target.files];
                event.target.value = '';
                if (files.length) addFiles(files);
              }}
            />
          </div>
          <p className="mt-1 text-sm text-fg-muted">
            {t(
              'investigation.setup.fileTypes',
              'PDF, Word (.docx), text, email (.eml), or a ZIP with a load file.'
            )}
          </p>
          <Spoken className="mt-2 text-sm text-fg-muted empty:hidden">
            {upload &&
              t('investigation.setup.uploading', {
                ...upload,
                interpolation: { escapeValue: false },
                defaultValue: 'Reading {{name}} ({{done}} of {{total}})…'
              })}
          </Spoken>
          {failure && (
            <Spoken onAppear className="mt-2 text-sm text-danger">
              {failure}
            </Spoken>
          )}
          {skipped.length > 0 && (
            <Spoken onAppear as="div" className="mt-2 text-sm text-danger">
              <p>{t('investigation.setup.skipped', 'These were not added:')}</p>
              <ul className="mt-1 list-disc pl-5">
                {skipped.map(({ name, reason }, index) => (
                  <li key={index} className="break-words">
                    <strong className="font-medium">{name}</strong>: {reason}
                  </li>
                ))}
              </ul>
            </Spoken>
          )}
          {record.canImportFromIFinder && !active && (
            <IFinderImport
              id={id}
              disabled={locked}
              importing={importing}
              onImporting={setImporting}
              onImported={answer => {
                setSkipped(
                  answer.skipped.map(({ name, code }) => ({ name, reason: reasonOf(code) }))
                );
                return changed();
              }}
            />
          )}
          {!documents && !failure && <LoadingSpinner message={t('common.loading', 'Loading...')} />}
          {documents?.length === 0 && (
            <EmptyText>
              {t('investigation.setup.empty', 'The case has no documents yet.')}
            </EmptyText>
          )}
          {documents?.length > 0 && (
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {documents.map(document => (
                <li key={document.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="w-10 shrink-0 text-fg-tertiary">{document.id}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-fg">{document.title}</span>
                    <span className="block text-xs text-fg-tertiary">{factsOf(document, t)}</span>
                  </span>
                  {!active && (
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={locked}
                      loading={removing === document.id}
                      aria-label={t('investigation.setup.remove', {
                        title: document.title,
                        interpolation: { escapeValue: false },
                        defaultValue: 'Remove {{title}} from the case'
                      })}
                      onClick={() => remove(document.id)}
                    >
                      <TrashIcon className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {!active && (
          <StartRun
            record={record}
            disabled={!record.documentCount || locked}
            starting={busy === 'run'}
            onRun={onRun}
          />
        )}
      </div>
    </div>
  );
}

function factsOf(document, t) {
  return [
    document.pagesKnown
      ? t('investigation.setup.pageCount', {
          count: document.pageCount,
          defaultValue: '{{count}} pages'
        })
      : t('investigation.setup.noPages', 'without page numbers'),
    document.source === 'ifinder' && 'iFinder',
    document.emptyPages > 0 &&
      t('investigation.setup.emptyPages', {
        count: document.emptyPages,
        defaultValue: '{{count}} pages without text'
      }),
    document.truncated && t('investigation.setup.truncated', 'read only in part')
  ]
    .filter(Boolean)
    .join(' · ');
}

function Progress({ record, onStop, stopping }) {
  const { t } = useTranslation();
  const step = record.status === 'queued' ? 'queued' : record.step || 'documents';
  const { done, total } = record.progress || {};
  const label = t(`investigation.steps.${step}`, step);
  return (
    <div className="mt-6 rounded-control border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium text-fg">
          <Spoken as="span">{label}</Spoken>
          {total > 0 &&
            ' ' +
              t('investigation.setup.progress', {
                done,
                total,
                defaultValue: '{{done}} of {{total}}'
              })}
        </p>
        <Button size="sm" variant="secondary" loading={stopping} onClick={onStop}>
          {t('investigation.setup.stop', 'Stop')}
        </Button>
      </div>
      <progress
        aria-label={label}
        className="mt-3 block h-2 w-full appearance-none overflow-hidden rounded-full bg-subtle-strong [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-subtle-strong [&::-webkit-progress-value]:bg-primary"
        {...(total > 0 ? { value: done, max: total } : {})}
      />
      <p className="mt-2 text-sm text-fg-muted">
        {t(
          'investigation.setup.wait',
          'This takes minutes to hours, depending on the number of pages. You can leave this page; the run goes on.'
        )}
      </p>
    </div>
  );
}

/** Why the last run has no result. */
function EndOfRun({ record }) {
  const { t } = useTranslation();
  if (!['failed', 'cancelled', 'paused'].includes(record.status)) return null;
  const text = {
    paused: () =>
      t(
        'investigation.setup.paused',
        'A usage limit is reached. Start the run again later, and it goes on where it stopped.'
      ),
    cancelled: () => t('investigation.setup.cancelled', 'The run was stopped.'),
    failed: () =>
      t(
        `apiErrors.${record.error?.code}`,
        t('investigation.setup.failed', 'The run did not finish. Try again.')
      )
  }[record.status]();
  return (
    <Spoken
      onAppear
      className={`mt-6 border-l-2 pl-3 text-sm ${
        record.status === 'failed' ? 'border-danger text-danger' : 'border-line-control text-fg'
      }`}
    >
      {text}
    </Spoken>
  );
}

function StartRun({ record, disabled, starting, onRun }) {
  const { t, i18n } = useTranslation();
  const selectId = useId();
  const [models, setModels] = useState(null);
  const [modelId, setModelId] = useState(record.modelId || '');
  useEffect(() => {
    let left = false;
    fetchModels()
      .then(list => !left && setModels(Array.isArray(list) ? list : []))
      .catch(() => !left && setModels([]));
    return () => {
      left = true;
    };
  }, []);
  const chosen = models?.some(({ id }) => id === modelId)
    ? modelId
    : models?.length === 1
      ? models[0].id
      : '';

  return (
    <section className="mt-8 border-t border-line pt-6">
      <h2 className="text-base font-semibold text-fg-strong">
        {t('investigation.setup.runTitle', 'Read the case')}
      </h2>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-60 sm:max-w-sm">
          <label htmlFor={selectId} className="mb-1 block text-sm font-medium text-fg">
            {t('investigation.setup.model', 'Model')}
          </label>
          <select
            id={selectId}
            value={chosen}
            onChange={event => setModelId(event.target.value)}
            aria-describedby={`${selectId}-hint`}
            className={`min-h-9 w-full ${FIELD_CLASS}`}
          >
            <option value="" disabled>
              {t('investigation.setup.chooseModel', 'Choose a model')}
            </option>
            {(models || []).map(model => (
              <option key={model.id} value={model.id}>
                {getLocalizedContent(model.name, i18n.language) || model.id}
              </option>
            ))}
          </select>
        </div>
        <Button disabled={disabled || !chosen} loading={starting} onClick={() => onRun(chosen)}>
          {record.hasResult
            ? t('investigation.setup.runAgain', 'Read the case again')
            : t('investigation.setup.run', 'Start')}
        </Button>
      </div>
      <p id={`${selectId}-hint`} className="mt-2 text-sm text-fg-muted">
        {models?.length === 0
          ? t('investigation.setup.noModels', 'You may not use any model. Ask your administrator.')
          : t(
              'investigation.setup.modelHint',
              'Only a model that runs in your organization is accepted, unless your administrator allows others.'
            )}
      </p>
    </section>
  );
}

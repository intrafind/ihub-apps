// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_MAX_FILE_SIZE_MB,
  FORMAT_NAMES,
  PDF_TRANSLATION_FEATURE,
  formatsOf
} from '../../../../../shared/documentTranslation/translation.js';
import {
  fetchDocumentTranslations,
  uploadForTranslation
} from '../../../api/endpoints/documentTranslations';
import { buttonClassName } from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { useFeatureFlags } from '../../../shared/hooks/useFeatureFlags';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import TranslationHeader from './TranslationHeader';
import TranslationList from './TranslationList';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** The place a file is dropped on, or picked with the button in it. */
function DropZone({ formats, maxMB, busy, onFile }) {
  const { t } = useTranslation();
  const hintId = useId();
  const [isOver, setIsOver] = useState(false);

  const drop = event => {
    event.preventDefault();
    setIsOver(false);
    const [file] = event.dataTransfer.files;
    if (file && !busy) onFile(file);
  };

  return (
    <div
      onDragOver={event => {
        event.preventDefault();
        setIsOver(true);
      }}
      onDragLeave={() => setIsOver(false)}
      onDrop={drop}
      data-testid="translation-drop-zone"
      className={`flex flex-col items-center gap-3 rounded-card border-2 border-dashed px-4 py-12 text-center ${
        isOver ? 'border-primary bg-subtle' : 'border-line-control'
      }`}
    >
      <Icon name="upload" size="xl" className="text-fg-muted" />
      <p className="font-medium text-fg">
        {t(busy ? 'documentTranslation.start.reading' : 'documentTranslation.start.drop')}
      </p>
      <input
        id={`${hintId}-file`}
        type="file"
        accept={formats.map(format => `.${format}`).join(',')}
        aria-describedby={hintId}
        disabled={busy}
        className="peer sr-only"
        onChange={event => {
          const [file] = event.target.files;
          // The same file can be picked again after a refusal.
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
      <label
        htmlFor={`${hintId}-file`}
        aria-disabled={busy}
        className={buttonClassName({
          className:
            'cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-focus peer-focus-visible:ring-offset-2'
        })}
      >
        {t('documentTranslation.start.choose')}
      </label>
      <p id={hintId} className="text-sm text-fg-muted">
        {t('documentTranslation.start.limits', {
          formats: formats.map(format => FORMAT_NAMES[format]).join(' · '),
          maxMB
        })}
      </p>
    </div>
  );
}

/** The first screen: a place for a file, and the earlier translations. */
function TranslationStart({ app, onOpen }) {
  const { t, i18n } = useTranslation();
  const [records, setRecords] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const { maxFileSizeMB = DEFAULT_MAX_FILE_SIZE_MB } = app.translationConfig || {};
  const formats = formatsOf(
    app.translationConfig,
    useFeatureFlags().isEnabled(PDF_TRANSLATION_FEATURE, false)
  );

  useEffect(() => {
    const abort = new AbortController();
    fetchDocumentTranslations(app.id, { signal: abort.signal })
      .then(setRecords)
      // The list is not needed to translate a file.
      .catch(() => {});
    return () => abort.abort();
  }, [app.id]);

  const upload = async file => {
    setError(null);
    if (file.size > maxFileSizeMB * 1024 * 1024) {
      setError(t('apiErrors.TRANSLATION_FILE_TOO_LARGE', { maxMB: maxFileSizeMB }));
      return;
    }
    setBusy(true);
    try {
      const { id } = await uploadForTranslation(app.id, file);
      onOpen(id);
    } catch (cause) {
      setError(apiErrorMessage(cause, t, t('documentTranslation.failed')));
      setBusy(false);
    }
  };

  return (
    <>
      <TranslationHeader
        app={app}
        title={getLocalizedContent(app.name, i18n.language)}
        subtitle={t('documentTranslation.start.intro')}
      />
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-control border border-danger px-4 py-3 text-sm text-fg">
            <Icon name="x-circle" size="sm" className="mt-0.5 shrink-0 text-danger" />
            <AnnouncedError message={error} className="min-w-0 break-words" />
          </div>
        )}
        <DropZone formats={formats} maxMB={maxFileSizeMB} busy={busy} onFile={upload} />
        {records && <TranslationList records={records} onOpen={onOpen} />}
      </div>
    </>
  );
}

export default TranslationStart;

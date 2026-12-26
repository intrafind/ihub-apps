// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import {
  isActiveTranslation,
  TRANSLATION_STATUSES
} from '../../../../shared/documentTranslation/translation.js';
import { deleteTranslation } from '../../api/endpoints/documentTranslations';
import ConfirmDialog from '../../shared/components/ConfirmDialog';
import LoadingSpinner from '../../shared/components/LoadingSpinner';
import { languageNamer } from '../../shared/utils/languageName';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../utils/localizeContent';
import DownloadButton from './components/DownloadButton';
import OpenPlacesBadge from './components/OpenPlacesBadge';
import TranslationHeader from './components/TranslationHeader';
import TranslationOptions from './components/TranslationOptions';
import TranslationProgress from './components/TranslationProgress';
import TranslationResult from './components/TranslationResult';
import TranslationReview from './components/TranslationReview';
import TranslationStart from './components/TranslationStart';
import TranslationStopped from './components/TranslationStopped';
import { useTranslationRecord } from './hooks/useTranslationRecord';
import AnnouncedError from '../../shared/components/AnnouncedError';

/** Which screen shows a translation. */
function screenOf({ status }, view) {
  if (status === 'ready') return 'options';
  if (isActiveTranslation(status)) return 'progress';
  if (status === 'done') return view === 'review' ? 'review' : 'result';
  return TRANSLATION_STATUSES.includes(status) ? 'stopped' : 'result';
}

const SCREENS = {
  options: TranslationOptions,
  progress: TranslationProgress,
  result: TranslationResult,
  review: TranslationReview,
  stopped: TranslationStopped
};

/** `English → German`; without a known original only the target. */
function languagesOf({ sourceLanguage, targetLanguage }, { t, i18n }) {
  if (!targetLanguage) return null;
  const nameOf = languageNamer(i18n.language);
  return sourceLanguage
    ? `${nameOf(sourceLanguage)} → ${nameOf(targetLanguage)}`
    : t('documentTranslation.target', { language: nameOf(targetLanguage) });
}

/** One translation: what to choose, how far it is, what came out, and the check of its texts. */
function TranslationPage({ app, id, view, onOpen }) {
  const { t, i18n } = useTranslation();
  const { record, error, setRecord } = useTranslationRecord(id);
  const [deletion, setDeletion] = useState(null);

  const remove = async () => {
    setDeletion({ busy: true });
    try {
      await deleteTranslation(id);
      onOpen(null);
    } catch (cause) {
      setDeletion({ error: apiErrorMessage(cause, t, t('documentTranslation.failed')) });
    }
  };

  if (!record) {
    return (
      <>
        <TranslationHeader
          app={app}
          title={getLocalizedContent(app.name, i18n.language)}
          onBack={() => onOpen(null)}
        />
        <div className="p-8 text-center">
          {error ? (
            <AnnouncedError
              className="text-fg"
              message={apiErrorMessage(error, t, t('documentTranslation.failed'))}
            />
          ) : (
            <LoadingSpinner />
          )}
        </div>
      </>
    );
  }

  const screen = screenOf(record, view);
  const Screen = SCREENS[screen];
  return (
    <>
      <TranslationHeader
        app={app}
        title={record.name}
        subtitle={languagesOf(record, { t, i18n })}
        screen={screen}
        onBack={() => (screen === 'review' ? onOpen(id) : onOpen(null))}
      >
        {screen === 'review' && (
          <div className="flex flex-wrap items-center gap-3">
            <OpenPlacesBadge open={record.counts?.open || 0} />
            <DownloadButton record={record} />
          </div>
        )}
      </TranslationHeader>
      <Screen
        app={app}
        record={record}
        onChange={setRecord}
        onOpen={onOpen}
        onDelete={() => setDeletion({})}
      />
      <ConfirmDialog
        isOpen={Boolean(deletion)}
        danger
        irreversible
        title={t('documentTranslation.delete.title', { name: record.name })}
        message={t('documentTranslation.delete.message')}
        confirmLabel={t('documentTranslation.delete.confirm')}
        busy={deletion?.busy}
        error={deletion?.error}
        onConfirm={remove}
        onDeny={() => setDeletion(null)}
      />
    </>
  );
}

/**
 * An app of the type `translation`: a person uploads a file, picks a language,
 * and gets the file back in it. Each translation has its own address
 * (`?translation=<id>`, its check `&view=review`), so it can be opened again.
 */
function TranslationApp({ app }) {
  const [params, setParams] = useSearchParams();
  const id = params.get('translation');
  const open = useCallback(
    (translationId, view) =>
      setParams(translationId ? { translation: translationId, ...(view ? { view } : {}) } : {}),
    [setParams]
  );
  return (
    <div
      className="flex h-full max-h-full min-h-0 flex-1 flex-col overflow-y-auto bg-surface"
      data-testid="translation-app"
    >
      {id ? (
        <TranslationPage key={id} app={app} id={id} view={params.get('view')} onOpen={open} />
      ) : (
        <TranslationStart app={app} onOpen={open} />
      )}
    </div>
  );
}

export default TranslationApp;

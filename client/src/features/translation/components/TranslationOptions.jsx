// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_TARGET_LANGUAGES,
  canWriteIn
} from '../../../../../shared/documentTranslation/translation.js';
import { startTranslation } from '../../../api/endpoints/documentTranslations';
import { fetchModels } from '../../../api/endpoints/models';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { languageNamer } from '../../../shared/utils/languageName';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { partKey } from '../utils/parts';
import DeleteLine from './DeleteLine';
import AnnouncedError from '../../../shared/components/AnnouncedError';

const FIELD =
  'mt-1 w-full rounded-control border border-line-control bg-surface px-3 py-2 text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';

const storageKey = appId => `documentTranslation.target.${appId}`;

/** The language of the last translation in this app. */
function lastTarget(appId, languages) {
  try {
    const last = localStorage.getItem(storageKey(appId));
    return languages.includes(last) ? last : '';
  } catch {
    return '';
  }
}

function rememberTarget(appId, language) {
  try {
    localStorage.setItem(storageKey(appId), language);
  } catch {
    // Without storage the person picks it again.
  }
}

function LanguageField({ label, value, onChange, languages, first, error }) {
  const { i18n } = useTranslation();
  const id = useId();
  const nameOf = languageNamer(i18n.language);
  const options = languages
    .map(code => ({ code, name: nameOf(code) }))
    .toSorted((a, b) => a.name.localeCompare(b.name, i18n.language));
  return (
    <div className="flex-1 basis-56">
      <label htmlFor={id} className="text-sm font-medium text-fg">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={event => onChange(event.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        className={FIELD}
      >
        <option value="">{first}</option>
        {options.map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
      {error && (
        <AnnouncedError id={`${id}-error`} className="mt-1 text-sm text-danger" message={error} />
      )}
    </div>
  );
}

/** The name of the model that gets the text, once the models are known. */
function useModelName(modelId) {
  const { i18n } = useTranslation();
  const [name, setName] = useState(null);
  useEffect(() => {
    let isCurrent = true;
    fetchModels()
      .then(models => {
        const model = models.find(({ id }) => id === modelId);
        if (isCurrent && model) setName(getLocalizedContent(model.name, i18n.language) || modelId);
      })
      .catch(() => {});
    return () => {
      isCurrent = false;
    };
  }, [modelId, i18n.language]);
  return name;
}

/** A file that was read: pick the language, see where the text goes, start. */
function TranslationOptions({ app, record, onChange, onDelete }) {
  const { t } = useTranslation();
  const acknowledgement = useAiAcknowledgement();
  const languages = app.translationConfig?.targetLanguages || DEFAULT_TARGET_LANGUAGES;
  const targets = languages.filter(language => canWriteIn(record.format, language));
  const [target, setTarget] = useState(() => lastTarget(app.id, targets));
  const [source, setSource] = useState('');
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const modelName = useModelName(record.modelId);

  const start = async event => {
    event.preventDefault();
    setMissing(!target);
    if (!target) return;
    setBusy(true);
    setError(null);
    const run = () =>
      startTranslation(record.id, { targetLanguage: target, sourceLanguage: source });
    try {
      const started = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(run)
        : await run();
      // Without the confirmation nothing was sent.
      if (!started) {
        setBusy(false);
        return;
      }
      rememberTarget(app.id, target);
      onChange(started);
    } catch (cause) {
      setError(apiErrorMessage(cause, t, t('documentTranslation.failed')));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={start} noValidate className="mx-auto w-full max-w-3xl px-4 py-8">
      <p className="text-fg" data-testid="translation-holds">
        {[
          t(partKey(record.format, 'count'), { count: record.parts }),
          t('documentTranslation.texts', { count: record.segments }),
          t('documentTranslation.words', { count: record.words })
        ].join(' · ')}
      </p>
      <div className="mt-6 flex flex-wrap gap-4">
        <LanguageField
          label={t('documentTranslation.options.from')}
          first={t('documentTranslation.options.detect')}
          languages={languages}
          value={source}
          onChange={setSource}
        />
        <LanguageField
          label={t('documentTranslation.options.to')}
          first={t('documentTranslation.options.pick')}
          languages={targets}
          value={target}
          onChange={language => {
            setTarget(language);
            setMissing(false);
          }}
          error={missing ? t('documentTranslation.options.missing') : null}
        />
      </div>
      {record.format === 'pdf' && (
        <p className="mt-6 flex items-start gap-2 text-sm text-fg-muted">
          <Icon name="information-circle" size="sm" className="mt-0.5 shrink-0" />
          {t('documentTranslation.options.pdf')}
        </p>
      )}
      <p className="mt-6 text-sm text-fg-muted">
        {modelName
          ? t('documentTranslation.options.model', { model: modelName })
          : t('documentTranslation.options.anyModel')}
      </p>
      {error && <AnnouncedError className="mt-4 text-sm text-danger" message={error} />}
      <Button type="submit" loading={busy} className="mt-4">
        {t('documentTranslation.options.start')}
      </Button>
      <DeleteLine record={record} onDelete={onDelete} />
    </form>
  );
}

export default TranslationOptions;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createRepair, fetchRepairs } from '../../../api/endpoints/accessibilityRepairs';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Badge from '../../../shared/components/Badge';
import Button, { buttonClassName } from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import TranslationHeader from '../../translation/components/TranslationHeader';
import LanguageSelect from './LanguageSelect';

const TONES = { done: 'success', running: 'info', queued: 'info', failed: 'danger' };
const isTaken = ({ name }) => /\.(pdf|zip)$/i.test(name);

/** The place files are dropped on, or picked with the button in it. */
function DropZone({ percent, onFiles }) {
  const { t } = useTranslation();
  const id = useId();
  const [isOver, setIsOver] = useState(false);
  const isBusy = percent !== null;
  const take = list => {
    const files = [...list];
    if (files.length && !isBusy) onFiles(files);
  };
  const said = () => {
    if (!isBusy) return t('accessibilityRepair.start.drop');
    return percent < 100
      ? t('accessibilityRepair.start.uploading', { percent })
      : t('accessibilityRepair.start.unpacking');
  };
  return (
    <div
      onDragOver={event => {
        event.preventDefault();
        setIsOver(true);
      }}
      onDragLeave={() => setIsOver(false)}
      onDrop={event => {
        event.preventDefault();
        setIsOver(false);
        take(event.dataTransfer.files);
      }}
      data-testid="repair-drop-zone"
      className={`flex flex-col items-center gap-3 rounded-card border-2 border-dashed px-4 py-12 text-center ${
        isOver ? 'border-primary bg-subtle' : 'border-line-control'
      }`}
    >
      <Icon name="upload" size="xl" className="text-fg-muted" />
      <p id={`${id}-state`} className="font-medium text-fg">
        {said()}
      </p>
      {isBusy && (
        <progress
          max={100}
          value={percent < 100 ? percent : undefined}
          aria-labelledby={`${id}-state`}
          className="w-full max-w-xs"
        />
      )}
      <input
        id={`${id}-files`}
        type="file"
        multiple
        accept=".pdf,.zip"
        aria-describedby={id}
        // Not `disabled`: the focus stays here when the upload fails.
        aria-disabled={isBusy}
        onClick={event => isBusy && event.preventDefault()}
        className="peer sr-only"
        onChange={event => {
          const { files } = event.target;
          take(files);
          // The same file can be picked again after a refusal.
          event.target.value = '';
        }}
      />
      <label
        htmlFor={`${id}-files`}
        aria-disabled={isBusy}
        className={buttonClassName({
          className:
            'cursor-pointer peer-focus-visible:outline-hidden peer-focus-visible:ring-2 peer-focus-visible:ring-focus peer-focus-visible:ring-offset-2'
        })}
      >
        {t('accessibilityRepair.start.choose')}
      </label>
      <p id={id} className="text-sm text-fg-muted">
        {t('accessibilityRepair.start.hint')}
      </p>
    </div>
  );
}

/** What a person repaired before, until it is deleted. */
function RepairList({ repairs, onOpen }) {
  const { t, i18n } = useTranslation();
  const dateOf = value =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(value));
  return (
    <section className="mt-10" aria-labelledby="repair-list-heading">
      <h2 id="repair-list-heading" className="text-base font-semibold text-fg">
        {t('accessibilityRepair.list.title')}
      </h2>
      {repairs.length === 0 ? (
        <p className="mt-2 text-sm text-fg-muted">{t('accessibilityRepair.list.empty')}</p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-control border border-line">
          {repairs.map(({ id, name, status, counts, expiresAt }) => (
            <li
              key={id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
              data-testid="repair-list-item"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-words font-medium text-fg">{name}</p>
                <p className="text-sm text-fg-muted">
                  {t('accessibilityRepair.files', { count: counts.files })} ·{' '}
                  {t('accessibilityRepair.list.until', { date: dateOf(expiresAt) })}
                </p>
              </div>
              <Badge tone={TONES[status]}>{t(`accessibilityRepair.status.${status}`)}</Badge>
              {counts.needsPerson > 0 && (
                <Badge tone="warning">
                  {t('accessibilityRepair.list.toCheck', { count: counts.needsPerson })}
                </Badge>
              )}
              <Button variant="secondary" size="sm" onClick={() => onOpen({ repair: id })}>
                {t('accessibilityRepair.list.open', { name })}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Something a model may do, with a line that says what it means. */
function ModelChoice({ name, hint, checked, onChange }) {
  const hintId = useId();
  return (
    <div>
      <label className="flex items-start gap-2 text-sm font-medium text-fg">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={checked}
          onChange={event => onChange(event.target.checked)}
          aria-describedby={hintId}
        />
        {name}
      </label>
      <p id={hintId} className="mt-1 text-sm text-fg-muted">
        {hint}
      </p>
    </div>
  );
}

/** The first screen: a place for files, some choices, and the earlier repairs. */
function RepairStart({ app, onOpen }) {
  const { t, i18n } = useTranslation();
  const [repairs, setRepairs] = useState(null);
  const [error, setError] = useState(null);
  /** The same refusal a second time is a new message. */
  const refuse = message => setError({ message, at: Date.now() });
  const [percent, setPercent] = useState(null);
  const [language, setLanguage] = useState('');
  const [describePictures, setDescribePictures] = useState(true);
  const [reviewPages, setReviewPages] = useState(true);
  const announce = useAnnounce();
  /** The start of the upload and the wait after it are said, not every percent. */
  const step = percent === null ? null : percent < 100 ? 'uploading' : 'unpacking';
  useEffect(() => {
    if (step) announce(t(`accessibilityRepair.start.${step}`, { percent: 0 }));
  }, [step, announce, t]);

  useEffect(() => {
    const abort = new AbortController();
    fetchRepairs({ signal: abort.signal })
      .then(setRepairs)
      // The list is not needed to repair a file.
      .catch(() => {});
    return () => abort.abort();
  }, []);

  const upload = async files => {
    setError(null);
    if (!files.every(isTaken)) {
      refuse(t('accessibilityRepair.start.wrongType'));
      return;
    }
    setPercent(0);
    try {
      const { id } = await createRepair({
        files,
        appId: app.id,
        language,
        describePictures,
        reviewPages,
        onProgress: setPercent
      });
      onOpen({ repair: id });
    } catch (cause) {
      refuse(apiErrorMessage(cause, t, t('accessibilityRepair.failed')));
      setPercent(null);
    }
  };

  return (
    <>
      <TranslationHeader
        app={app}
        title={getLocalizedContent(app.name, i18n.language)}
        subtitle={t('accessibilityRepair.start.intro')}
      />
      <div className="mx-auto w-full max-w-3xl px-4 py-8">
        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-control border border-danger px-4 py-3 text-sm text-fg">
            <Icon name="x-circle" size="sm" className="mt-0.5 shrink-0 text-danger" />
            <AnnouncedError
              key={error.at}
              message={error.message}
              className="min-w-0 break-words"
            />
          </div>
        )}
        {/* Before the files: the repair starts with the upload. */}
        <div className="mb-6 space-y-4">
          <LanguageSelect
            label={t('accessibilityRepair.start.language')}
            empty={t('accessibilityRepair.start.detect')}
            value={language}
            onChange={setLanguage}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <ModelChoice
              name={t('accessibilityRepair.start.describe')}
              hint={t('accessibilityRepair.start.describeHint')}
              checked={describePictures}
              onChange={setDescribePictures}
            />
            <ModelChoice
              name={t('accessibilityRepair.start.review')}
              hint={t('accessibilityRepair.start.reviewHint')}
              checked={reviewPages}
              onChange={setReviewPages}
            />
          </div>
        </div>
        <DropZone percent={percent} onFiles={upload} />
        {repairs && <RepairList repairs={repairs} onOpen={onOpen} />}
      </div>
    </>
  );
}

export default RepairStart;

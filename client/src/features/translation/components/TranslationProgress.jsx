// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cancelTranslation } from '../../../api/endpoints/documentTranslations';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import AnnouncedError from '../../../shared/components/AnnouncedError';

const STEPS = ['read', 'translate', 'write'];

/** The step a translation is at; `-1` while it waits for its turn. */
function currentStep({ status, step }) {
  if (status === 'queued') return -1;
  return step === 'writing' ? 2 : 1;
}

function StepIcon({ state }) {
  if (state === 'done') return <Icon name="check-circle" size="md" className="text-success" />;
  if (state === 'now') {
    return <Icon name="refresh" size="md" className="text-fg motion-safe:animate-spin" />;
  }
  return <span className="m-0.5 block h-5 w-5 rounded-full border-2 border-line-control" />;
}

/** How far a translation is. It goes on when the person leaves the page. */
function TranslationProgress({ record, onChange, onOpen }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [stop, setStop] = useState({});
  const step = currentStep(record);
  const { done = 0, total = 0 } = record.progress || {};
  const said = t(
    step < 0
      ? 'documentTranslation.progress.waiting'
      : `documentTranslation.progress.${STEPS[step]}`
  );

  // Each step, not each text.
  useEffect(() => announce(said), [announce, said]);

  const cancel = async () => {
    setStop({ busy: true });
    try {
      onChange(await cancelTranslation(record.id));
    } catch (error) {
      setStop({ error: apiErrorMessage(error, t, t('documentTranslation.failed')) });
    }
  };

  const stateOf = index => {
    if (index < step || index === 0) return 'done';
    return index === step ? 'now' : 'later';
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8" data-testid="translation-progress">
      <h2 className="text-xl font-semibold text-fg">
        {t(
          step < 0 ? 'documentTranslation.progress.waiting' : 'documentTranslation.progress.title'
        )}
      </h2>
      <div
        role="progressbar"
        aria-label={t('documentTranslation.progress.title')}
        aria-valuemin={0}
        aria-valuemax={total || 1}
        aria-valuenow={done}
        aria-valuetext={t('documentTranslation.progress.count', { done, total })}
        className="mt-6 h-2 overflow-hidden rounded-full bg-subtle-strong"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${total ? (100 * done) / total : 0}%` }}
        />
      </div>
      <ol className="mt-6 space-y-3">
        {STEPS.map((name, index) => (
          <li key={name} className="flex items-start gap-3 text-fg">
            <span aria-hidden="true" className="mt-0.5 shrink-0">
              <StepIcon state={stateOf(index)} />
            </span>
            <span>
              {t(`documentTranslation.progress.${name}`)}
              {name === 'translate' && total > 0 && (
                <span className="block text-sm text-fg-muted">
                  {t('documentTranslation.progress.count', { done, total })}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-6 text-sm text-fg-muted">{t('documentTranslation.progress.leave')}</p>
      {stop.error && <AnnouncedError className="mt-2 text-sm text-danger" message={stop.error} />}
      <div className="mt-6 flex flex-wrap gap-3">
        <Button variant="secondary" loading={stop.busy} onClick={cancel}>
          {t('documentTranslation.progress.stop')}
        </Button>
        <Button variant="ghost" onClick={() => onOpen(null)}>
          {t('documentTranslation.progress.another')}
        </Button>
      </div>
      <p className="mt-2 text-sm text-fg-muted">{t('documentTranslation.progress.stopHint')}</p>
    </div>
  );
}

export default TranslationProgress;

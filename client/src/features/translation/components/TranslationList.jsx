// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import { languageNamer } from '../../../shared/utils/languageName';

const TONES = {
  done: 'success',
  running: 'info',
  queued: 'info',
  failed: 'danger',
  paused: 'warning',
  cancelled: 'neutral',
  ready: 'neutral'
};

/** What a person translated before, until it is deleted. */
function TranslationList({ records, onOpen }) {
  const { t, i18n } = useTranslation();
  const nameOf = languageNamer(i18n.language);
  const dateOf = value =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(value));
  return (
    <section className="mt-10" aria-labelledby="translation-list-heading">
      <h2 id="translation-list-heading" className="text-base font-semibold text-fg">
        {t('documentTranslation.list.title')}
      </h2>
      {records.length === 0 ? (
        <p className="mt-2 text-sm text-fg-muted">{t('documentTranslation.list.empty')}</p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-control border border-line">
          {records.map(record => (
            <li
              key={record.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
              data-testid="translation-list-item"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-words font-medium text-fg">{record.name}</p>
                <p className="text-sm text-fg-muted">
                  {[
                    record.targetLanguage &&
                      t('documentTranslation.target', { language: nameOf(record.targetLanguage) }),
                    t('documentTranslation.list.until', { date: dateOf(record.expiresAt) })
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Badge tone={TONES[record.status]}>
                {t(`documentTranslation.status.${record.status}`)}
              </Badge>
              {record.counts?.open > 0 && (
                <Badge tone="warning">
                  {t('documentTranslation.review.left', { count: record.counts.open })}
                </Badge>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onOpen(record.id)}
                aria-label={t('documentTranslation.list.openNamed', { name: record.name })}
              >
                {t('documentTranslation.list.open')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default TranslationList;

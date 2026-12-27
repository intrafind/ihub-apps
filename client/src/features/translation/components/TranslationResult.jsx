// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { duplicateTranslation } from '../../../api/endpoints/documentTranslations';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import DeleteLine, { LinkButton } from './DeleteLine';
import DownloadButton from './DownloadButton';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** Kinds of content that stay as they are, in the order they are named. */
const LEFT_OUT = [
  'scannedPages',
  'pictures',
  'embedded',
  'charts',
  'diagrams',
  'comments',
  'documentComments',
  'boundTexts',
  'altTexts',
  'masterTexts',
  'pivotTables',
  'keptTexts',
  'unreadableTexts',
  'formFields',
  'signatures'
];

/** Findings of texts that are in the file as they were. */
const STAYED = ['untranslated', 'sameAsAnother', 'textDoesNotFit', 'textNotSet'];

const LOOKS = {
  good: { name: 'check-circle', className: 'text-success' },
  check: { name: 'exclamation-triangle', className: 'text-warning' },
  fact: { name: 'information-circle', className: 'text-fg-muted' }
};

function Fact({ look, title, children }) {
  const { name, className } = LOOKS[look];
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <Icon name={name} size="md" className={`mt-0.5 shrink-0 ${className}`} />
      <div className="min-w-0">
        <p className="text-fg">{title}</p>
        {children && <p className="text-sm text-fg-muted">{children}</p>}
      </div>
    </li>
  );
}

/** What came out, in facts: complete or not, what to check, what stayed as it was. */
function ResultFacts({ record }) {
  const { t } = useTranslation();
  const { open = 0, findings = {} } = record.counts || {};
  const total = record.segments;
  const missing = STAYED.reduce((sum, code) => sum + (findings[code] || 0), 0);
  const leftOut = LEFT_OUT.filter(name => record.leftOut?.[name] > 0).map(name =>
    t(`documentTranslation.leftOut.${name}`, { count: record.leftOut[name] })
  );
  return (
    <ul className="mt-6 divide-y divide-line rounded-control border border-line">
      <Fact
        look={missing ? 'check' : 'good'}
        title={
          missing
            ? t('documentTranslation.result.some', { done: total - missing, total })
            : t('documentTranslation.result.all', { count: total })
        }
      />
      {open > 0 && (
        <Fact look="check" title={t('documentTranslation.result.open', { count: open })}>
          {t('documentTranslation.result.openHint')}
        </Fact>
      )}
      {findings.textSmaller > 0 && (
        <Fact
          look="fact"
          title={t('documentTranslation.result.smaller', { count: findings.textSmaller })}
        />
      )}
      {record.leftOut?.comparedTexts > 0 && (
        <Fact look="check" title={t('documentTranslation.result.formulas')}>
          {t('documentTranslation.result.formulasHint')}
        </Fact>
      )}
      {record.leftOut?.contents > 0 && (
        <Fact look="fact" title={t('documentTranslation.result.contents')}>
          {t('documentTranslation.result.contentsHint')}
        </Fact>
      )}
      {leftOut.length > 0 && (
        <Fact look="fact" title={t('documentTranslation.result.leftOut')}>
          {leftOut.join(' · ')}
        </Fact>
      )}
    </ul>
  );
}

/** A finished translation: download it, or look at its open places first. */
function TranslationResult({ record, onOpen, onDelete }) {
  const { t } = useTranslation();
  const [again, setAgain] = useState({});
  const open = record.counts?.open || 0;

  const translateAgain = async () => {
    setAgain({ busy: true });
    try {
      onOpen((await duplicateTranslation(record.id)).id);
    } catch (error) {
      setAgain({ error: apiErrorMessage(error, t, t('documentTranslation.failed')) });
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8" data-testid="translation-result">
      <h2 className="text-xl font-semibold text-fg">{t('documentTranslation.result.title')}</h2>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          variant={open ? 'primary' : 'secondary'}
          className={open ? '' : 'order-2'}
          onClick={() => onOpen(record.id, 'review')}
        >
          {open
            ? t('documentTranslation.result.check', { count: open })
            : t('documentTranslation.result.look')}
        </Button>
        <DownloadButton record={record} variant={open ? 'secondary' : 'primary'} />
      </div>
      <ResultFacts record={record} />
      <p className="mt-6 flex items-start gap-2 text-sm text-fg-muted">
        <Icon name="sparkles" size="sm" className="mt-0.5 shrink-0" />
        {t('documentTranslation.result.byAi')}
      </p>
      {again.error && <AnnouncedError className="mt-3 text-sm text-danger" message={again.error} />}
      <DeleteLine record={record} onDelete={onDelete}>
        <LinkButton onClick={translateAgain} disabled={again.busy}>
          {t('documentTranslation.result.again')}
        </LinkButton>
      </DeleteLine>
    </div>
  );
}

export default TranslationResult;

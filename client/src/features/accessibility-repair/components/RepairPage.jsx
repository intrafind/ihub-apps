// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isActiveRepair } from '../../../../../shared/pdfAccessibility/repair.js';
import { apiErrorI18nKey } from '../../../../../shared/apiErrors.js';
import {
  cancelRepair,
  deleteRepair,
  downloadArchive,
  downloadReport,
  fetchRepair,
  resumeRepair
} from '../../../api/endpoints/accessibilityRepairs';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Button from '../../../shared/components/Button';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Icon from '../../../shared/components/Icon';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { LinkButton } from '../../translation/components/DeleteLine';
import TranslationHeader from '../../translation/components/TranslationHeader';
import { useKeptFocus } from '../hooks/useKeptFocus';
import { useServerState } from '../hooks/useServerState';
import DownloadButton from './DownloadButton';
import FileTable from './FileTable';
import Loading from './Loading';

const isMoving = ({ status }) => isActiveRepair(status);

/** The files the server has open right now, and where it is in them. */
function CurrentFiles({ files }) {
  const { t } = useTranslation();
  if (!files.length) return null;
  return (
    <div className="mt-4">
      <h3 className="text-sm font-medium text-fg">{t('accessibilityRepair.progress.now')}</h3>
      <ul className="mt-1 space-y-1 text-sm text-fg-muted">
        {files.map(({ id, path, step, page, pages }) => (
          <li key={id} className="break-words">
            <span className="text-fg">{path}</span>: {t(`accessibilityRepair.steps.${step}`)}
            {['read', 'recognise', 'review'].includes(step) &&
              page > 0 &&
              ` · ${t('accessibilityRepair.file.pageOf', { page, pages })}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RepairProgress({ headingRef, record, onStop, busy }) {
  const { t } = useTranslation();
  const { files: total, waiting, running } = record.counts;
  const done = total - waiting - running;
  const said =
    record.status === 'queued'
      ? t('accessibilityRepair.progress.waiting')
      : t('accessibilityRepair.progress.files', { done, total });
  return (
    <section data-testid="repair-progress" aria-labelledby="repair-state">
      <h2
        ref={headingRef}
        id="repair-state"
        tabIndex={-1}
        className="text-xl font-semibold text-fg focus:outline-hidden"
      >
        {said}
      </h2>
      <div
        role="progressbar"
        aria-labelledby="repair-state"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={said}
        className="mt-4 h-2 overflow-hidden rounded-full bg-subtle-strong forced-colors:border"
      >
        <div
          className="h-full rounded-full bg-primary motion-safe:transition-[width] forced-colors:bg-[color:Highlight]"
          style={{ width: `${(100 * done) / total}%` }}
        />
      </div>
      <CurrentFiles files={record.current} />
      <p className="mt-4 text-sm text-fg-muted">{t('accessibilityRepair.progress.leave')}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button variant="secondary" loading={busy} onClick={onStop}>
          {t('accessibilityRepair.stop')}
        </Button>
        <span className="text-sm text-fg-muted">{t('accessibilityRepair.stopHint')}</span>
      </div>
    </section>
  );
}

const FACTS = [
  { name: 'look', icon: 'exclamation-triangle', colour: 'text-warning', of: c => c.needsPerson },
  { name: 'fine', icon: 'check-circle', colour: 'text-success', of: c => c.done },
  { name: 'not', icon: 'x-circle', colour: 'text-danger', of: c => c.refused + c.failed },
  { name: 'skipped', icon: 'information-circle', colour: 'text-fg-muted', of: c => c.skipped }
];

/** What came out, in facts: the files somebody has to look at first. */
function RepairSummary({ headingRef, record, onGoOn, busy }) {
  const { t, i18n } = useTranslation();
  const { id, status, counts, error } = record;
  const title = { cancelled: 'stopped', failed: 'error' }[status] || 'title';
  const hasResult = counts.done + counts.needsPerson > 0;
  const isUnfinished = counts.waiting + counts.running > 0;
  return (
    <section data-testid="repair-result" aria-labelledby="repair-state">
      <h2
        ref={headingRef}
        id="repair-state"
        tabIndex={-1}
        className="text-xl font-semibold text-fg focus:outline-hidden"
      >
        {t(`accessibilityRepair.result.${title}`)}
      </h2>
      {status === 'failed' && error?.code && (
        <p className="mt-2 text-fg">
          {t(apiErrorI18nKey(error.code), { defaultValue: t('accessibilityRepair.failed') })}
        </p>
      )}
      <ul className="mt-4 divide-y divide-line rounded-control border border-line">
        {FACTS.filter(({ of }) => of(counts) > 0).map(({ name, icon, colour, of }) => (
          <li key={name} className="flex items-start gap-3 px-4 py-3 text-fg">
            <Icon name={icon} size="md" className={`mt-0.5 shrink-0 ${colour}`} />
            <span>
              {t(`accessibilityRepair.result.${name}`, { count: of(counts) })}
              {name === 'look' && counts.pagesToCheck > 0 && (
                <span className="block text-sm text-fg-muted">
                  {t('accessibilityRepair.result.pagesToCheck', { count: counts.pagesToCheck })}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {hasResult && (
          <DownloadButton variant="primary" onDownload={() => downloadArchive(id, i18n.language)}>
            {t('accessibilityRepair.downloadAll')}
          </DownloadButton>
        )}
        <DownloadButton onDownload={() => downloadReport(id, i18n.language)}>
          {t('accessibilityRepair.downloadReport')}
        </DownloadButton>
        {(isUnfinished || counts.failed > 0) && (
          <Button variant="secondary" loading={busy} onClick={onGoOn}>
            {t(`accessibilityRepair.${isUnfinished ? 'resume' : 'retry'}`)}
          </Button>
        )}
      </div>
      {hasResult && (
        <p className="mt-4 flex items-start gap-2 text-sm text-fg-muted">
          <Icon name="information-circle" size="sm" className="mt-0.5 shrink-0" />
          {t('accessibilityRepair.result.byMachine')}
        </p>
      )}
    </section>
  );
}

/** One upload: how far it is, or what came out, and its files. */
function RepairPage({ app, id, onOpen }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const load = useCallback(options => fetchRepair(id, options), [id]);
  const { value: record, error, setValue } = useServerState(load, isMoving);
  const [action, setAction] = useState({});
  const [deletion, setDeletion] = useState(null);
  const acknowledgement = useAiAcknowledgement();
  const status = record?.status;
  const wasActiveRef = useRef(false);
  // Stop, go on and the end of the repair replace the buttons.
  const { headingRef, area } = useKeptFocus(status && isActiveRepair(status) ? 'moving' : 'still');

  // The end is said, not every file.
  useEffect(() => {
    if (!status) return;
    const isActive = isActiveRepair(status);
    if (wasActiveRef.current && !isActive) {
      announce(t(`accessibilityRepair.status.${status}`));
    }
    wasActiveRef.current = isActive;
  }, [status, announce, t]);

  const act = change => async () => {
    setAction({ busy: true });
    try {
      const changed = await change(id);
      // Nothing came back: the person did not confirm the AI notice.
      if (changed) setValue(changed);
      setAction({});
    } catch (cause) {
      setAction({ error: apiErrorMessage(cause, t, t('accessibilityRepair.failed')) });
    }
  };
  const resume = () =>
    acknowledgement
      ? acknowledgement.runWithAcknowledgement(() => resumeRepair(id))
      : resumeRepair(id);
  const remove = async () => {
    setDeletion({ busy: true });
    try {
      await deleteRepair(id);
      onOpen({});
    } catch (cause) {
      setDeletion({ error: apiErrorMessage(cause, t, t('accessibilityRepair.failed')) });
    }
  };
  const until =
    record &&
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(
      new Date(record.expiresAt)
    );

  return (
    <>
      <TranslationHeader
        app={app}
        title={record?.name || getLocalizedContent(app.name, i18n.language)}
        onBack={() => onOpen({})}
      />
      {!record && (
        <div className="p-8 text-center">
          {error ? (
            <AnnouncedError
              className="text-fg"
              message={apiErrorMessage(error, t, t('accessibilityRepair.failed'))}
            />
          ) : (
            <Loading />
          )}
        </div>
      )}
      {record && (
        <div className="mx-auto w-full max-w-5xl px-4 py-8">
          <div {...area}>
            {isActiveRepair(status) ? (
              <RepairProgress
                headingRef={headingRef}
                record={record}
                busy={action.busy}
                onStop={act(cancelRepair)}
              />
            ) : (
              <RepairSummary
                headingRef={headingRef}
                record={record}
                busy={action.busy}
                onGoOn={act(resume)}
              />
            )}
          </div>
          {action.error && (
            <AnnouncedError className="mt-3 text-sm text-danger" message={action.error} />
          )}
          <FileTable record={record} onOpen={onOpen} />
          <p className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
            <span>{t('accessibilityRepair.list.until', { date: until })}</span>
            <LinkButton onClick={() => setDeletion({})}>
              {t('accessibilityRepair.delete')}
            </LinkButton>
            <LinkButton onClick={() => onOpen({})}>{t('accessibilityRepair.another')}</LinkButton>
          </p>
        </div>
      )}
      <ConfirmDialog
        isOpen={Boolean(deletion)}
        danger
        irreversible
        title={t('accessibilityRepair.deleteTitle')}
        message={t('accessibilityRepair.deleteText')}
        confirmLabel={t('accessibilityRepair.delete')}
        busy={deletion?.busy}
        error={deletion?.error}
        onConfirm={remove}
        onDeny={() => setDeletion(null)}
      />
    </>
  );
}

export default RepairPage;

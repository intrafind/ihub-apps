// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchModelOutages, restartModelOutage } from '../../../../api';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../../shared/components/ConfirmDialog';
import { DataTable } from '../data-table';
import { SECONDARY_BUTTON_CLASS } from '../formStyles';
import { useConfirmAction } from '../../hooks/useConfirmAction';
import { errorMessage, formatDateTime } from '../../../tasks/utils/taskFormat';

/** The reasons a run is not started again, one line each: "2 may have changed something." */
function leftOutTexts(t, leftOut = {}) {
  return Object.entries(leftOut).map(([reason, count]) =>
    t(`admin.agents.outages.leftOut.${reason}`, { count })
  );
}

/**
 * The model outages of the last days that stopped unattended runs, and their
 * restart. Shown only when there is one. The server decides which runs can
 * start again, and why the others cannot.
 */
export default function ModelOutagesPanel() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const announce = useAnnounce();
  const headingRef = useRef(null);
  const [outages, setOutages] = useState([]);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const { requestConfirm, dialogProps } = useConfirmAction();

  const load = useCallback(async () => {
    try {
      setOutages((await fetchModelOutages(language)).items);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t('admin.agents.outages.loadError')));
    }
  }, [language, t]);

  useEffect(() => {
    void load();
  }, [load]);

  function confirmRestart(outage) {
    const leftOut = leftOutTexts(t, outage.leftOut);
    requestConfirm({
      title: t('admin.agents.outages.confirm.title', {
        count: outage.restartable,
        model: outage.modelName
      }),
      message: [
        t('admin.agents.outages.confirm.text'),
        leftOut.length > 0 && t('admin.agents.outages.confirm.leavesOut')
      ]
        .filter(Boolean)
        .join(' '),
      consequences: leftOut,
      confirmLabel: t('admin.agents.outages.confirm.button'),
      focusAfterSuccess: headingRef,
      action: async () => {
        const { started } = await restartModelOutage(outage.id);
        const said = t('admin.agents.outages.done', { count: started });
        setResult(said);
        announce(said);
        await load();
      }
    });
  }

  if (outages.length === 0 && !error) return null;

  const columns = [
    {
      key: 'model',
      header: t('admin.agents.overview.columns.model'),
      render: outage => (
        <div className="min-w-0">
          <span className="font-medium text-fg">{outage.modelName}</span>
          <span className="block text-xs text-fg-secondary">
            {t('admin.agents.outages.period', {
              from: formatDateTime(outage.startedAt, language),
              to: formatDateTime(outage.lastFailureAt, language)
            })}
          </span>
        </div>
      )
    },
    {
      key: 'runs',
      header: t('admin.agents.outages.columns.runs'),
      render: outage => (
        <div className="min-w-0">
          {[
            outage.failed > 0 && t('admin.agents.outages.failed', { count: outage.failed }),
            outage.waiting > 0 && t('admin.agents.outages.waiting', { count: outage.waiting })
          ]
            .filter(Boolean)
            .join(' · ')}
          {leftOutTexts(t, outage.leftOut).map(text => (
            <span key={text} className="block text-xs text-fg-secondary">
              {text}
            </span>
          ))}
        </div>
      )
    },
    {
      key: 'restart',
      header: t('admin.agents.outages.columns.restart'),
      render: outage =>
        outage.restartable > 0 ? (
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={() => confirmRestart(outage)}
            data-testid={`restart-${outage.id}`}
          >
            {t('admin.agents.outages.restart', { count: outage.restartable })}
          </button>
        ) : (
          <span className="text-fg-secondary">{t('admin.agents.outages.nothing')}</span>
        )
    }
  ];

  return (
    <section className="mb-8" aria-labelledby="model-outages" data-testid="model-outages">
      <h2
        id="model-outages"
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold text-fg rounded-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      >
        {t('admin.agents.outages.title')}
      </h2>
      <p className="mb-3 mt-1 text-sm text-fg-secondary">
        {result || t('admin.agents.outages.intro')}
      </p>
      <DataTable
        columns={columns}
        data={outages}
        getRowId={({ id }) => id}
        error={error}
        onRetry={load}
        errorTitle={t('admin.agents.outages.loadError')}
      />
      <ConfirmDialog {...dialogProps} />
    </section>
  );
}

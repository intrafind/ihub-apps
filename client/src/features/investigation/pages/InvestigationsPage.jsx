// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PlusIcon } from '@heroicons/react/24/outline';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { fetchInvestigations } from '../api';
import { STATUS_TONES, formatDay } from '../caseStatus';
import NewCaseDialog from '../components/NewCaseDialog';
import { EmptyText, FOCUS_RING } from '../components/parts';
import Spoken from '../components/Spoken';

/** `/investigations`: the cases of the signed-in person, the last changed first. */
export default function InvestigationsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [cases, setCases] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async cursor => {
    setLoading(true);
    setError(null);
    try {
      const page = await fetchInvestigations({ cursor });
      setCases(before => (cursor ? [...(before || []), ...page.items] : page.items));
      setNextCursor(page.nextCursor || null);
    } catch (failure) {
      setError(failure);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="text-2xl font-semibold text-fg-strong">
              {t('investigation.list.title', 'Cases')}
            </h1>
            <p className="mt-1 text-sm text-fg-muted">
              {t(
                'investigation.list.subtitle',
                'Put the documents of a case together and get a timeline, conflicting statements, links and a draft report. Only you see your cases.'
              )}
            </p>
          </div>
          <Button onClick={() => setCreating(true)}>
            <PlusIcon className="h-4 w-4" aria-hidden="true" />
            {t('investigation.list.new', 'New case')}
          </Button>
        </div>

        {error && (
          <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-danger">
            <Spoken onAppear as="span">
              {apiErrorMessage(error, t)}
            </Spoken>
            <Button size="sm" variant="secondary" onClick={() => load()}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        )}
        {!cases && loading && <LoadingSpinner message={t('common.loading', 'Loading...')} />}
        {cases?.length === 0 && (
          <EmptyText>
            {t(
              'investigation.list.empty',
              'You have no cases yet. Create one and add its documents.'
            )}
          </EmptyText>
        )}
        {cases?.length > 0 && (
          <ul className="mt-6 divide-y divide-line border-y border-line">
            {cases.map(item => (
              <li key={item.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <Link
                    to={`/investigations/${encodeURIComponent(item.id)}`}
                    className={`rounded-control font-medium break-words text-fg-strong hover:underline ${FOCUS_RING}`}
                  >
                    {item.title}
                  </Link>
                  <p className="mt-0.5 text-sm break-words text-fg-muted">
                    {[
                      item.reference,
                      t('investigation.documentCount', {
                        count: item.documentCount,
                        defaultValue: '{{count}} documents'
                      }),
                      t('investigation.list.changed', {
                        date: formatDay(item.updatedAt, i18n.language),
                        defaultValue: 'changed {{date}}'
                      }),
                      t('investigation.list.expires', {
                        date: formatDay(item.expiresAt, i18n.language),
                        defaultValue: 'kept until {{date}}'
                      })
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <Badge tone={STATUS_TONES[item.status]} className="mt-0.5 shrink-0">
                  {t(`investigation.status.${item.status}`, item.status)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        {nextCursor && (
          <Button
            variant="secondary"
            className="mt-4"
            loading={loading}
            onClick={() => load(nextCursor)}
          >
            {t('investigation.list.more', 'Show more')}
          </Button>
        )}
      </div>
      {creating && (
        <NewCaseDialog
          onClose={() => setCreating(false)}
          onCreated={({ id }) => navigate(`/investigations/${encodeURIComponent(id)}`)}
        />
      )}
    </div>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import DocsLink from '../components/DocsLink';
import { DANGER_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import UploadForm from '../components/switch-over/UploadForm';
import {
  SwitchOverGate,
  formatDate,
  switchOverError,
  switchOverHref
} from '../components/switch-over/switchOverUi';
import { deleteSwitchOver, fetchSwitchOvers } from '../../../api/switchOversAdminApi';

/** The stored switch-overs, a page at a time. */
function SwitchOverList() {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [doomed, setDoomed] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const newestRef = useRef(0);

  const load = useCallback(async cursor => {
    const request = ++newestRef.current;
    setLoading(true);
    try {
      const page = await fetchSwitchOvers(cursor);
      if (request !== newestRef.current) return;
      setList(current => ({
        items: cursor ? [...current.items, ...page.items] : page.items,
        nextCursor: page.nextCursor
      }));
      setError(null);
    } catch (failure) {
      if (request === newestRef.current) setError(failure);
    } finally {
      if (request === newestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await deleteSwitchOver(doomed.id);
      setDoomed(null);
      announce(t('admin.switchOver.list.deleted'));
      await load();
    } catch (failure) {
      setDeleteError(switchOverError(failure, t, i18n.language));
    } finally {
      setDeleting(false);
    }
  };

  const titleOf = run =>
    t('admin.switchOver.list.name', {
      product: run.productName,
      date: formatDate(run.createdAt, i18n.language)
    });

  return (
    <section aria-labelledby="switch-over-list-title">
      <h2 id="switch-over-list-title" className="mb-3 text-lg font-semibold text-fg-strong">
        {t('admin.switchOver.list.title')}
      </h2>
      {error && (
        <AdminLoadError
          framed={false}
          title={t('admin.switchOver.list.loadError')}
          message={switchOverError(error, t, i18n.language)}
          onRetry={() => load()}
          className="mb-3"
        />
      )}
      {!list && !error && <AdminPageSkeleton rows={2} hasHeader={false} />}
      {list?.items.length === 0 && (
        <p className="text-sm text-fg-muted">{t('admin.switchOver.list.empty')}</p>
      )}
      {list?.items.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {list.items.map(run => (
            <li
              key={run.id}
              className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <Link
                  to={switchOverHref(run.id)}
                  className="font-medium text-link underline-offset-2 hover:underline"
                >
                  {titleOf(run)}
                </Link>
                <p className="text-sm text-fg-muted wrap-anywhere">
                  {[
                    t('admin.switchOver.list.assistants', { count: run.counts.assistants }),
                    t('admin.switchOver.list.imported', { count: run.counts.imported }),
                    run.uploads.map(({ name }) => name).join(', ')
                  ].join(' · ')}
                </p>
              </div>
              {run.canDelete && (
                <button
                  type="button"
                  className={`${DANGER_BUTTON_CLASS} shrink-0 self-start`}
                  aria-label={t('admin.switchOver.list.deleteOf', { name: titleOf(run) })}
                  onClick={() => {
                    setDeleteError(null);
                    setDoomed(run);
                  }}
                >
                  {t('common.delete')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list?.nextCursor && (
        <button
          type="button"
          className={`${SECONDARY_BUTTON_CLASS} mt-3`}
          disabled={loading}
          onClick={() => load(list.nextCursor)}
        >
          {t('admin.switchOver.list.more')}
        </button>
      )}
      <ConfirmDialog
        isOpen={Boolean(doomed)}
        title={t('admin.switchOver.list.deleteTitle')}
        message={t('admin.switchOver.list.deleteMessage')}
        irreversible
        danger
        confirmLabel={t('common.delete')}
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onDeny={() => setDoomed(null)}
      />
    </section>
  );
}

/**
 * Admin → Switch-over (`/admin/switch-over`): upload an export of another AI
 * product, or go on with one that was uploaded before.
 */
export default function AdminSwitchOversPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <SwitchOverGate>
      <div
        className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6 lg:px-8"
        data-testid="admin-switch-overs"
      >
        <header>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-fg-strong">
            {t('admin.switchOver.title')}
            <DocsLink topic="switchOver" />
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-fg-muted">{t('admin.switchOver.intro')}</p>
        </header>
        <UploadForm onUploaded={run => navigate(switchOverHref(run.id))} />
        <SwitchOverList />
      </div>
    </SwitchOverGate>
  );
}

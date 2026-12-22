// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import QuotaBar from '../../../shared/components/QuotaBar';
import { useCursorPager } from '../../../shared/hooks/useCursorPager';
import { fetchStorageOverview } from '../../../api/usageLimitsAdminApi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';
import { formatBytes, formatPercent } from '../utils/systemResourcesFormat';

const PAGE_SIZE = 25;
const CARD =
  'rounded-lg border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800';
const INPUT =
  'block w-full rounded-md border border-admin-control-border bg-white px-2 py-1.5 text-sm text-gray-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-admin-control-border-dark dark:bg-gray-900 dark:text-gray-100';
const BUTTON =
  'inline-flex items-center justify-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700';
const TH =
  'px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400';
const TD = 'px-4 py-3 text-sm text-gray-700 dark:text-gray-300 align-top';

function Tile({ label, value, children }) {
  return (
    <div className={`${CARD} p-4`}>
      <div className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {label}
      </div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-gray-900 dark:text-gray-100">
        {value}
      </div>
      {children}
    </div>
  );
}

/**
 * Uploaded file storage: totals of the server and every user with files,
 * heaviest first. Admin → Usage → Storage.
 */
export default function StorageOverviewPanel() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { cursor, page, hasPrevious, goNext, goPrevious, reset } = useCursorPager();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fetchStorageOverview({ search, cursor, limit: PAGE_SIZE }));
      setError(null);
    } catch (e) {
      setError(
        e?.response
          ? getAdminApiErrorMessage(e)
          : t('admin.usage.storage.loadFailed', 'Could not load storage')
      );
    } finally {
      setLoading(false);
    }
  }, [search, cursor, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(input);
      reset();
    }, 300);
    return () => clearTimeout(timer);
  }, [input, reset]);

  const number = n => (Number(n) || 0).toLocaleString(lang);
  const average = data?.userCount
    ? (data.totalBytes - (data.guests?.usedBytes || 0) - (data.other?.usedBytes || 0)) /
      data.userCount
    : 0;

  if (data && !data.available) {
    return (
      <div className={`${CARD} p-6 text-sm text-gray-600 dark:text-gray-400`}>
        {t(
          'admin.usage.storage.unavailable',
          'File storage is not available on this server, so no uploads are stored.'
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="admin-storage-overview">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          label={t('admin.usage.storage.total', 'Total stored')}
          value={data ? formatBytes(data.totalBytes) : '—'}
        >
          {data?.serverLimit ? (
            <QuotaBar
              size="sm"
              className="mt-2"
              label={t('admin.usage.storage.serverLimit', 'Server limit')}
              used={data.totalBytes}
              limit={data.serverLimit}
              format={formatBytes}
            />
          ) : (
            data && (
              <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t('admin.usage.storage.noServerLimit', 'No server limit')}
              </div>
            )
          )}
        </Tile>
        <Tile
          label={t('admin.usage.storage.files', 'Files')}
          value={data ? number(data.fileCount) : '—'}
        />
        <Tile
          label={t('admin.usage.storage.users', 'Users with files')}
          value={data ? number(data.userCount) : '—'}
        />
        <Tile
          label={t('admin.usage.storage.average', 'Average per user')}
          value={data ? formatBytes(average) : '—'}
        />
      </div>

      <div className={CARD}>
        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 dark:border-gray-700 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {t('admin.usage.storage.byUser', 'Storage by user')}
            </h2>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {t(
                'admin.usage.storage.description',
                'Files uploaded to chats, with their extracted text and kept originals. This is what the file storage limits count.'
              )}
            </p>
          </div>
          <div className="flex items-end gap-2">
            <label className="text-xs text-gray-600 dark:text-gray-400">
              {t('admin.usage.storage.search', 'Search')}
              <input
                type="search"
                className={`${INPUT} mt-1`}
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder={t('admin.usage.storage.searchPlaceholder', 'Name, email or group')}
              />
            </label>
            <button type="button" className={BUTTON} onClick={load} disabled={loading}>
              {t('admin.usage.limits.refresh', 'Refresh')}
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="p-4 text-sm text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
            <thead className="bg-gray-50 dark:bg-gray-900/40">
              <tr>
                <th className={TH}>{t('admin.usage.limits.user', 'User')}</th>
                <th className={`${TH} w-1/3`}>{t('admin.usage.storage.used', 'Storage used')}</th>
                <th className={TH}>{t('admin.usage.storage.files', 'Files')}</th>
                <th className={TH}>{t('admin.usage.storage.share', 'Share of total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {(data?.items || []).map(user => (
                <tr key={user.userKey}>
                  <td className={TD}>
                    <div className="font-medium text-gray-900 dark:text-gray-100">{user.name}</div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {[user.email || user.username, (user.groups || []).join(', ')]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </td>
                  <td className={TD}>
                    {user.limit ? (
                      <QuotaBar
                        size="sm"
                        label={t('admin.usage.storage.personalLimit', 'Of their limit')}
                        used={user.usedBytes}
                        limit={user.limit}
                        format={formatBytes}
                      />
                    ) : (
                      <span className="tabular-nums">{formatBytes(user.usedBytes)}</span>
                    )}
                  </td>
                  <td className={`${TD} tabular-nums`}>{number(user.fileCount)}</td>
                  <td className={`${TD} tabular-nums`}>
                    {data.totalBytes
                      ? formatPercent((user.usedBytes / data.totalBytes) * 100)
                      : '—'}
                  </td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr>
                  <td colSpan={4} className={`${TD} text-center text-gray-500 dark:text-gray-400`}>
                    {search
                      ? t('admin.usage.storage.noMatch', 'No user with files matches the search.')
                      : t('admin.usage.storage.empty', 'No user has uploaded files yet.')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {data && (data.guests || data.other) && (
          <div className="space-y-1 border-t border-gray-200 p-4 text-sm text-gray-600 dark:border-gray-700 dark:text-gray-400">
            {data.guests && (
              <div>
                {t('admin.usage.storage.guests', 'Guests: {{bytes}} in {{count}} files', {
                  bytes: formatBytes(data.guests.usedBytes),
                  count: number(data.guests.fileCount)
                })}
              </div>
            )}
            {data.other && (
              <div>
                {t(
                  'admin.usage.storage.other',
                  'Not linked to a current user (deleted users, scheduled tasks): {{bytes}} in {{count}} files',
                  { bytes: formatBytes(data.other.usedBytes), count: number(data.other.fileCount) }
                )}
              </div>
            )}
          </div>
        )}

        {data && (hasPrevious || data.nextCursor) && (
          <div className="flex items-center justify-between border-t border-gray-200 p-4 dark:border-gray-700">
            <span className="text-sm text-gray-600 dark:text-gray-400">
              {t('admin.usage.storage.page', 'Page {{page}} · {{total}} users', {
                page,
                total: number(data.total)
              })}
            </span>
            <div className="flex gap-2">
              <button type="button" className={BUTTON} disabled={!hasPrevious} onClick={goPrevious}>
                {t('common.previous', 'Previous')}
              </button>
              <button
                type="button"
                className={BUTTON}
                disabled={!data.nextCursor}
                onClick={() => goNext(data.nextCursor)}
              >
                {t('common.next', 'Next')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

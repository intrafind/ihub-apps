// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import QuotaBar from '../../../shared/components/QuotaBar';
import { fetchStorageOverview } from '../../../api/usageLimitsAdminApi';
import { formatBytes } from '../utils/systemResourcesFormat';

/**
 * Admin start page: uploaded file storage in total and its three heaviest
 * users, linking to Usage → Storage. Hidden while loading, on an error and
 * where the server stores no files.
 */
export default function FileStorageCard() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState(null);

  useEffect(() => {
    let active = true;
    fetchStorageOverview({ limit: 3 })
      .then(result => active && setData(result))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (!data?.available) return null;
  const number = n => (Number(n) || 0).toLocaleString(i18n.language);
  return (
    <div
      className="rounded-lg border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800"
      data-testid="admin-file-storage-card"
    >
      <h2 className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">
        {t('admin.overview.fileStorage.title', 'Uploaded files')}
      </h2>
      <p className="text-2xl font-bold tabular-nums text-gray-900 dark:text-gray-100">
        {formatBytes(data.totalBytes)}
      </p>
      <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
        {t('admin.overview.fileStorage.summary', '{{files}} files · {{users}} users', {
          files: number(data.fileCount),
          users: number(data.userCount)
        })}
      </p>
      {data.serverLimit && (
        <QuotaBar
          size="sm"
          className="mt-3"
          label={t('admin.usage.storage.serverLimit', 'Server limit')}
          used={data.totalBytes}
          limit={data.serverLimit}
          format={formatBytes}
        />
      )}
      {data.items.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {data.items.map(user => (
            <li key={user.userKey} className="flex justify-between gap-3">
              <span className="truncate text-gray-700 dark:text-gray-300">{user.name}</span>
              <span className="shrink-0 tabular-nums text-gray-500 dark:text-gray-400">
                {formatBytes(user.usedBytes)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link
        to="/admin/usage?tab=storage"
        className="mt-3 inline-block text-xs text-indigo-600 hover:underline dark:text-indigo-400"
      >
        {t('admin.overview.fileStorage.viewAll', 'Storage by user')} →
      </Link>
    </div>
  );
}

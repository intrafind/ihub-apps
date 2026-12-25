// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import GroupMembersSection from '../components/GroupMembersSection';

/**
 * The audit log opens with the last two days: the links ask for a year, as long as it keeps
 * entries unless an admin changed that.
 */
function recordFilter(filter) {
  const from = new Date();
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  return `${filter}&from=${from.toISOString().slice(0, 10)}`;
}

/** Member changes shown on the page; the audit log has all of them. */
const RECENT_CHANGES = 5;

const CARD = 'bg-surface-raised shadow-xs rounded-lg border border-line';
const LINK = 'text-sm font-medium text-link underline';
const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';

/** The last people who got or lost the right, and the way to everything on record. */
function GovernanceRecord({ version }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [entries, setEntries] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const response = await makeAdminApiCall(
        `/admin/audit-log?${recordFilter('resource=governance')}&limit=${RECENT_CHANGES}`
      );
      setEntries(response.data?.items || []);
    } catch (err) {
      const text = apiErrorMessage(err, t, t('admin.governance.record.loadError'));
      setError(text);
      announce(text);
    }
  }, [t, announce]);

  // Every change of the members adds an entry.
  useEffect(() => {
    void load();
  }, [load, version]);

  return (
    <section className={CARD} aria-labelledby="governance-record" data-testid="governance-record">
      <div className="px-6 py-4 border-b border-line">
        <h2
          id="governance-record"
          className="text-lg font-medium text-admin-fg dark:text-admin-fg-dark"
        >
          {t('admin.governance.record.title')}
        </h2>
        <p className={`mt-1 ${SECONDARY}`}>{t('admin.governance.record.description')}</p>
      </div>
      <div className="px-6 py-4 space-y-4">
        {error && (
          <p className="text-sm text-danger">
            {error}{' '}
            <button type="button" onClick={() => void load()} className="underline font-medium">
              {t('common.retry')}
            </button>
          </p>
        )}
        {!error && entries?.length === 0 && (
          <p className={SECONDARY}>{t('admin.governance.record.empty')}</p>
        )}
        {!error && entries?.length > 0 && (
          <ul className="divide-y divide-admin-divider dark:divide-admin-divider-dark">
            {entries.map(entry => (
              <li key={entry.id || `${entry.timestamp}-${entry.summary}`} className="py-2">
                <p className="text-sm text-admin-fg dark:text-admin-fg-dark break-words">
                  {entry.summary}
                </p>
                <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                  {new Date(entry.timestamp).toLocaleString(i18n.language)}
                  {' · '}
                  {entry.actor?.displayName || entry.actor?.username || entry.actor?.id}
                </p>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Link to={`/admin/audit-log?${recordFilter('resource=governance')}`} className={LINK}>
            {t('admin.governance.record.allChanges')}
          </Link>
          <Link to={`/admin/audit-log?${recordFilter('action=read')}`} className={LINK}>
            {t('admin.governance.record.reads')}
          </Link>
        </div>
      </div>
    </section>
  );
}

/**
 * Admin → Governance: who may read other people's chats, what that right includes, and the
 * record of it. The only page that changes the Governance group.
 */
function AdminGovernancePage() {
  const { t } = useTranslation();
  const [version, setVersion] = useState(0);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-admin-fg dark:text-admin-fg-dark">
          {t('admin.governance.title')}
        </h1>
        <p className="mt-1 text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('admin.governance.subtitle')}
        </p>
      </div>

      <section
        className="bg-warning-subtle border border-warning/40 rounded-md p-4 flex"
        aria-labelledby="governance-right"
        data-testid="governance-right"
      >
        <Icon name="exclamation-triangle" size="md" className="text-warning mt-0.5 mr-3 shrink-0" />
        <div className="text-sm text-admin-fg dark:text-admin-fg-dark">
          <h2 id="governance-right" className="font-medium">
            {t('admin.governance.right.title')}
          </h2>
          <ul className="mt-1 list-disc pl-4 space-y-1">
            <li>{t('admin.governance.right.reads')}</li>
            <li>
              {t('admin.governance.right.backup')}{' '}
              <Link to="/admin/backup" className="underline font-medium">
                {t('admin.governance.right.openBackup')}
              </Link>
            </li>
            <li>{t('admin.governance.right.admins')}</li>
            <li>{t('admin.governance.right.people')}</li>
          </ul>
        </div>
      </section>

      <GroupMembersSection
        membersPath="/admin/governance/members"
        description={t('admin.governance.members.description')}
        emptyText={t('admin.governance.members.empty')}
        onChanged={() => setVersion(value => value + 1)}
      />

      <GovernanceRecord version={version} />
    </div>
  );
}

export default AdminGovernancePage;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import GroupMembersSection from '../components/GroupMembersSection';
import ChatAccessSection from '../components/ChatAccessSection';
import ChatExportSection from '../components/ChatExportSection';
import OwnChatExportSwitch from '../components/OwnChatExportSwitch';
import { isFullAdmin } from '../utils/adminAccess';

/**
 * The audit log opens with the last two days: the links ask for a year, as long as it keeps
 * entries unless an admin changed that.
 */
function recordFilter(filter) {
  const from = new Date();
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  return `${filter}&from=${from.toISOString().slice(0, 10)}`;
}

/** Entries the page loads at once. */
const PAGE_SIZE = 5;

/** What the record can show, and the filter of the audit log an admin gets for the same. */
const KINDS = {
  changes: { label: 'admin.governance.record.changes', filter: 'resource=governance' },
  accesses: { label: 'admin.governance.record.accesses', filter: 'resource=chatAccess' },
  reads: { label: 'admin.governance.record.reads', filter: 'action=read' },
  exports: { label: 'admin.governance.record.exports', filter: 'resource=chatExport' }
};

/** What the record says while it holds no entry of a kind. */
const EMPTY = {
  changes: 'admin.governance.record.empty',
  accesses: 'admin.governance.record.emptyAccesses',
  reads: 'admin.governance.record.emptyReads',
  exports: 'admin.governance.record.emptyExports'
};

const CARD = 'bg-surface-raised shadow-xs rounded-lg border border-line';
const LINK = 'text-sm font-medium text-link underline';
const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';

/** Who got or lost the right, and who used it. */
function GovernanceRecord({ version, linkAuditLog }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [kind, setKind] = useState('changes');
  const [entries, setEntries] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const latestRef = useRef(0);

  // With a cursor: the entries after the ones on the page.
  const load = useCallback(
    async cursor => {
      const request = ++latestRef.current;
      setError(null);
      setBusy(true);
      try {
        const query = new URLSearchParams({ kind, limit: String(PAGE_SIZE) });
        if (cursor) query.set('cursor', cursor);
        const response = await makeAdminApiCall(`/admin/governance/record?${query}`);
        if (request !== latestRef.current) return;
        const items = response.data?.items || [];
        setEntries(shown => (cursor ? [...(shown || []), ...items] : items));
        setNextCursor(response.data?.nextCursor || null);
      } catch (err) {
        if (request !== latestRef.current) return;
        const text = apiErrorMessage(err, t, t('admin.governance.record.loadError'));
        setError(text);
        announce(text);
      } finally {
        if (request === latestRef.current) setBusy(false);
      }
    },
    [kind, t, announce]
  );

  // Every change of the members adds an entry.
  useEffect(() => {
    void load();
  }, [load, version]);

  const show = next => {
    if (next === kind) return;
    setEntries(null);
    setNextCursor(null);
    setKind(next);
  };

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
        <div
          role="group"
          aria-labelledby="governance-record"
          className="inline-flex flex-wrap rounded-md border border-line p-0.5"
        >
          {Object.entries(KINDS).map(([id, { label }]) => (
            <button
              key={id}
              type="button"
              aria-pressed={kind === id}
              onClick={() => show(id)}
              className={`rounded px-2.5 py-1 text-sm font-medium ${
                kind === id ? 'bg-primary text-on-primary' : 'text-admin-fg dark:text-admin-fg-dark'
              }`}
            >
              {t(label)}
            </button>
          ))}
        </div>
        {error && (
          <p className="text-sm text-danger">
            {error}{' '}
            <button type="button" onClick={() => void load()} className="underline font-medium">
              {t('common.retry')}
            </button>
          </p>
        )}
        {!error && entries?.length === 0 && <p className={SECONDARY}>{t(EMPTY[kind])}</p>}
        {entries?.length > 0 && (
          <ul className="divide-y divide-admin-divider dark:divide-admin-divider-dark">
            {entries.map((entry, index) => (
              <li key={`${entry.ts}-${index}`} className="py-2">
                <p className="text-sm text-admin-fg dark:text-admin-fg-dark break-words">
                  {entry.summary}
                </p>
                {entry.reason && (
                  <p className={`${SECONDARY} break-words`}>
                    {t('admin.governance.record.reason', { reason: entry.reason })}
                  </p>
                )}
                <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark break-words">
                  {new Date(entry.ts).toLocaleString(i18n.language)}
                  {' · '}
                  {entry.actor?.name}
                  {kind === 'reads' && entry.resourceId && ` · ${entry.resourceId}`}
                </p>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {nextCursor && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void load(nextCursor)}
              className={`${LINK} disabled:opacity-50`}
            >
              {t('admin.governance.record.more')}
            </button>
          )}
          {linkAuditLog && (
            <Link to={`/admin/audit-log?${recordFilter(KINDS[kind].filter)}`} className={LINK}>
              {t('admin.governance.record.openAuditLog')}
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Admin → Governance: who may read other people's chats, what that right includes, the
 * accesses to the chats of a person, the exports of chats, whether people may export their own,
 * and the record of it all. The only page that changes the Governance group.
 */
function AdminGovernancePage() {
  const { t } = useTranslation();
  // A member without admin rights opens this page only, so nothing here leads to another.
  const user = useOptionalAuth()?.user;
  const fullAdmin = isFullAdmin(user);
  const [version, setVersion] = useState(0);
  const changed = useCallback(() => setVersion(value => value + 1), []);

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
            <li>{t('admin.governance.right.exports')}</li>
            <li>
              {t('admin.governance.right.backup')}{' '}
              {fullAdmin && (
                <Link to="/admin/backup" className="underline font-medium">
                  {t('admin.governance.right.openBackup')}
                </Link>
              )}
            </li>
            <li>{t('admin.governance.right.manage')}</li>
            <li>{t('admin.governance.right.admins')}</li>
            <li>{t('admin.governance.right.people')}</li>
          </ul>
        </div>
      </section>

      <GroupMembersSection
        membersPath="/admin/governance/members"
        candidatesPath="/admin/governance/candidates"
        description={t('admin.governance.members.description')}
        emptyText={t('admin.governance.members.empty')}
        onChanged={changed}
      />

      {user?.isGovernance && (
        <>
          <ChatAccessSection onChanged={changed} />
          <ChatExportSection onChanged={changed} />
        </>
      )}

      <OwnChatExportSwitch onChanged={changed} />

      <GovernanceRecord version={version} linkAuditLog={fullAdmin} />
    </div>
  );
}

export default AdminGovernancePage;

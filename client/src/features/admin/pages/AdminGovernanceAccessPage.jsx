// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { periodOf } from '../components/GovernanceFormFields';
import GovernanceNotice from '../components/GovernanceNotice';
import useGovernanceAccess from '../hooks/useGovernanceAccess';

const HOME = '/admin/governance';
const PAGE_SIZE = 20;
const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';

/** The chats of an access, the latest first. */
function AccessChats({ accessId }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [chats, setChats] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // With a cursor: the chats after the ones on the page.
  const load = useCallback(
    async cursor => {
      setBusy(true);
      setError(null);
      try {
        const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
        if (cursor) query.set('cursor', cursor);
        const { data } = await makeAdminApiCall(
          `/admin/governance/accesses/${encodeURIComponent(accessId)}/chats?${query}`
        );
        setChats(shown => (cursor ? [...(shown || []), ...data.items] : data.items));
        setNextCursor(data.nextCursor);
      } catch (err) {
        const text = apiErrorMessage(err, t, t('admin.governance.access.chatsError'));
        setError({ text, cursor });
        announce(text);
      } finally {
        setBusy(false);
      }
    },
    [accessId, t, announce]
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section
      className="bg-surface-raised shadow-xs rounded-lg border border-line"
      aria-labelledby="access-chats"
    >
      <div className="px-6 py-4 border-b border-line">
        <h2 id="access-chats" className="text-lg font-medium text-admin-fg dark:text-admin-fg-dark">
          {t('admin.governance.access.chats')}
        </h2>
        <p className={`mt-1 ${SECONDARY}`}>{t('admin.governance.access.onRecord')}</p>
      </div>
      <div className="px-6 py-2">
        {!chats && !error && <LoadingSpinner />}
        {chats?.length === 0 && (
          <p className={`py-2 ${SECONDARY}`}>{t('admin.governance.access.noChats')}</p>
        )}
        {chats?.length > 0 && (
          <ul className="divide-y divide-admin-divider dark:divide-admin-divider-dark">
            {chats.map(chat => (
              <li key={chat.id} className="py-3">
                <Link
                  to={`${HOME}/accesses/${accessId}/chats/${encodeURIComponent(chat.id)}`}
                  className="text-sm font-medium text-link underline break-words"
                >
                  {chat.title || t('admin.governance.access.untitled')}
                </Link>
                <p className={`${SECONDARY} break-words`}>
                  {[
                    chat.lastMessageAt &&
                      new Date(chat.lastMessageAt).toLocaleString(i18n.language),
                    getLocalizedContent(chat.app?.name, i18n.language) || chat.app?.id,
                    t('admin.governance.access.messages', { count: chat.messageCount }),
                    chat.kind !== 'chat' && t(`admin.governance.access.kinds.${chat.kind}`)
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="py-2 text-sm text-danger">
            {error.text}{' '}
            <button
              type="button"
              onClick={() => void load(error.cursor)}
              className="underline font-medium"
            >
              {t('common.retry')}
            </button>
          </p>
        )}
        {nextCursor && !error && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void load(nextCursor)}
            className="py-2 text-sm font-medium text-link underline disabled:opacity-50"
          >
            {t('admin.governance.access.more')}
          </button>
        )}
      </div>
    </section>
  );
}

/** Admin → Governance → an access: whose chats, why and until when, and the chats. */
function AdminGovernanceAccessPage() {
  const { t, i18n } = useTranslation();
  const { accessId } = useParams();
  const { access, status, error } = useGovernanceAccess(accessId);
  const back = { backTo: HOME, backLabel: t('admin.governance.access.back') };

  if (status === 'loading') return <LoadingSpinner />;
  if (status === 'gone') {
    return (
      <GovernanceNotice
        title={t('admin.governance.access.gone')}
        text={t('admin.governance.access.goneHint')}
        {...back}
      />
    );
  }
  if (status === 'error') {
    return (
      <GovernanceNotice
        title={apiErrorMessage(error, t, t('admin.governance.access.loadError'))}
        {...back}
      />
    );
  }

  const period = periodOf(access, t, i18n.language);
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <Link to={HOME} className="text-sm font-medium text-link underline">
          {back.backLabel}
        </Link>
        <h1 className="mt-2 text-3xl font-bold text-admin-fg dark:text-admin-fg-dark break-words">
          {t('admin.governance.access.ofPerson', { name: access.person.name })}
        </h1>
        <p className="mt-1 text-admin-fg-secondary dark:text-admin-fg-secondary-dark break-words">
          {t('admin.governance.record.reason', { reason: access.reason })}
        </p>
        <p className={`mt-1 ${SECONDARY}`}>
          {[
            period,
            t('admin.governance.access.expires', {
              time: new Date(access.expiresAt).toLocaleString(i18n.language)
            })
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <AccessChats accessId={access.id} />
    </div>
  );
}

export default AdminGovernanceAccessPage;

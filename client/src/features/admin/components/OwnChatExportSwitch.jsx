// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { usePlatformConfig } from '../../../shared/contexts/platformConfigContextValue';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Switch from '../../../shared/components/Switch';

const SETTINGS = '/admin/governance/settings';

/**
 * Admin → Governance: whether people may export the chats of their own. It takes effect at once.
 *
 * @param {Object} props
 * @param {() => void} [props.onChanged] - The record has a new entry.
 * @returns {JSX.Element}
 */
export default function OwnChatExportSwitch({ onChanged }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const refreshConfig = usePlatformConfig()?.refreshConfig;
  const [allowed, setAllowed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  /** Ask for the setting, or change it. */
  const send = useCallback(
    async (options, fallback) => {
      setError(null);
      setBusy(true);
      try {
        const { data } = await makeAdminApiCall(SETTINGS, options);
        setAllowed(data.ownChatExport);
        return true;
      } catch (err) {
        const text = apiErrorMessage(err, t, t(fallback));
        setError(text);
        announce(text);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [t, announce]
  );

  useEffect(() => {
    void send(undefined, 'admin.governance.ownExport.loadError');
  }, [send]);

  const change = async ownChatExport => {
    const request = { method: 'PATCH', body: { ownChatExport } };
    if (!(await send(request, 'admin.governance.ownExport.saveError'))) return;
    onChanged?.();
    refreshConfig?.();
  };

  return (
    <section
      className="bg-surface-raised shadow-xs rounded-lg border border-line px-6 py-4 space-y-3"
      aria-labelledby="own-chat-export"
      data-testid="own-chat-export-switch"
    >
      <h2
        id="own-chat-export"
        className="text-lg font-medium text-admin-fg dark:text-admin-fg-dark"
      >
        {t('admin.governance.ownExport.title')}
      </h2>
      <Switch
        checked={allowed === true}
        disabled={busy || allowed === null}
        onChange={change}
        label={t('admin.governance.ownExport.label')}
        description={t('admin.governance.ownExport.description')}
        labelPosition="start"
      />
      {error && <p className="text-sm text-danger">{error}</p>}
    </section>
  );
}

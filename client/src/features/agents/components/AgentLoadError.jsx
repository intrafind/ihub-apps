// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

/**
 * An agent that could not be loaded for a reason other than a 404 (network,
 * server, session): says so, through the page's one live region too, and
 * offers to try again. A 404 is the not-found page instead.
 *
 * @param {Object} props
 * @param {() => void} props.onRetry - Loads the agent again.
 * @returns {JSX.Element}
 */
export default function AgentLoadError({ onRetry }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const message = t('agents.chat.loadFailed');

  useEffect(() => {
    announce(message);
  }, [announce, message]);

  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 text-center">
      <p className="text-danger">{message}</p>
      <Button variant="secondary" onClick={onRetry}>
        {t('common.tryAgain')}
      </Button>
    </div>
  );
}

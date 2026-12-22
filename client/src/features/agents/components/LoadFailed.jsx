// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

/**
 * Says that a list of the agent form could not be loaded, with a way to try
 * again.
 *
 * @param {Object} props
 * @param {string} props.text
 * @param {() => void} props.onRetry
 */
export default function LoadFailed({ text, onRetry }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  // Said through the page's one live region.
  useEffect(() => {
    announce(text);
  }, [text, announce]);
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-danger">
      {text}
      <button type="button" onClick={onRetry} className="font-medium underline hover:no-underline">
        {t('common.retry')}
      </button>
    </p>
  );
}

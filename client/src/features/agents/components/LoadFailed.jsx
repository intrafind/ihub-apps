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
 * @param {number} props.failures - How often it failed in a row: each time is said.
 * @param {() => void} props.onRetry
 */
export default function LoadFailed({ text, failures, onRetry }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  // Said through the page's one live region.
  useEffect(() => {
    announce(text);
  }, [text, failures, announce]);
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-danger">
      {text}
      <button type="button" onClick={onRetry} className="font-medium underline hover:no-underline">
        {t('common.retry')}
      </button>
    </p>
  );
}

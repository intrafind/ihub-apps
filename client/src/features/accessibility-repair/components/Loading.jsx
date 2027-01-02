// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

/** A short wait is not worth a message, and would talk over the one before it. */
const SPOKEN_AFTER_MS = 1000;

/** That something is on its way, in the language of the page and still for who wants no motion. */
function Loading({ isOnPaper = false }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const text = t('common.loading');
  useEffect(() => {
    const timer = setTimeout(() => announce(text), SPOKEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [announce, text]);
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-12">
      <div
        aria-hidden="true"
        className="h-10 w-10 rounded-full border-4 border-line-control border-t-primary motion-safe:animate-spin"
      />
      <p
        className="text-sm text-fg-muted"
        // The white of a page stays white in dark mode.
        style={isOnPaper ? { color: '#374151' } : undefined}
      >
        {text}
      </p>
    </div>
  );
}

export default Loading;

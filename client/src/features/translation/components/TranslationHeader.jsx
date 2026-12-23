// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';

/**
 * The header of every screen of the app. A new screen puts the focus on its
 * heading, so a screen reader says where the person is.
 */
function TranslationHeader({ app, title, subtitle, screen, onBack, children }) {
  const { t } = useTranslation();
  const headingRef = useRef(null);
  const shownRef = useRef(screen);

  useEffect(() => {
    if (shownRef.current === screen) return;
    shownRef.current = screen;
    headingRef.current?.focus();
  }, [screen]);

  return (
    <header className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-3">
      {onBack && (
        <Button
          variant="secondary"
          size="icon"
          onClick={onBack}
          aria-label={t('documentTranslation.back')}
          title={t('documentTranslation.back')}
        >
          <Icon name="arrow-left" size="sm" />
        </Button>
      )}
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control"
        style={{ backgroundColor: app.color || '#0369A1' }}
      >
        <Icon name={app.icon || 'globe'} className="text-white" />
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="break-words text-lg font-semibold text-fg focus:outline-hidden"
        >
          {title}
        </h1>
        {subtitle && <p className="text-sm text-fg-muted">{subtitle}</p>}
      </div>
      {children}
    </header>
  );
}

export default TranslationHeader;

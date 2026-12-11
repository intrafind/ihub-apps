// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from './Icon';
import { usePopoverPanel } from '../../features/chat/hooks/usePopoverPanel';

/**
 * A starter card of the home page (concept "Home": Apps, Recent chats, Search
 * with iFinder): a section with a 24 px icon, an `<h2>`, an optional help
 * button (?) that opens a short note, its content, and a footer link.
 * A neutral surface with a 1 px line and no shadow.
 *
 * @param {Object} props
 * @param {string} props.icon - The icon's name.
 * @param {string} props.title - The heading.
 * @param {string} [props.help] - A short note behind the (?) button.
 * @param {{to?: string, href?: string, label: string}} [props.footer] - The footer link: an
 *   internal route (`to`) or an external URL (`href`, opens in a new tab).
 * @param {string} [props.testId]
 * @param {React.ReactNode} props.children
 * @returns {JSX.Element}
 */
export default function StarterCard({ icon, title, help, footer, testId, children }) {
  const { t } = useTranslation();
  const headingId = useId();
  const popover = usePopoverPanel('bottom');
  const { open, setOpen, close, panelId, rootRef, buttonRef, panelRef, panelStyle, side } = popover;
  const helpLabel = t('startPage.cards.helpLabel', 'About {{title}}', { title });

  // The note is a small dialog: it takes the focus when it opens.
  useEffect(() => {
    if (open) panelRef.current?.focus({ preventScroll: true });
  }, [open, panelRef]);

  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      className="flex flex-col rounded-2xl border border-line bg-surface p-4 sm:p-6"
    >
      <div className="mb-4 flex min-h-8 items-center gap-2.5">
        <Icon name={icon} className="w-6 h-6 flex-none text-primary-fg" aria-hidden="true" />
        <h2 id={headingId} className="flex-1 min-w-0 text-base font-semibold text-fg">
          {title}
        </h2>
        {help && (
          <div className="relative flex-none" ref={rootRef}>
            <button
              ref={buttonRef}
              type="button"
              onClick={() => setOpen(value => !value)}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              aria-haspopup="dialog"
              aria-label={helpLabel}
              title={helpLabel}
              className="flex w-8 h-8 items-center justify-center rounded-full text-fg-muted hover:bg-subtle hover:text-fg"
            >
              <Icon name="question-mark-circle" size="sm" />
            </button>
            {open && (
              <div
                ref={panelRef}
                id={panelId}
                role="dialog"
                aria-label={helpLabel}
                tabIndex={-1}
                style={panelStyle}
                className={`absolute right-0 z-20 w-64 rounded-lg border border-line bg-surface p-3 text-sm text-fg-secondary shadow-lg outline-hidden ${
                  side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'
                }`}
              >
                <p>{help}</p>
                <button
                  type="button"
                  onClick={close}
                  className="mt-2 text-xs font-semibold text-primary-fg hover:underline"
                >
                  {t('common.close', 'Close')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex-1">{children}</div>

      {footer && (
        <div className="mt-4">
          {footer.href ? (
            <a
              href={footer.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm font-semibold text-primary-fg hover:underline"
            >
              {footer.label}
              <Icon name="external-link" size="xs" aria-hidden="true" />
              <span className="sr-only"> {t('shell.rail.newTab', '(opens in a new tab)')}</span>
            </a>
          ) : (
            <Link
              to={footer.to}
              className="inline-flex items-center gap-1 text-sm font-semibold text-primary-fg hover:underline"
            >
              {footer.label}
              <span aria-hidden="true">→</span>
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

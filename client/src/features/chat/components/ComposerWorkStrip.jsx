// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/**
 * What goes on beside the composer, in one line when it is of more than one
 * kind: the sub-agents that work in the background, the follow-ups that wait
 * and the messages that wait for the running answer. The line counts each
 * kind; "Show" opens the lists below it. With one kind only, its list is
 * shown as it is.
 *
 * @param {Object} props
 * @param {{background?: number, followUps?: number, messages?: number}} props.counts
 * @param {boolean} [props.forceOpen] - something in the lists must be seen (a notice)
 * @param {import('react').ReactNode} props.children - the lists
 * @returns {JSX.Element|null}
 */
export default function ComposerWorkStrip({ counts, forceOpen = false, children }) {
  const { t } = useTranslation();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const facts = [
    counts?.background > 0 &&
      t('chat.work.background', '{{count}} sub-agents working', { count: counts.background }),
    counts?.followUps > 0 &&
      t('chat.work.followUps', '{{count}} follow-ups', { count: counts.followUps }),
    counts?.messages > 0 &&
      t('chat.work.messages', '{{count}} messages waiting', { count: counts.messages })
  ].filter(Boolean);
  // Shown once because a notice had to be seen, the lists stay open: what the
  // person looked at, or has the focus in, does not fold away under them.
  if (forceOpen && !open) setOpen(true);
  const folds = facts.length >= 2;
  if (!folds && !children) return null;
  const shown = !folds || open || forceOpen;
  // The lists keep their place in the tree with one kind and with several,
  // so an opened item stays open when a kind comes or goes.
  return (
    <div data-testid={folds ? 'composer-work-strip' : undefined} className="min-w-0">
      {folds && (
        <div className="mx-2 mt-2 flex min-w-0 items-center gap-2 rounded-md bg-surface-muted px-2 py-1 text-xs text-fg">
          <Icon name="clock" size="xs" aria-hidden="true" className="flex-none text-fg-secondary" />
          <span className="min-w-0 flex-1 break-words">{facts.join(' · ')}</span>
          {!forceOpen && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpen(value => !value)}
              className="flex-none rounded px-2 py-0.5 font-medium text-fg hover:bg-surface focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
            >
              {open ? t('chat.work.hide', 'Hide') : t('chat.work.show', 'Show')}
            </button>
          )}
        </div>
      )}
      <div id={panelId} hidden={!shown}>
        {children}
      </div>
    </div>
  );
}

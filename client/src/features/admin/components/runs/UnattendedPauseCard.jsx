// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../../api/adminApi';
import ConfirmDialog from '../../../../shared/components/ConfirmDialog';
import { useConfirmAction } from '../../hooks/useConfirmAction';
import { formatDateTime } from '../../../tasks/utils/taskFormat';
import {
  CALLOUT_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';

/** The drain time the form proposes, in minutes. */
export const DEFAULT_DRAIN_MINUTES = 15;

/** The longest drain time the server accepts, in minutes (`MAX_DRAIN_MINUTES`). */
export const MAX_DRAIN_MINUTES = 1440;

/** How often the time left of the drain is worked out again. */
const TICK_MS = 30_000;

/**
 * The drain time typed into the field as a whole number of minutes, or null when it is not one
 * the server accepts.
 *
 * @param {string} value
 * @returns {number|null}
 */
export function drainMinutesFrom(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const minutes = Number(text);
  return minutes <= MAX_DRAIN_MINUTES ? minutes : null;
}

/**
 * Whole minutes of drain time left, rounded up, or 0 once it is over.
 *
 * @param {{paused?: boolean, drainEndsAt?: string|null}|null} pause
 * @param {number} now
 * @returns {number}
 */
export function drainMinutesLeft(pause, now) {
  if (!pause?.paused) return 0;
  const ends = Date.parse(pause.drainEndsAt || '');
  if (!Number.isFinite(ends) || ends <= now) return 0;
  return Math.ceil((ends - now) / 60_000);
}

/**
 * Admin → Runs: whether unattended runs (scheduled runs, Run now included) start, with the
 * switch that pauses them before an upgrade or during an incident and resumes them afterwards.
 * Both directions ask first. The state shown is the stored one (`unattendedPause` of the run
 * list), so after a reload, a restart or a pause set by another admin the card says the same.
 *
 * @param {Object} props
 * @param {{paused: boolean, since: string|null, drainMinutes: number|null,
 *   drainEndsAt: string|null, draining: boolean, resumedAt: string|null}|null} props.pause
 *   `null` while unknown (not loaded, or the server could not read it)
 * @param {(pause: Object) => (void|Promise<void>)} props.onChanged - Called with the pause the
 *   server answered; the dialog closes once it settled
 * @returns {JSX.Element}
 */
function UnattendedPauseCard({ pause, onChanged }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const headingId = useId();
  const drainId = useId();
  const drainHelpId = useId();
  // Takes focus after a pause or resume: the button that asked goes away with the new state.
  const headingRef = useRef(null);
  const [drainText, setDrainText] = useState(String(DEFAULT_DRAIN_MINUTES));
  const [now, setNow] = useState(() => Date.now());
  const { requestConfirm, dialogProps } = useConfirmAction();

  const minutesLeft = drainMinutesLeft(pause, now);
  const draining = minutesLeft > 0;

  // The time left is worked out again every half minute while there is some.
  useEffect(() => {
    if (!draining) return undefined;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [draining]);

  const drainMinutes = drainMinutesFrom(drainText);

  const pauseRuns = () => {
    if (drainMinutes === null) return;
    requestConfirm({
      title: t('admin.runs.pause.confirmTitle', 'Pause unattended runs?'),
      message: t(
        'admin.runs.pause.confirmMessage',
        'No scheduled task starts a run until you resume, also not with Run now, and the schedules of legacy workflows are held. Answers in chats are not affected. The pause stays on after a restart.'
      ),
      consequences: [
        drainMinutes > 0
          ? t('admin.runs.pause.confirmDrain', {
              count: drainMinutes,
              defaultValue_one:
                'Runs that are running now may finish for {{count}} minute. After that, each one that can be continued goes back to the queue and continues after the resume; any other ends as interrupted.',
              defaultValue_other:
                'Runs that are running now may finish for {{count}} minutes. After that, each one that can be continued goes back to the queue and continues after the resume; any other ends as interrupted.'
            })
          : t(
              'admin.runs.pause.confirmNoDrain',
              'Runs that are running now are put back at once: each one that can be continued goes back to the queue and continues after the resume; any other ends as interrupted.'
            ),
        t('admin.runs.pause.confirmAudit', 'The pause is recorded in the audit log with your name.')
      ],
      confirmLabel: t('admin.runs.pause.confirm', 'Pause unattended runs'),
      focusAfterSuccess: headingRef,
      action: async () => {
        const response = await makeAdminApiCall('/admin/runs/_pause-unattended', {
          method: 'POST',
          body: { drainMinutes }
        });
        setNow(Date.now());
        await onChanged(response.data);
      }
    });
  };

  const resumeRuns = () => {
    requestConfirm({
      title: t('admin.runs.resume.confirmTitle', 'Resume unattended runs?'),
      message: t(
        'admin.runs.resume.confirmMessage',
        'The waiting runs of scheduled tasks start, the runs that were put back continue where they were, and each held schedule of a legacy workflow runs once.'
      ),
      consequences: [
        t(
          'admin.runs.resume.confirmAudit',
          'The resume is recorded in the audit log with your name.'
        )
      ],
      confirmLabel: t('admin.runs.resume.confirm', 'Resume unattended runs'),
      focusAfterSuccess: headingRef,
      action: async () => {
        const response = await makeAdminApiCall('/admin/runs/_resume', { method: 'POST' });
        setNow(Date.now());
        await onChanged(response.data);
      }
    });
  };

  let statusText;
  if (!pause) {
    statusText = t('admin.runs.pause.unknown', 'Whether unattended runs are paused is not known.');
  } else if (!pause.paused) {
    statusText = t(
      'admin.runs.pause.running',
      'Running normally: scheduled tasks start their runs when they are due.'
    );
  } else if (draining) {
    statusText = t('admin.runs.pause.draining', {
      since: formatDateTime(pause.since, language),
      count: minutesLeft,
      defaultValue_one:
        'Paused since {{since}}. Runs that were running may finish for {{count}} more minute.',
      defaultValue_other:
        'Paused since {{since}}. Runs that were running may finish for {{count}} more minutes.'
    });
  } else {
    statusText = t(
      'admin.runs.pause.paused',
      'Paused since {{since}}. No unattended run starts until you resume them.',
      { since: formatDateTime(pause.since, language) }
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className={
        'mb-6 rounded-lg border border-gray-200 bg-white p-4 shadow-xs dark:border-gray-700 dark:bg-gray-800' /* palette-ok: fixed admin card surface and border (white/gray-800, gray-200/700); no admin role for them */
      }
      data-testid="unattended-pause-card"
      data-paused={pause ? String(pause.paused) : 'unknown'}
    >
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-base font-semibold text-admin-fg dark:text-admin-fg-dark focus:outline-hidden"
      >
        {t('admin.runs.pause.title', 'Unattended runs')}
      </h2>
      {/* Not a live region: the time left changes every minute while a drain runs, and the page
          says a pause or resume once through its one live region. */}
      <p
        data-testid="unattended-pause-status"
        className={`mt-2 ${pause?.paused ? CALLOUT_CLASS.warning : 'text-sm text-admin-fg-body dark:text-admin-fg-body-dark'}`}
      >
        {statusText}
      </p>
      {pause && !pause.paused && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="w-48">
            <label htmlFor={drainId} className={LABEL_CLASS}>
              {t('admin.runs.pause.drainLabel', 'Drain time (minutes)')}
            </label>
            <input
              id={drainId}
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_DRAIN_MINUTES}
              step={1}
              value={drainText}
              onChange={event => setDrainText(event.target.value)}
              aria-describedby={drainHelpId}
              aria-invalid={drainMinutes === null || undefined}
              className={INPUT_CLASS}
            />
          </div>
          <button
            type="button"
            className={PRIMARY_BUTTON_CLASS}
            disabled={drainMinutes === null}
            onClick={pauseRuns}
          >
            {t('admin.runs.pause.action', 'Pause unattended runs…')}
          </button>
          <p id={drainHelpId} className={`${HELP_CLASS} basis-full`}>
            {drainMinutes === null
              ? t(
                  'admin.runs.pause.drainInvalid',
                  'Enter a whole number of minutes from 0 to {{max}}.',
                  { max: MAX_DRAIN_MINUTES }
                )
              : t(
                  'admin.runs.pause.drainHelp',
                  'How long runs that are running may still finish once you pause. Before an upgrade, pause, wait for the drain time, upgrade, then resume.'
                )}
          </p>
        </div>
      )}
      {pause?.paused && (
        <div className="mt-4">
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={resumeRuns}>
            {t('admin.runs.resume.action', 'Resume unattended runs…')}
          </button>
        </div>
      )}
      <ConfirmDialog {...dialogProps} />
    </section>
  );
}

export default UnattendedPauseCard;

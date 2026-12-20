// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { wakeTime } from '../utils/followUpFormat';

/**
 * Why an answer started without a message: the wake marker the server stored
 * on it (`wake`: `{ eventId, origin, type, scheduledAt, dueAt?, reports?,
 * continuation? }`). A follow-up says when the person asked for it; the
 * reports of background sub-agents say how many finished; a goal that went on
 * in a new run says that the run before reached a limit.
 *
 * @param {Object} props
 * @param {{origin?: string, type?: string, scheduledAt?: string}} props.wake
 * @returns {JSX.Element|null}
 */
export default function WakeLine({ wake }) {
  const { t, i18n } = useTranslation();
  if (!wake || typeof wake !== 'object') return null;
  const time = wakeTime(wake.scheduledAt, i18n.language);
  const reports = Number.isInteger(wake.reports) && wake.reports > 0 ? wake.reports : 1;
  const text =
    wake.type === 'followup' && time
      ? t('chat.wake.followUp', 'Follow-up you asked for at {{time}}', { time })
      : wake.type === 'delegate.report'
        ? t('chat.wake.subAgent', {
            count: reports,
            defaultValue:
              reports === 1
                ? 'Started because a sub-agent finished'
                : 'Started because {{count}} sub-agents finished'
          })
        : wake.type === 'goal.continue'
          ? t('chat.wake.goalContinued', 'Continued in a new run: the run before reached a limit')
          : t('chat.wake.other', 'Started by itself, without a new message');
  return (
    <p
      className="mb-1 flex items-center gap-1.5 text-xs text-fg-muted-strong"
      data-testid="wake-line"
    >
      <Icon
        name={wake.type === 'delegate.report' ? 'users' : 'clock'}
        size="sm"
        className="shrink-0 text-fg-muted"
        aria-hidden="true"
      />
      <span>{text}</span>
    </p>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { wakeTime } from '../utils/followUpFormat';

/**
 * Why an answer started without a message: the wake marker the server stored
 * on it (`wake`: `{ eventId, origin, type, scheduledAt, dueAt? }`). A
 * follow-up says when the person asked for it.
 *
 * @param {Object} props
 * @param {{origin?: string, type?: string, scheduledAt?: string}} props.wake
 * @returns {JSX.Element|null}
 */
export default function WakeLine({ wake }) {
  const { t, i18n } = useTranslation();
  if (!wake || typeof wake !== 'object') return null;
  const time = wakeTime(wake.scheduledAt, i18n.language);
  const text =
    wake.type === 'followup' && time
      ? t('chat.wake.followUp', 'Follow-up you asked for at {{time}}', { time })
      : t('chat.wake.other', 'Started by itself, without a new message');
  return (
    <p
      className="mb-1 flex items-center gap-1.5 text-xs text-fg-muted-strong"
      data-testid="wake-line"
    >
      <Icon name="clock" size="sm" className="shrink-0 text-fg-muted" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

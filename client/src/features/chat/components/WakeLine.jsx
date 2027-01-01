// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Icon from '../../../shared/components/Icon';
import { useArtifactViewer } from '../contexts/ArtifactViewerContext';
import { wakeTime } from '../utils/followUpFormat';

/**
 * Why an answer started without a message: the wake marker the server stored
 * on it (`wake`: `{ eventId, origin, type, scheduledAt, dueAt?, reports?,
 * continuation?, subAgents? }`). A follow-up says when the person asked for
 * it; the reports of background sub-agents name the sub-agents that finished
 * and link their reports (`subAgents`: `{ runId, title?, state?, reportId? }`;
 * an answer stored before the server named them says how many finished); a
 * goal that went on in a new run says that the run before reached a limit.
 *
 * @param {Object} props
 * @param {{origin?: string, type?: string, scheduledAt?: string}} props.wake
 * @param {boolean} [props.live] - the answer is being written now
 * @returns {JSX.Element|null}
 */
export default function WakeLine({ wake, live = false }) {
  const { t, i18n } = useTranslation();
  const viewer = useArtifactViewer();
  const announce = useAnnounce();
  const valid = Boolean(wake) && typeof wake === 'object';
  // Said once when the answer starts while the person is in the chat: nothing
  // they did started it.
  useEffect(() => {
    if (live && valid) announce(t('chat.wake.announce', 'The chat continues by itself.'));
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [wake?.eventId]);
  if (!valid) return null;
  const time = wakeTime(wake.scheduledAt, i18n.language);
  const reports = Number.isInteger(wake.reports) && wake.reports > 0 ? wake.reports : 1;
  const named =
    wake.type === 'delegate.report' && Array.isArray(wake.subAgents)
      ? wake.subAgents.filter(entry => entry && typeof entry.title === 'string' && entry.title)
      : [];
  const openReport = entry =>
    viewer?.openArtifact?.({
      id: entry.reportId,
      name: entry.title,
      kind: 'document',
      mimeType: 'text/markdown',
      stored: true
    });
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
      className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-fg-muted-strong"
      data-testid="wake-line"
    >
      <Icon
        name={wake.type === 'delegate.report' ? 'users' : 'clock'}
        size="sm"
        className="shrink-0 text-fg-muted"
        aria-hidden="true"
      />
      <span>{named.length > 0 ? `${text}:` : text}</span>
      {named.map((entry, index) => (
        <span key={entry.runId} data-testid="wake-sub-agent" className="min-w-0 break-words">
          {entry.reportId && viewer?.openArtifact ? (
            <button
              type="button"
              onClick={() => openReport(entry)}
              aria-label={t('chat.subAgent.openReportOf', { title: entry.title })}
              className="rounded-sm text-start font-medium text-action hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
            >
              {entry.title}
            </button>
          ) : (
            <span className="text-fg">{entry.title}</span>
          )}
          {index < named.length - 1 ? ',' : ''}
        </span>
      ))}
    </p>
  );
}

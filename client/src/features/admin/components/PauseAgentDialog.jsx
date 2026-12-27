// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { pauseAgent } from '../../../api';
import { errorMessage } from '../../tasks/utils/taskFormat';
import {
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from './formStyles';

/** The longest reason the server takes (`MAX_PAUSE_REASON_CHARS`). */
const MAX_REASON = 500;

/**
 * Pause one agent. The reason is required: everyone who uses the agent reads
 * it. An admin can also stop what the agent is doing now.
 *
 * @param {Object} props
 * @param {{id: string, name: string}} props.agent
 * @param {boolean} props.canStopRuns - The person is an administrator.
 * @param {() => void} props.onClose
 * @param {() => void} props.onPaused - Called once the agent is paused.
 */
export default function PauseAgentDialog({ agent, canStopRuns, onClose, onPaused }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [reason, setReason] = useState('');
  const [stopRunningRuns, setStopRunningRuns] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(event) {
    event.preventDefault();
    if (busy || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await pauseAgent(agent.id, { reason: reason.trim(), stopRunningRuns });
      onPaused();
    } catch (err) {
      const text = errorMessage(err, t('admin.agents.pause.failed'));
      setError(text);
      announce(text);
      setBusy(false);
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      labelledBy={`${id}-title`}
      isDirty={reason.trim().length > 0}
      dirtyTitle={t('admin.agents.pause.title', { name: agent.name })}
    >
      {({ requestClose }) => (
        <form onSubmit={submit} className="space-y-4 px-6 py-5" data-testid="pause-agent-dialog">
          <h2 id={`${id}-title`} className="text-lg font-semibold text-fg">
            {t('admin.agents.pause.title', { name: agent.name })}
          </h2>
          <p className="text-sm text-fg-secondary">{t('admin.agents.pause.text')}</p>
          <div>
            <label htmlFor={`${id}-reason`} className={LABEL_CLASS}>
              {t('admin.agents.pause.reason')}
            </label>
            <textarea
              id={`${id}-reason`}
              rows={3}
              required
              maxLength={MAX_REASON}
              value={reason}
              onChange={event => setReason(event.target.value)}
              aria-describedby={`${id}-reason-help`}
              className={INPUT_CLASS}
            />
            <p id={`${id}-reason-help`} className={HELP_CLASS}>
              {t('admin.agents.pause.reasonHelp')}
            </p>
          </div>
          {canStopRuns && (
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={stopRunningRuns}
                onChange={event => setStopRunningRuns(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-line-control text-primary-fg focus:ring-focus"
              />
              <span>
                {t('admin.agents.pause.stopRuns')}
                <span className="block text-fg-tertiary">
                  {t('admin.agents.pause.stopRunsHelp')}
                </span>
              </span>
            </label>
          )}
          {error && <p className="text-sm text-danger-strong">{error}</p>}
          <div className="flex justify-end gap-3">
            <button type="button" onClick={requestClose} className={SECONDARY_BUTTON_CLASS}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy || !reason.trim()}
              className={PRIMARY_BUTTON_CLASS}
            >
              {t('admin.agents.pause.confirm')}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

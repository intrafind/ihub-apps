// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import SecretRevealDialog from '../../../shared/components/SecretRevealDialog';
import { writeClipboardText } from '../../../shared/utils/clipboard';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import {
  createScheduledTaskWebhook,
  deleteScheduledTaskWebhook,
  rotateScheduledTaskWebhookSecret
} from '../../../api';
import { errorMessage } from '../utils/taskFormat';

const button =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border border-line-control text-fg hover:bg-control-hover disabled:opacity-50';

/** The absolute address of a task's webhook. */
function webhookAddress(taskId, webhookId) {
  const path = buildApiUrl(
    `schedules/${encodeURIComponent(taskId)}/webhooks/${encodeURIComponent(webhookId)}`
  );
  if (/^https?:\/\//.test(path)) return path;
  return `${window.location.origin}${path.startsWith('/') ? '' : '/'}${path}`;
}

/**
 * The webhook of a task that runs as an agent with its own identity: another
 * system starts a run with a signed call. Shown when the task has one, or when
 * the viewer may add one (`task.webhookAllowed`: an admin, and the task runs as
 * such an agent). The owner may always remove it.
 *
 * @param {Object} props
 * @param {Object} props.task - The task as the API returns it.
 * @param {(webhook: Object|null) => void} props.onChanged - The task's webhook after a change
 *   (null once removed); the page shows it and reloads the task.
 */
export default function TaskWebhookPanel({ task, onChanged }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const baseId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [revealed, setRevealed] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const webhook = task.webhook || null;
  if (!webhook && task.webhookAllowed !== true) return null;
  const address = webhook ? webhookAddress(task.id, webhook.id) : '';

  // A confirmation names the webhook it was opened for: once the task shows
  // another one, the dialog closes instead of acting on the new one.
  const confirmingFor = kind =>
    confirming?.kind === kind && Boolean(webhook) && confirming.webhookId === webhook.id;

  const act = async (fn, { reveal = false, removed = false } = {}) => {
    setBusy(true);
    setError(null);
    try {
      const result = await fn();
      if (reveal && result?.secret) setRevealed(result.secret);
      setConfirming(null);
      onChanged(removed ? null : result?.webhook || webhook);
    } catch (err) {
      setError(errorMessage(err, t('scheduledTasks.webhook.failed')));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await writeClipboardText(address);
      announce(t('scheduledTasks.webhook.copied'));
    } catch {
      document.getElementById(`${baseId}-address`)?.select();
    }
  };

  return (
    <div className="border-t border-line pt-3 space-y-2" data-testid="task-webhook">
      <h3 className="text-sm font-semibold text-fg">{t('scheduledTasks.webhook.title')}</h3>
      {webhook ? (
        <>
          <label htmlFor={`${baseId}-address`} className="block text-xs text-fg-tertiary">
            {t('scheduledTasks.webhook.address')}
          </label>
          <div className="flex gap-2">
            <input
              id={`${baseId}-address`}
              type="text"
              readOnly
              value={address}
              onFocus={event => event.target.select()}
              className="min-w-0 flex-1 rounded-lg border border-line-control bg-control text-fg px-2 py-1 text-xs font-mono"
              data-testid="task-webhook-address"
            />
            <button type="button" className={button} onClick={copy}>
              {t('scheduledTasks.webhook.copy')}
            </button>
          </div>
          <p className="text-xs text-fg-secondary">{t('scheduledTasks.webhook.howToSign')}</p>
          <div className="flex flex-wrap gap-2">
            {task.webhookAllowed && (
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => setConfirming({ kind: 'rotate', webhookId: webhook.id })}
              >
                {t('scheduledTasks.webhook.rotate')}
              </button>
            )}
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => setConfirming({ kind: 'remove', webhookId: webhook.id })}
            >
              {t('scheduledTasks.webhook.remove')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-fg-secondary">{t('scheduledTasks.webhook.intro')}</p>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => act(() => createScheduledTaskWebhook(task.id), { reveal: true })}
            data-testid="task-webhook-add"
          >
            {t('scheduledTasks.webhook.add')}
          </button>
        </>
      )}
      {error && !confirming && <p className="text-sm text-danger">{error}</p>}
      <ConfirmDialog
        isOpen={confirmingFor('rotate')}
        title={t('scheduledTasks.webhook.rotateTitle')}
        message={t('scheduledTasks.webhook.rotateMessage')}
        confirmLabel={t('scheduledTasks.webhook.rotate')}
        busy={busy}
        error={confirming ? error : null}
        onConfirm={() =>
          act(() => rotateScheduledTaskWebhookSecret(task.id, confirming.webhookId), {
            reveal: true
          })
        }
        onDeny={() => setConfirming(null)}
      />
      <ConfirmDialog
        isOpen={confirmingFor('remove')}
        title={t('scheduledTasks.webhook.removeTitle')}
        message={t('scheduledTasks.webhook.removeMessage')}
        confirmLabel={t('scheduledTasks.webhook.remove')}
        busy={busy}
        error={confirming ? error : null}
        danger
        onConfirm={() =>
          act(() => deleteScheduledTaskWebhook(task.id, confirming.webhookId), { removed: true })
        }
        onDeny={() => setConfirming(null)}
      />
      <SecretRevealDialog
        isOpen={Boolean(revealed)}
        title={t('scheduledTasks.webhook.secretTitle')}
        secret={revealed || ''}
        description={t('scheduledTasks.webhook.secretDescription')}
        onDone={() => setRevealed(null)}
      />
    </div>
  );
}

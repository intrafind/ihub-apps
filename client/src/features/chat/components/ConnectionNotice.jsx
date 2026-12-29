// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/** Text and button of each state: translation key and English text. */
const STATES = {
  reconnecting: {
    icon: 'refresh',
    text: ['chat.connection.reconnecting', 'Connection lost. Reconnecting…']
  },
  failed: {
    icon: 'exclamation-circle',
    text: [
      'chat.connection.failed',
      'The connection could not be restored. The answer may still be finished on the server.'
    ],
    action: ['chat.connection.retry', 'Try again']
  },
  notStored: {
    icon: 'exclamation-circle',
    text: [
      'chat.connection.notStored',
      'The connection was lost before your message was saved. It was not answered.'
    ],
    action: ['chat.connection.sendAgain', 'Send again']
  },
  lost: {
    icon: 'exclamation-circle',
    text: ['error.connectionLost', 'The connection was lost before the answer was complete.']
  }
};

/**
 * The line under an answer whose connection broke: what the page is doing about
 * it, or what the person can do. The answer's own text is never touched.
 *
 * @param {Object} props
 * @param {{state: string, onAction?: Function}} props.connection - `message.connection`
 * @param {boolean} [props.disabled] - Another answer is being written
 */
export default function ConnectionNotice({ connection, disabled = false }) {
  const { t } = useTranslation();
  const view = STATES[connection?.state];
  if (!view) return null;
  const busy = connection.state === 'reconnecting';
  return (
    <div
      className="mb-1 mt-2 flex flex-wrap items-start gap-x-2 gap-y-1 text-xs text-fg-muted-strong"
      data-testid="answer-connection"
      data-state={connection.state}
    >
      <span className="flex items-start gap-1.5">
        <Icon
          name={view.icon}
          size="sm"
          className={`shrink-0 text-fg-muted ${busy ? 'motion-safe:animate-spin' : ''}`}
          aria-hidden="true"
        />
        <span>{t(...view.text)}</span>
      </span>
      {view.action && connection.onAction && (
        <button
          type="button"
          onClick={() => connection.onAction()}
          disabled={disabled}
          className={
            'underline text-indigo-700 hover:text-indigo-900 disabled:opacity-50 disabled:no-underline dark:text-indigo-300' /* palette-ok: link primary-700/300 with 900 hover; no token matches */
          }
          data-testid="answer-connection-action"
        >
          {t(...view.action)}
        </button>
      )}
    </div>
  );
}

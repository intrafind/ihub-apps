// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/**
 * Above the message box: a filled-in workflow form that the chat has not sent.
 * Its answers are kept until the person starts the workflow or discards them.
 * The page announces it: it renders the message box once per layout.
 *
 * @param {Object} props
 * @param {string} props.text - Why it waits
 * @param {boolean} props.needsChatModel - The selected model only transcribes audio; the
 *   workflow starts by itself once another model is selected.
 * @param {() => void} props.onStart
 * @param {() => void} [props.onEdit] - Opens the form with the answers
 * @param {() => void} props.onDiscard
 */
export default function WaitingWorkflowNote({ text, needsChatModel, onStart, onEdit, onDiscard }) {
  const { t } = useTranslation();
  return (
    <div
      className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-2 text-sm text-fg"
      data-testid="waiting-workflow"
    >
      <p className="min-w-0 flex-1">{text}</p>
      {!needsChatModel && (
        <button
          type="button"
          onClick={onStart}
          className="rounded-md bg-primary px-3 py-1.5 font-medium text-on-primary hover:bg-primary-hover"
        >
          {t('pages.appChat.startForm.submit', 'Start')}
        </button>
      )}
      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          className="rounded-md px-3 py-1.5 text-fg-muted underline hover:text-fg"
        >
          {t('pages.appChat.startForm.editAnswers')}
        </button>
      )}
      <button
        type="button"
        onClick={onDiscard}
        className="rounded-md px-3 py-1.5 text-fg-muted underline hover:text-fg"
      >
        {t('pages.appChat.startForm.discard')}
      </button>
    </div>
  );
}

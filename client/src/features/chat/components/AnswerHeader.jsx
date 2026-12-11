// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * The small line above an answer (iAssistant patterns): the app's icon tile,
 * the app's name, "· AI-generated", then the chip that says what the answer
 * is based on (`AnswerBasis` in its `header` variant, passed in as
 * `basisChip`).
 *
 * The line names the answer: the answer's wrapper is a `role="group"`
 * labelled by `id`, so a screen reader hears "<App> · AI-generated" when it
 * enters the answer. Nothing here is inferred on the client: the chip shows
 * what the server sent (`run/ended.answerBasis`).
 *
 * @param {Object} props
 * @param {string} props.id - Id of the text that labels the answer group
 * @param {Object|null} [props.app] - The app (name, icon, color)
 * @param {string} [props.name] - A name to show instead of the app's (compare mode: the model)
 * @param {React.ReactNode} [props.basisChip] - The answer-basis chip, if the answer has one
 * @returns {JSX.Element}
 */
export default function AnswerHeader({ id, app = null, name = '', basisChip = null }) {
  const { t, i18n } = useTranslation();
  const label = name || getLocalizedContent(app?.name, i18n.language) || '';
  return (
    <div
      className="mb-1.5 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted"
      data-testid="answer-header"
    >
      <span id={id} className="inline-flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm bg-primary text-on-primary"
          style={app?.color ? { backgroundColor: app.color } : undefined}
        >
          <Icon name={app?.icon || 'chat'} className="h-3 w-3" />
        </span>
        {label && <span className="truncate font-medium text-fg-secondary">{label}</span>}
        {label && <span aria-hidden="true">·</span>}
        <span>{t('chatMessage.answerBasis.aiGenerated', 'AI-generated')}</span>
      </span>
      {basisChip}
    </div>
  );
}

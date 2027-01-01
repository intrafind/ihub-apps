// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useWorkflowStartForm } from '../hooks/useWorkflowStartForm';
import { WorkflowStartFields } from './StartWorkflowModal';

/**
 * The form of a workflow in place of a new chat's message box, for an app with
 * `startForm.workflow`. Sending it starts the workflow in this chat.
 *
 * @param {Object} props
 * @param {Object} props.workflow
 * @param {(inputs: Object) => void} props.onSubmit - Receives the start data
 * @param {Object} [props.submitLabel] - Text of the button per language
 * @param {boolean} [props.disabled=false]
 * @param {string|null} [props.errorMessage]
 * @param {React.ReactNode} [props.usageGuideAction]
 */
export default function WorkflowStartForm({
  workflow,
  onSubmit,
  submitLabel,
  disabled = false,
  errorMessage = null,
  usageGuideAction = null
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  useEffect(() => {
    if (errorMessage) announce(errorMessage);
  }, [errorMessage, announce]);
  const form = useWorkflowStartForm({
    workflow,
    isOpen: true,
    modelChoice: false,
    startRequest: async inputs => ({ data: inputs }),
    onStarted: onSubmit
  });

  return (
    // No <form>: the file field opens its pickers inside this element, and their
    // buttons would submit it.
    <section
      aria-labelledby="workflow-start-form-title"
      className="mt-3 w-full rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-6"
      data-testid="workflow-start-form"
    >
      <h2 id="workflow-start-form-title" className="mb-4 text-center text-lg font-semibold text-fg">
        {getLocalizedContent(workflow.name, i18n.language) || workflow.id}
      </h2>
      <WorkflowStartFields workflow={workflow} form={form} />
      {errorMessage && <p className="mb-4 text-sm text-danger">{errorMessage}</p>}
      <div className="flex items-center gap-2">
        {usageGuideAction && <div className="shrink-0">{usageGuideAction}</div>}
        <button
          type="button"
          onClick={() => void form.start()}
          disabled={disabled || form.submitting}
          className="ml-auto rounded-lg bg-primary px-5 py-2 text-sm font-medium text-on-primary hover:bg-primary-hover focus:outline-hidden focus:ring-2 focus:ring-focus focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {getLocalizedContent(submitLabel, i18n.language) ||
            t('pages.appChat.startForm.submit', 'Start')}
        </button>
      </div>
    </section>
  );
}

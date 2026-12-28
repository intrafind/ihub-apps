// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { answerInteraction } from '../../../api';
import { interactionToCheckpoint } from '../../../shared/run/interactionToCheckpoint';
import HumanCheckpoint from '../../workflows/components/HumanCheckpoint';
import {
  APPROVALS_POLL_MS,
  askingWorkflow,
  settleGroupApproval,
  useGroupApprovals
} from '../hooks/useGroupApprovals';

/**
 * The section "Waiting for your group" of the Notifications page: the approvals
 * queue of the viewer (AX-B24). It lists the questions of workflow runs that
 * name a group the viewer is in (`GET /api/interactions/pending?role=approver`),
 * also of runs the viewer did not start and cannot open, and answers them here.
 * Left out while nothing waits for the viewer's groups.
 *
 * @returns {JSX.Element|null}
 */
export default function ApprovalsSection() {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const items = useGroupApprovals({ pollMs: APPROVALS_POLL_MS });

  if (items.length === 0) return null;

  return (
    <section aria-labelledby={headingId} className="mt-8" data-testid="activity-approvals">
      <h2 id={headingId} className="flex items-center gap-2 text-lg font-semibold text-fg">
        <span>{t('activity.sections.approvals', 'Waiting for your group')}</span>
        <span
          className="inline-flex min-w-[1.5rem] justify-center rounded-full bg-sunken-hover px-2 py-0.5 text-sm font-medium text-fg-emphasis"
          data-testid="activity-approvals-count"
        >
          {items.length}
        </span>
      </h2>
      <p className="mt-1 text-sm text-fg-tertiary">
        {t(
          'activity.approvalsIntro',
          'Workflows ask a group you belong to. One answer from any member continues the run.'
        )}
      </p>
      <ul className="mt-3 space-y-4">
        {items.map(interaction => {
          const workflowName = askingWorkflow(interaction, i18n.language);
          return (
            <li key={interaction.id} data-testid="activity-approval">
              {workflowName && (
                <p className="mb-2 text-sm font-medium text-fg-secondary">
                  {t('activity.approvalWorkflow', 'Workflow: {{name}}', { name: workflowName })}
                </p>
              )}
              <HumanCheckpoint
                checkpoint={interactionToCheckpoint(interaction)}
                onRespond={async ({ response, data, skipped }) => {
                  await answerInteraction(
                    interaction.runId,
                    interaction.id,
                    skipped ? { skipped: true } : { value: response, ...(data ? { data } : {}) },
                    { channel: 'queue' }
                  );
                  settleGroupApproval(interaction.id);
                }}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

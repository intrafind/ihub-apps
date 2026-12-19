// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { answerInteraction, fetchPendingInteractions } from '../../../api';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { interactionToCheckpoint } from '../../../shared/run/interactionToCheckpoint';
import HumanCheckpoint from '../../workflows/components/HumanCheckpoint';

/** How often the section asks while the page is open. */
export const APPROVALS_POLL_MS = 30_000;

/**
 * The section "Waiting for your answer" of the Activity page: the approvals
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
  const [items, setItems] = useState([]);

  const load = useCallback(async () => {
    try {
      const body = await fetchPendingInteractions({ role: 'approver' });
      setItems(Array.isArray(body?.items) ? body.items : []);
    } catch {
      // What is listed stays; the next read corrects it.
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load();
    }, APPROVALS_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (items.length === 0) return null;

  return (
    <section aria-labelledby={headingId} className="mt-8" data-testid="activity-approvals">
      <h2 id={headingId} className="flex items-center gap-2 text-lg font-semibold text-fg">
        <span>{t('activity.sections.approvals', 'Waiting for your answer')}</span>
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
          const workflowName =
            getLocalizedContent(interaction.workflow?.name, i18n.language) ||
            interaction.workflow?.id;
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
                  setItems(prev => prev.filter(item => item.id !== interaction.id));
                  void load();
                }}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

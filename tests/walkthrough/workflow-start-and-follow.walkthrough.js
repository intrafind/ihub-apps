// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Start a version 2 workflow from the Workflows page and follow its run: the
 * card says what the workflow needs, the start dialog asks for the inputs its
 * Start step declares, and the run's page lists each step with its status and
 * the result the run wrote. Workflow runs lists the run.
 *
 * The workflow is saved through the admin API: the editor for version 2
 * workflows comes in a later pull request, with its own journey. The cleanup
 * deletes the workflow and switches the feature back off.
 */

const WORKFLOW_ID = 'walkthrough-team-brief';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Team brief', de: 'Team-Kurzbericht' },
  description: {
    en: 'Writes a short brief on a topic for your team.',
    de: 'Schreibt einen kurzen Bericht zu einem Thema für Ihr Team.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        topic: {
          type: 'text',
          required: true,
          label: { en: 'Topic', de: 'Thema' },
          description: { en: 'What the brief is about', de: 'Worum es im Bericht geht' }
        },
        audience: {
          type: 'select',
          options: ['Team', 'Management', 'Customers'],
          default: 'Team',
          label: { en: 'Audience', de: 'Zielgruppe' }
        }
      }
    },
    {
      id: 'brief',
      kind: 'write-result',
      title: { en: 'Write the brief', de: 'Bericht schreiben' },
      name: 'brief.md',
      template: '# {{topic}}\n\nFor: {{audience}}',
      variables: { topic: 'input.topic', audience: 'input.audience' }
    }
  ],
  results: { brief: 'steps.brief.output.artifact.text' }
};

const TOPIC = 'Rivers of Europe';

defineWalkthrough({
  name: 'workflow-start-and-follow',
  title: 'Start a workflow and follow its run',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    expect((await request.post('/api/workflows', { data: WORKFLOW })).status(), 'save').toBe(201);

    // 1 · The Workflows page: the card names the workflow and what it needs.
    await page.goto('/workflows');
    const de = look.language === 'de';
    const title = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    // The card: the nearest box around the workflow's heading that holds its start button.
    const cardName = title;
    // The card in All workflows: its name is the button that starts it.
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(
      card.getByText(
        t('workflows.card.needs', { inputs: de ? 'Thema, Zielgruppe' : 'Topic, Audience' })
      )
    ).toBeVisible();
    await d.step(1, 'Find the workflow on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflows-page',
      title: 'The workflow on the Workflows page',
      description:
        'Workflows lists the workflows you may run. The card of Team brief says what it does and what it needs to start: a topic and an audience. Selecting the card starts it.'
    });

    // 2 · The start dialog asks for the inputs of the Start step.
    await d.step(2, 'Start it and fill in what it asks for');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const topic = dialog.getByLabel(de ? 'Thema' : 'Topic');
    await d.type(topic, TOPIC);
    await expect(dialog.getByLabel(de ? 'Zielgruppe' : 'Audience')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'What the workflow asks for',
      description:
        'The start dialog asks for the inputs of the workflow: a topic, which is required, and an audience, which is Team when you leave it empty.'
    });

    // 3 · The run's page: the result first, the steps folded to one line.
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    // The header says the state once, and follows the run to its end.
    await expect(
      page
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 15_000 });
    const result = page.getByTestId('run-result');
    await expect(result.getByRole('heading', { name: 'Brief', exact: true })).toBeVisible();
    await expect(result.getByRole('button', { name: t('workflows.result.ask') })).toBeVisible();
    // Nothing above the result but the header: no status card, no "Workflow Output".
    await expect(page.getByText(t('workflows.outputTitle'), { exact: true })).toHaveCount(0);
    const plan = page.getByRole('region', { name: t('workflows.plan.title') });
    await expect(plan.getByTestId('run-plan-summary')).toHaveText(
      t('workflows.plan.stepsDone', { done: 2, total: 2 })
    );
    await d.step(3, 'The result comes first');
    await d.point(result);
    await d.pause();
    await d.shot({
      slug: '03-run',
      title: 'The result first',
      description:
        'A finished run opens on its result: the brief, with Open, Copy, Download and Ask about this result. The header says Done once, with the start time and how long it took. The steps fold to one line.'
    });

    // 3b · The steps open on a click.
    const toggle = plan.getByRole('button', { name: t('workflows.plan.title'), exact: true });
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await d.click(toggle);
    await expect(plan.getByText(t('workflows.plan.status.completed'), { exact: true })).toHaveCount(
      2
    );
    await plan.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(plan);
    await d.pause();
    await d.shot({
      slug: '04-steps',
      title: 'The steps, when you want them',
      description:
        'Steps opens to show each step with its status: Start and Write the brief are done. What you gave and the technical details fold the same way.'
    });

    // 4 · Workflow runs lists the run.
    await d.step(4, 'Find the run again under Workflow runs');
    await page.goto('/workflows');
    await d.click(page.getByRole('link', { name: t('agentsAndWorkflows.tabs.runs') }));
    const row = page.getByText(title).first();
    await expect(row).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-my-executions',
      title: 'The run under Workflow runs',
      description:
        'Workflow runs lists your runs, newest first, with their status. Open one to see its steps again.'
    });
  }
});

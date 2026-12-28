// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A version 2 workflow calls an action of a connected system: its Action step
 * calls the "draw_flow" tool of the test MCP server (`e2e-diagrams`), and the
 * result is written into the run's file. The admin asks for approval of that
 * integration's actions, so the run asks the person who started it first;
 * one click runs the action and the run ends with its result.
 *
 * The workflow is saved through the admin API. It calls no model. The
 * cleanup deletes the workflow, takes the approval back and switches the
 * feature off.
 */

const WORKFLOW_ID = 'walkthrough-draw-flow';
const INTEGRATION = 'e2e-diagrams';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Draw the review flow', de: 'Prüfablauf zeichnen' },
  description: {
    en: 'Draws the review flow with the diagram tool and writes it into a note.',
    de: 'Zeichnet den Prüfablauf mit dem Diagrammwerkzeug und schreibt ihn in eine Notiz.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        title: {
          type: 'text',
          required: true,
          label: { en: 'Title of the note', de: 'Titel der Notiz' }
        }
      }
    },
    {
      id: 'draw',
      kind: 'action',
      title: { en: 'Draw the flow', de: 'Ablauf zeichnen' },
      action: `${INTEGRATION}:draw_flow`
    },
    {
      id: 'note',
      kind: 'write-result',
      title: { en: 'Write the note', de: 'Notiz schreiben' },
      name: 'flow.md',
      template: '# {{title}}\n\n{{flow}}',
      variables: { title: 'input.title', flow: 'steps.draw.output.text' },
      after: ['draw']
    }
  ],
  results: { note: 'steps.note.output.artifact' }
};

/** Ask for approval of every action of the test MCP server, or take that back. */
function approval(request, value) {
  return request.put(`/api/admin/integrations/installed/${INTEGRATION}/approval`, {
    data: { approval: value }
  });
}

defineWalkthrough({
  name: 'workflow-action-step',
  title: 'A workflow calls an action of a connected system, after you approve it',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    await approval(request, null);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    expect((await approval(request, { default: 'always' })).ok(), 'ask for approval').toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    expect((await request.post('/api/workflows', { data: WORKFLOW })).status(), 'save').toBe(201);
    const de = look.language === 'de';

    // 1 · Start the workflow.
    await page.goto('/workflows');
    const name = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name, exact: true }) });
    await expect(card).toBeVisible();
    await d.click(card.getByRole('button', { name, exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await d.type(
      dialog.getByLabel(de ? 'Titel der Notiz' : 'Title of the note'),
      de ? 'Prüfablauf' : 'Review flow'
    );
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);

    // 2 · The run asks before it calls the action.
    const questionCard = page.getByTestId('checkpoint-card');
    const question = questionCard.getByText(
      de
        ? /Soll der Workflow die Aktion „.+“ ausführen\?/
        : /Should the workflow run the action ".+"\?/
    );
    await expect(question).toBeVisible({ timeout: 15_000 });
    await expect(
      page
        .locator('header')
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.waiting') })
    ).toBeVisible();
    await d.step(1, 'The run asks before it calls the action');
    await d.point(question);
    await d.pause();
    await d.shot({
      slug: '01-approve',
      title: 'Approve the action',
      description:
        'The Action step calls a tool of a connected system. The admin asks for approval of its actions, so the run waits and asks you first, with what it would send. Nothing was called yet.'
    });

    // 3 · One click runs it; the run ends with the tool's result.
    await d.step(2, 'Run it');
    await d.click(
      questionCard.getByRole('button', { name: de ? 'Ausführen' : 'Run it', exact: true })
    );
    await expect(
      page
        .locator('header')
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 20_000 });
    const result = page.getByTestId('run-result');
    await expect(result).toBeVisible();
    await expect(result.getByText(/Drew a flow/)).toBeVisible();
    await d.point(result);
    await d.pause();
    await d.shot(
      {
        slug: '02-done',
        title: 'The run after the approval',
        description:
          'After your click the action runs once, and the run writes its answer into the note. Steps says all three steps are done.'
      },
      { fullPage: true }
    );
  }
});

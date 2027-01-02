// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin reads and extends a workflow in the step list: a line per step on
 * what it does, the steps of a Branch under Yes and No, a plus between two
 * steps, and the tools and skills of an Agent step in the open.
 */

const WORKFLOW_ID = 'walkthrough-step-list';
const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Customer complaint', de: 'Kundenbeschwerde' },
  description: {
    en: 'Assesses a complaint, asks how urgent it is and writes the reply.',
    de: 'Bewertet eine Beschwerde, fragt nach der Dringlichkeit und schreibt die Antwort.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      title: { en: 'The complaint', de: 'Die Beschwerde' },
      inputs: {
        complaint: { type: 'text', label: { en: 'Complaint', de: 'Beschwerde' } },
        points: { type: 'lines', label: { en: 'Points to check', de: 'Zu prüfende Punkte' } }
      }
    },
    {
      id: 'assess',
      kind: 'agent-step',
      title: { en: 'Assess the complaint', de: 'Beschwerde bewerten' },
      instructions: 'Assess the complaint {{complaint}}: how urgent is it?',
      variables: { complaint: { ref: 'input.complaint' } },
      tools: ['web-search'],
      after: ['start']
    },
    {
      id: 'each',
      kind: 'for-each',
      title: { en: 'Check each point', de: 'Jeden Punkt prüfen' },
      items: 'input.points',
      after: ['assess']
    },
    {
      id: 'point',
      kind: 'agent-step',
      parent: 'each',
      title: { en: 'Check one point', de: 'Einen Punkt prüfen' },
      instructions: 'Check {{point}} against the complaint.',
      variables: { point: { ref: 'item' } }
    },
    {
      id: 'ask',
      kind: 'ask-person',
      title: { en: 'Is it urgent?', de: 'Ist es dringend?' },
      question: 'Is {{complaint}} urgent?',
      variables: { complaint: { ref: 'input.complaint' } },
      answer: 'confirm',
      after: ['each']
    },
    {
      id: 'urgent',
      kind: 'branch',
      title: { en: 'Urgent?', de: 'Dringend?' },
      when: { equals: [{ ref: 'steps.ask.output.answer' }, true] },
      ifTrue: ['call']
    },
    {
      id: 'call',
      kind: 'agent-step',
      title: { en: 'Prepare a call', de: 'Anruf vorbereiten' },
      instructions: 'Write three sentences for a call about {{assess}}.',
      variables: { assess: { ref: 'steps.assess.output.text' } }
    },
    {
      id: 'summary',
      kind: 'write-result',
      title: { en: 'Save the summary', de: 'Zusammenfassung speichern' },
      name: 'complaint.md',
      template: '{{assess}}\n\n{{#each points}}\n- {{this}}\n{{/each}}',
      variables: { assess: 'steps.assess.output.text', points: 'steps.each.output.items' },
      after: ['call']
    }
  ],
  results: { summary: 'steps.summary.output.artifact' }
};

defineWalkthrough({
  name: 'workflow-step-list',
  title: 'Read a workflow in the step list and add a step in between',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', { data: { workflows: true } });
    expect(features.ok(), 'switch on workflows').toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), await saved.text()).toBe(201);
    const editor = key => t(`workflows.stepEditor.${key}`);
    const titleOf = id => WORKFLOW.steps.find(step => step.id === id).title[look.language];
    const pick = (menu, kind) =>
      d.click(menu.getByRole('button').filter({ hasText: editor(`kindHelp.${kind}`) }));

    // 1 · The whole workflow at a glance.
    await d.step(1, 'Read what each step does');
    await page.goto(`/admin/workflows/${WORKFLOW_ID}/edit`);
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('step-summary-assess')).toContainText(
      WORKFLOW.steps[0].inputs.complaint.label[look.language]
    );
    await expect(list).not.toContainText('{{');
    await list.evaluate(element => element.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot(
      {
        slug: '01-list',
        title: 'The steps and what they do',
        description:
          'Each step shows its kind as a picture and a line on what it does. Prepare a call stands under Yes of the Branch; for No, nothing runs yet.'
      },
      { fullPage: true }
    );

    // 2 · A step between two others.
    await d.step(2, 'Add a step between two others');
    const between = page.getByTestId('add-assess-add-0-all');
    await d.click(between.getByRole('button').first());
    await between.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-between',
      title: 'Add a step in between',
      description:
        'The plus between two steps opens the list of steps. The new step goes exactly there.'
    });
    await pick(between, 'writeResult');
    await expect(page.getByTestId('step-row-write_result')).toBeVisible();
    const order = await list
      .getByTestId(/^step-row-/)
      .evaluateAll(rows => rows.map(row => row.dataset.testid));
    expect(order.indexOf('step-row-write_result')).toBe(order.indexOf('step-row-assess') + 1);
    await d.click(list.locator('button[aria-controls="step-form-write_result"]'));

    // 3 · A step for the other way of the Branch.
    await d.step(3, 'Say what happens for No');
    const no = page.getByTestId('empty-urgent-ifFalse');
    await d.click(no.getByRole('button', { name: editor('addNo') }));
    await pick(no, 'agentStep');
    const reply = page.locator('#step-form-agent_step');
    await d.type(
      reply.getByLabel(editor('fields.title'), { exact: true }),
      look.language === 'de' ? 'Freundlich antworten' : 'Write a friendly reply'
    );
    await d.click(list.locator('button[aria-controls="step-form-agent_step"]'));
    await expect(page.getByTestId('empty-urgent-ifFalse')).toHaveCount(0);
    await page
      .getByTestId('step-row-urgent')
      .evaluate(element => element.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '03-yes-and-no',
      title: 'Yes and No of a Branch',
      description:
        'The two ways of the Branch stand under it, each step marked Yes or No. Save the summary runs after both.'
    });

    // 4 · Tools and skills in the open.
    await d.step(4, 'See the tools and skills of a step');
    await d.click(list.getByRole('button', { name: new RegExp(`${titleOf('assess')}$`) }).first());
    const form = page.locator('#step-form-assess');
    await expect(form.getByTestId('step-tools')).toBeVisible();
    await expect(form.getByTestId('text-reads-instructions')).toBeVisible();
    await page
      .getByTestId('step-row-assess')
      .evaluate(element => element.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '04-tools-and-skills',
      title: 'Tools and skills in the open',
      description:
        'Tools and skills stand below the task of an Agent step, no longer under Options. Below the task stands how it reads, with the names of the values.'
    });
  }
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin sets what a workflow step works with without typing an id, braces or
 * JSON: the model, the tools, the action and its inputs, the fields of a result,
 * values in a text and the answers a Branch compares with. Nothing is saved.
 */

/** A connected system of the journey, whose action has inputs of several kinds. */
const TICKETS = {
  instanceId: 'walkthrough-tickets',
  name: { en: 'Tickets', de: 'Tickets' },
  description: { en: 'The service desk', de: 'Der Service-Desk' },
  source: 'http',
  auth: { mode: 'none' },
  http: { baseUrl: 'https://tickets.example.com/api' },
  approvalDefault: 'writes',
  actions: [
    {
      name: 'create_ticket',
      title: { en: 'Create a ticket', de: 'Ticket anlegen' },
      description: { en: 'Creates a ticket.', de: 'Legt ein Ticket an.' },
      sideEffect: 'write',
      dataFlow: 'internal',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'One line that says what is wrong.' },
          priority: { type: 'string', enum: ['low', 'normal', 'high'] },
          labels: {
            type: 'array',
            items: { type: 'string' },
            description: 'Labels to find the ticket by.'
          },
          notifyTeam: { type: 'boolean', description: 'Sends a mail to the team.' }
        },
        required: ['summary', 'priority']
      },
      request: { method: 'POST', url: '/tickets', body: '{"summary": "{{summary}}"}' }
    }
  ]
};

defineWalkthrough({
  name: 'workflow-step-pickers',
  title: 'Set up workflow steps without ids, braces or JSON',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await request.delete(`/api/admin/integrations/installed/${TICKETS.instanceId}`);
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await page.request.delete(`/api/admin/integrations/installed/${TICKETS.instanceId}`);
    let created = await page.request.post('/api/admin/integrations/builder', { data: TICKETS });
    if (created.status() === 409) {
      // The definition stays when the installation is deleted after the first look.
      created = await page.request.post('/api/admin/integrations/installed', {
        data: {
          id: TICKETS.instanceId,
          definition: `custom/${TICKETS.instanceId}`,
          enabled: true
        }
      });
    }
    expect(created.ok(), await created.text()).toBe(true);
    const text = (key, values) => t(`workflows.stepEditor.${key}`, values);
    const addStep = async kind => {
      await d.click(page.getByRole('button', { name: text('addStep') }));
      await d.click(
        // A menu entry is named by the kind and its help text.
        page
          .getByRole('button', { name: t(`workflows.steps.kinds.${kind}`) })
          .filter({ hasText: text(`kindHelp.${kind}`) })
      );
    };

    // 1 · The model of an Agent step.
    await page.goto('/admin/workflows/new/edit');
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.step(1, 'Pick the model of an Agent step');
    await addStep('agentStep');
    const agent = page.locator('#step-form-agent_step');
    await d.click(agent.getByText(text('options'), { exact: true }));
    const model = agent.getByLabel(text('fields.model'), { exact: true });
    await expect(model.locator('option').nth(1)).toBeAttached();
    await d.point(model);
    await model.selectOption({ index: 1 });
    await d.pause();
    await model.scrollIntoViewIfNeeded();
    await d.shot({
      slug: '01-model',
      title: 'The model is a list',
      description:
        'The Options of an Agent step: Model lists the models by name, with the default model first. No tools are picked yet.'
    });

    // 2 · Its tools.
    await d.step(2, 'Tick the tools it may use');
    const tools = agent.getByTestId('step-tools');
    await d.click(tools.getByRole('button', { name: text('tools.choose') }));
    await d.click(tools.getByRole('checkbox', { name: text('tools.webSearch'), exact: true }));
    await d.click(tools.locator('button[aria-expanded="false"]').first());
    await d.click(tools.getByRole('listitem').getByRole('listitem').getByRole('checkbox').first());
    await expect(tools.getByText(t('workflows.stepEditor.tools.webSearch')).first()).toBeVisible();
    await tools.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-tools',
      title: 'The tools are ticked in a list',
      description:
        'The list holds web search and every installed integration, whole or by single action, with a search above it. What is picked shows as chips.'
    });

    // 3 · The fields it returns, as rows.
    await d.step(3, 'List the fields it returns');
    const addField = agent.getByRole('button', { name: text('schema.add'), exact: true }).first();
    await d.click(addField);
    await agent.getByLabel(text('schema.name', { number: 1 }), { exact: true }).fill('urgent');
    await agent.getByLabel(text('schema.type', { number: 1 })).selectOption('boolean');
    await d.click(addField);
    await agent.getByLabel(text('schema.name', { number: 2 }), { exact: true }).fill('summary');
    await addField.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-fields',
      title: 'What a step returns is a list of fields',
      description:
        'Each field has a name, a type and a line on what it holds. There is no JSON schema to write.'
    });
    // Close the form: the next steps are what the screens show.
    await page.locator('[aria-controls="step-form-agent_step"]').click();

    // 4 · An Action: its inputs follow from the picked action.
    await d.step(4, 'Fill in what the action needs');
    await addStep('action');
    const form = page.locator('#step-form-action');
    const action = form.getByLabel(new RegExp(`^${text('fields.action')}( \\*)?$`));
    await d.point(action);
    await action.selectOption(`${TICKETS.instanceId}:create_ticket`);
    const inputs = form.getByTestId('action-inputs');
    await inputs
      .getByLabel(text('actionInputs.from', { name: 'Summary' }), { exact: true })
      .selectOption('ref');
    await inputs
      .getByTestId('action-input-summary')
      .getByLabel(/^Summary/)
      .selectOption('steps.agent_step.output.data.summary');
    await inputs.getByLabel(/^Priority/).selectOption('high');
    await d.pause();
    await form.scrollIntoViewIfNeeded();
    await d.shot({
      slug: '04-action',
      title: 'Each input of the action is a field',
      description:
        'Required inputs come first, each with its description. An input is typed in, picked from a list, or taken from an earlier step, here the field “summary” of the Agent step.'
    });
    await page.locator('[aria-controls="step-form-action"]').click();

    // 5 · A Branch compares with values that are known.
    await d.step(5, 'Compare with an answer from the list');
    await addStep('branch');
    const branch = page.locator('#step-form-branch');
    await branch
      .getByLabel(new RegExp(`^${text('fields.whenValue')}`))
      .selectOption('steps.agent_step.output.data.urgent');
    await branch
      .getByLabel(new RegExp(`^${text('fields.whenCompared')}`))
      .selectOption({ label: text('comparedTypes.yes') });
    await branch.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '05-branch',
      title: 'A Branch offers the possible answers',
      description:
        'For yes or no, a choice or the verdict of a Check, the value to compare with is a list. A second condition can be added without JSON.'
    });
    await page.locator('[aria-controls="step-form-branch"]').click();

    // 6 · A text takes values without typing braces.
    await d.step(6, 'Insert a value into a text');
    await addStep('writeResult');
    const result = page.locator('#step-form-write_result');
    const template = result.getByLabel(new RegExp(`^${text('fields.template')}`));
    await d.type(template, '# ');
    const insert = result.getByLabel(text('insertValueInto', { field: text('fields.template') }));
    await d.point(insert);
    await insert.selectOption('steps.agent_step.output.data.summary');
    await expect(template).toHaveValue('# {{summary}}');
    await result.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '06-insert',
      title: '“Insert a value” writes the placeholder',
      description:
        'The list beside the text holds the inputs and the results of earlier steps. Picking one writes it where the cursor is.'
    });
  }
});

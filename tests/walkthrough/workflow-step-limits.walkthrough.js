// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The second part of the step settings: a For each that collects a result and
 * repeats until a condition holds, a fixed project to search, how long a step
 * may take and what its run shows, and in a personal workflow the tools the
 * administrator allows. Nothing is saved.
 */

const PROJECT_NAME = 'Rivers research';
const FEATURES = ['workflows', 'userWorkflows', 'projects', 'userProjects'];
const ENGINES = [{ id: 'brave', name: 'Brave Search' }];
const ACTIONS = [
  {
    id: 'helpdesk_findTickets',
    name: 'Find tickets',
    description: 'Finds tickets by words.',
    integration: { instanceId: 'helpdesk', label: 'Helpdesk', action: 'findTickets' }
  }
];

/** What the play switched on or made, for the cleanup. */
let switchedOn = [];
let projectId = null;

defineWalkthrough({
  name: 'workflow-step-limits',
  title: 'Repeat, limit and place the steps of a workflow',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    if (projectId) await request.delete(`/api/projects/${projectId}`);
    projectId = null;
    if (switchedOn.length) {
      await request.put('/api/admin/features', {
        data: Object.fromEntries(switchedOn.map(id => [id, false]))
      });
    }
    switchedOn = [];
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const { request } = page;
    const listed = await request.get('/api/admin/features');
    expect(listed.ok(), await listed.text()).toBe(true);
    const { items: features } = await listed.json();
    switchedOn = FEATURES.filter(id => !features.find(feature => feature.id === id)?.enabled);
    expect(
      (
        await request.put('/api/admin/features', {
          data: Object.fromEntries(FEATURES.map(id => [id, true]))
        })
      ).ok(),
      'switch on workflows and projects'
    ).toBe(true);
    const project = await request.post('/api/projects', { data: { name: PROJECT_NAME } });
    expect(project.status(), await project.text()).toBe(201);
    projectId = (await project.json()).id;

    // What an administrator allows for personal workflows is set in platform.json
    // only, so the play answers the list of allowed actions itself.
    await page.route('**/api/user-workflows/actions*', route =>
      route.fulfill({ json: { items: ACTIONS, webSearchEngines: ENGINES } })
    );

    const text = (key, values) => t(`workflows.stepEditor.${key}`, values);
    const field = (form, key) => form.getByLabel(new RegExp(`^${text(`fields.${key}`)}( \\*)?$`));
    const addStep = async (kind, inside) => {
      await d.click(page.getByRole('button', { name: inside || text('addStep'), exact: true }));
      await d.click(
        page
          .getByRole('button', { name: t(`workflows.steps.kinds.${kind}`) })
          .filter({ hasText: text(`kindHelp.${kind}`) })
      );
    };
    const toggle = id => page.locator(`[aria-controls="step-form-${id}"]`).click();

    // 1 · A For each repeats until the person is content.
    await page.goto('/admin/workflows/new/edit');
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.step(1, 'Repeat until the answer is yes');
    await addStep('forEach');
    await toggle('for_each');
    await addStep('askPerson', text('addInside', { step: t('workflows.steps.kinds.forEach') }));
    const ask = page.locator('#step-form-ask_person');
    await field(ask, 'answer').selectOption('confirm');
    await toggle('ask_person');
    await toggle('for_each');
    const loop = page.locator('#step-form-for_each');
    await field(loop, 'collect').selectOption('steps.ask_person.output.answer');
    await d.click(loop.getByLabel(text('fields.repeat')));
    await field(loop, 'whenValue').selectOption('steps.ask_person.output.answer');
    await field(loop, 'whenCompared').selectOption({ label: text('comparedTypes.yes') });
    await loop.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '01-repeat',
      title: 'A For each collects a result and repeats',
      description:
        'What is collected and when it stops are lists of what the steps inside return. The number of rounds always has a limit.'
    });
    await toggle('for_each');

    // 2 · The same project in every run, searched again for what is missing.
    await d.step(2, 'Search one of your projects');
    await addStep('findDocuments');
    const find = page.locator('#step-form-find_documents');
    await field(find, 'source').selectOption('project');
    const place = field(find, 'project');
    await d.point(place);
    await place.selectOption({ label: PROJECT_NAME });
    await d.click(find.getByText(text('options'), { exact: true }));
    await d.click(find.getByLabel(text('fields.refine')));
    await find.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '02-project',
      title: 'Find documents searches a fixed project',
      description:
        'The project is picked by name, or asked at the start. “Search again for what is missing” lets the model add searches for a few rounds.'
    });

    // 3 · Long documents: how much of each one is read.
    await d.step(3, 'Read long documents');
    await field(find, 'content').selectOption('on-demand');
    await field(find, 'limitDocuments').fill('500');
    await field(find, 'maxChars').fill('400000');
    await field(find, 'maxChars').scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-long-documents',
      title: 'Find documents reads long documents',
      description:
        'With “The whole text, one document at a time”, a text is loaded when a later step comes to the document. A field says how many characters of each document are read, at most 400,000.'
    });
    await toggle('find_documents');

    // 4 · How long a step may take, and what its run shows.
    await d.step(4, 'Limit the time and the length');
    await addStep('agentStep');
    const agent = page.locator('#step-form-agent_step');
    await d.click(agent.getByText(text('options'), { exact: true }));
    await field(agent, 'timeoutSeconds').fill('300');
    await field(agent, 'maxTokens').fill('2000');
    await field(agent, 'progress').fill('This can take a few minutes.');
    await field(agent, 'progress').scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '04-limits',
      title: 'A step has a time limit and a text for its run',
      description:
        'The Options of an Agent step end with the time limit, the longest answer and the text the page of the run shows meanwhile.'
    });

    // 5 · A personal workflow ticks what the administrator allows.
    await d.step(5, 'Let your own workflow use a tool');
    await page.goto('/workflows/mine/new');
    await d.click(page.getByRole('button', { name: t('workflows.conversation.skip') }));
    await d.click(page.getByRole('button', { name: text('addStep'), exact: true }));
    await d.click(
      page.getByRole('button', { name: t('workflows.simpleSteps.kinds.assistant') }).last()
    );
    const own = page.locator('#step-form-agent_step');
    await d.click(own.getByText(text('options'), { exact: true }));
    const tools = own.getByTestId('step-tools');
    await d.click(tools.getByRole('button', { name: text('tools.choose') }));
    await d.click(tools.getByRole('checkbox').first());
    await tools.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '05-personal-tools',
      title: 'The tools of a step in your own workflow',
      description:
        'The list holds only the actions the administrator allows for personal workflows and that you may use.'
    });
  }
});

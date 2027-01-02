// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A personal workflow with an approval: the editor says that the step below
 * the Branch also runs after a refusal, the user makes it run only for Yes,
 * tests the workflow with the mail it asks for, changes the drafted text and
 * approves it, and the last step works with the changed text. The assistant is
 * the e2e model stub, which repeats what it was asked.
 */

const NAME = 'Answer a mail';
const MAIL = 'When does my order ship? Regards, Ida Berg';
const CHANGED = 'Dear Ms Berg, your order ships on Monday.';

const WORKFLOW = {
  name: { en: NAME, de: NAME },
  description: { en: 'Drafts an answer and asks before it is used.' },
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { mail: { type: 'text', label: { en: 'Text of the mail' }, required: true } }
    },
    {
      id: 'draft',
      kind: 'agent-step',
      title: { en: 'Draft the answer' },
      instructions: 'Draft an answer to the mail.\n\n{{mail}}',
      variables: { mail: { ref: 'input.mail' } }
    },
    {
      id: 'review',
      kind: 'ask-person',
      title: { en: 'Approve the answer' },
      question: 'Is this answer fine?',
      answer: 'review',
      draft: '{{text}}',
      variables: { text: { ref: 'steps.draft.output.text' } },
      after: ['draft']
    },
    {
      id: 'approved',
      kind: 'branch',
      title: { en: 'Approved?' },
      when: { equals: [{ ref: 'steps.review.output.answer' }, 'approve'] },
      ifTrue: ['spelling'],
      after: ['review']
    },
    {
      id: 'spelling',
      kind: 'agent-step',
      title: { en: 'Check the spelling' },
      instructions: 'Correct the spelling.\n\n{{text}}',
      variables: { text: { ref: 'steps.review.output.text' } },
      after: ['approved']
    }
  ],
  results: {}
};

/** Removes the personal workflows this journey made. */
async function removeOwn(request) {
  const list = await request.get('/api/user-workflows?scope=mine');
  if (!list.ok()) return;
  for (const item of (await list.json()).items || []) {
    const name = typeof item.name === 'string' ? item.name : item.name?.en;
    if (name === NAME) await request.delete(`/api/user-workflows/${item.id}`);
  }
}

defineWalkthrough({
  name: 'personal-workflow-approval',
  title: 'Approve a text before the next step uses it',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    await removeOwn(request);
    await request.put('/api/admin/features', {
      data: { workflows: false, userWorkflows: false }
    });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const features = await request.put('/api/admin/features', {
      data: { workflows: true, userWorkflows: true }
    });
    expect(features.ok(), 'switch on personal workflows').toBe(true);
    await removeOwn(request);
    const created = await request.post('/api/user-workflows', { data: { workflow: WORKFLOW } });
    expect(created.status(), await created.text()).toBe(201);
    const { id } = await created.json();

    // 1 · A step below the Branch runs whichever way it goes; the editor says so.
    await d.step(1, 'Add a step after the approval');
    await page.goto(`/workflows/mine/${id}`);
    const skip = page.getByRole('button', { name: t('workflows.conversation.close') });
    if (await skip.isVisible().catch(() => false)) await skip.click();
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible();
    await d.click(page.getByRole('button', { name: t('workflows.stepEditor.addStep') }));
    await d.click(
      page.getByRole('button', { name: new RegExp(`^${t('workflows.simpleSteps.kinds.report')}`) })
    );
    const form = page.locator('#step-form-agent_step');
    await form
      .getByLabel(new RegExp(`^${t('workflows.simpleSteps.fields.report')}`))
      .fill('Write the final answer from the approved text.');
    const either = page.getByTestId('runs-either-agent_step');
    await expect(either).toBeVisible();
    await expect(page.getByTestId('simple-step-reads')).toContainText('Approve the answer');
    await either.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(either);
    await d.pause();
    await d.shot({
      slug: '01-runs-either-way',
      title: 'The editor says when a step runs',
      description:
        'The new step runs whichever way the Branch goes, also after a rejection. Run only for Yes changes that.'
    });

    // 2 · One click makes it run for Yes only.
    await d.step(2, 'Run it only after an approval');
    await d.click(
      either.getByRole('button', { name: t('workflows.stepEditor.branch.makeYes'), exact: true })
    );
    const only = page.getByTestId('runs-only-agent_step');
    await expect(only).toBeVisible();
    await expect(either).toHaveCount(0);
    await only.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(only);
    await d.pause();
    await d.shot({
      slug: '02-only-for-yes',
      title: 'Only after an approval',
      description: 'The step now says that it runs only when “Approved?” is Yes.'
    });

    // 3 · The test asks for what Start asks for.
    await d.step(3, 'Test it with a mail');
    await d.click(page.getByRole('button', { name: t('workflows.test.button'), exact: true }));
    // Beside the steps, or over them on a phone.
    const named = { name: t('workflows.test.title') };
    const panel = page
      .getByRole('complementary', named)
      .or(page.getByRole('dialog', named))
      .first();
    const mail = panel.getByLabel(/Text of the mail/);
    await expect(mail).toBeVisible();
    await d.type(mail, MAIL);
    await d.pause();
    await d.shot({
      slug: '03-test-inputs',
      title: 'The test asks for the inputs',
      description: 'Test shows the same fields as a real start, here the text of the mail.'
    });
    await d.click(panel.getByRole('button', { name: t('workflows.test.start') }));

    // 4 · The person changes the drafted text and approves it.
    await d.step(4, 'Change the text and approve it');
    const text = panel.getByLabel(t('workflows.checkpoint.draft'));
    await expect(text).toHaveValue(/E2E reply to:/, { timeout: 20_000 });
    await text.fill('');
    await d.type(text, CHANGED);
    await d.pause();
    await d.shot({
      slug: '04-change-and-approve',
      title: 'Change the draft, then approve',
      description: 'The test stops at the approval. The drafted answer can be changed here.'
    });
    await d.click(
      panel.getByRole('button', { name: t('workflows.checkpoint.approve'), exact: true })
    );

    // 5 · The last step got the changed text. The stub repeats what it was asked.
    await d.step(5, 'The last step uses the approved text');
    const result = panel.getByTestId('run-result');
    await expect(result).toContainText(CHANGED, { timeout: 20_000 });
    await result.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.point(result);
    await d.pause();
    await d.shot({
      slug: '05-result',
      title: 'The result is made from the approved text',
      description: 'The report step was given the text as it was approved, not the first draft.'
    });
  }
});

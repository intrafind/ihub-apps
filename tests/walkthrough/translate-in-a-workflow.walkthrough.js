// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { paragraph, presentation, run, shape } from '../../server/tests/helpers/pptxFixture.js';
import { defineWalkthrough } from './kit.js';

/**
 * An Agent step of a workflow works with a skill: an admin ticks it in the step
 * editor, a person starts the workflow with a PowerPoint file, and the run
 * hands back the file the step made. The model is the local stub of the
 * end-to-end stack; the translation job is the real one.
 */

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const DECK = 'City Library.pptx';
const TRANSLATED = 'City Library.de.pptx';
const SKILL = 'translate-document';
const WORKFLOW_ID = 'walkthrough-translate-deck';

const WORKFLOW = {
  schemaVersion: 2,
  id: WORKFLOW_ID,
  name: { en: 'Translate a presentation', de: 'Präsentation übersetzen' },
  description: {
    en: 'Upload a deck and get it back in German.',
    de: 'Lade eine Präsentation hoch und erhalte sie auf Deutsch.'
  },
  version: '1.0.0',
  enabled: true,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        deck: { type: 'files', required: true, label: { en: 'Presentation', de: 'Präsentation' } }
      }
    },
    {
      id: 'translate',
      kind: 'agent-step',
      model: 'e2e-stub-tools',
      skills: [SKILL],
      // The stub calls the tool this names; a real model decides it itself.
      instructions: `Translate it into German e2e-tool:translate_document:${JSON.stringify({
        filename: DECK,
        targetLanguage: 'de'
      })}`
    }
  ],
  results: { deck: 'steps.translate.output.files' }
};

const slide = text => [shape({ ph: 'title', paragraphs: [paragraph(run(text))] })];

defineWalkthrough({
  name: 'translate-in-a-workflow',
  title: 'Translate a presentation in a workflow',
  looks: ['de', 'phone', 'dark'],
  cleanup: async ({ request }) => {
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    await request.put('/api/admin/features', {
      data: { workflows: false, documentTranslation: false }
    });
  },
  journey: async ({ page, d, look, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const { request } = page;
    const features = { workflows: true, skills: true, documentTranslation: true };
    expect((await request.put('/api/admin/features', { data: features })).ok()).toBe(true);
    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const created = await request.post('/api/workflows', { data: WORKFLOW });
    expect(created.ok(), await created.text()).toBe(true);
    const text = key => t(`workflows.stepEditor.${key}`);

    // 1 · The skill of an Agent step.
    await page.goto('/admin/workflows/new/edit');
    await expect(page.getByTestId('step-list')).toBeVisible();
    await d.step(1, 'Tick the skill an Agent step works with');
    await d.click(page.getByRole('button', { name: text('addStep') }));
    await d.click(
      page
        .getByRole('button', { name: t('workflows.steps.kinds.agentStep') })
        .filter({ hasText: text('kindHelp.agentStep') })
    );
    const form = page.locator('#step-form-agent_step');
    const skills = form.getByTestId('step-skills');
    await d.click(skills.getByRole('button', { name: text('chooseSkills') }));
    await d.click(skills.getByRole('checkbox', { name: new RegExp(`^${SKILL}`) }));
    await skills.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '01-skill',
      title: 'An Agent step works with skills',
      description:
        'Choose skills in an Agent step lists the skills of the installation. With translate-document the step translates whole PowerPoint files.'
    });

    // 2 · A person starts the workflow with a deck.
    await d.step(2, 'Start the workflow with a presentation');
    await page.goto('/workflows');
    await d.click(page.getByText(WORKFLOW.name[look.language]).first());
    const dialog = page.getByRole('dialog');
    await dialog
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: DECK,
        mimeType: PPTX,
        buffer: await presentation([slide('Welcome'), slide('Thank you')])
      });
    await expect(dialog.getByText(DECK)).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-start',
      title: 'Start with a PowerPoint file',
      description: 'The start dialog takes the presentation as it is.'
    });
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));

    // 3 · The translated file is the result.
    await d.step(3, 'Download the translated file');
    const file = page.getByTestId('run-result-file').filter({ hasText: TRANSLATED });
    await expect(file).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '03-result',
      title: 'The run hands the file back',
      description:
        'The translated presentation is the result of the run. A click downloads it; the design is the one of the original.'
    });
    const [download] = await Promise.all([page.waitForEvent('download'), d.click(file)]);
    expect(download.suggestedFilename()).toBe(TRANSLATED);
  }
});

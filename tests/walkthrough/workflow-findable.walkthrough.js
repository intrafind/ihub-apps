// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Find a workflow and find its run again: Workflows sits in the sidebar, the
 * cards say what a workflow needs, a search and a star narrow the list, the
 * start dialog asks first for the inputs, and each run and each tab has an
 * address of its own. Back on a run returns to the tab it was opened from, and
 * the old address of a run leads to the new one.
 */

const BRIEF = {
  id: 'walkthrough-find-brief',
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
          label: { en: 'Topic', de: 'Thema' }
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

/** More workflows, so the page has a search and a list to look through. */
const OTHERS = [
  ['walkthrough-find-notes', 'Meeting notes', 'Besprechungsnotizen', 'Notes', 'Notizen'],
  ['walkthrough-find-faq', 'FAQ from documents', 'FAQ aus Dokumenten', 'Documents', 'Dokumente'],
  ['walkthrough-find-check', 'Contract check', 'Vertragsprüfung', 'Contract', 'Vertrag']
].map(([id, en, de, inputEn, inputDe]) => ({
  ...BRIEF,
  id,
  name: { en, de },
  description: {
    en: `${en} for your team.`,
    de: `${de} für Ihr Team.`
  },
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { text: { type: 'text', label: { en: inputEn, de: inputDe } } }
    },
    { ...BRIEF.steps[1], variables: { topic: 'input.text', audience: 'input.text' } }
  ]
}));

const ALL = [BRIEF, ...OTHERS];

defineWalkthrough({
  name: 'workflow-findable',
  title: 'Find a workflow and find its run again',
  looks: ['de', 'phone'],
  cleanup: async ({ request }) => {
    for (const workflow of ALL) {
      const removed = await request.delete(`/api/workflows/${workflow.id}`);
      if (removed.status() === 401) return;
    }
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (await request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    for (const workflow of ALL) {
      await request.delete(`/api/workflows/${workflow.id}`);
      expect((await request.post('/api/workflows', { data: workflow })).status(), 'save').toBe(201);
    }
    const de = look.language === 'de';
    const briefName = de ? BRIEF.name.de : BRIEF.name.en;

    // 1 · Workflows in the sidebar.
    await page.goto('/');
    // The home page settles first: a late redirect would close an open drawer.
    await page.waitForLoadState('networkidle');
    let entry;
    if (look.isMobile) {
      // On a phone the sidebar is a drawer behind the menu button.
      await d.click(page.getByRole('button', { name: t('sidebar.openMenu') }));
      entry = page
        .getByRole('dialog', { name: t('sidebar.navigation') })
        .getByTestId('sidebar-work');
    } else {
      entry = page
        .getByTestId('sidebar-work')
        .or(page.getByTestId('sidebar-work-rail'))
        .filter({ visible: true })
        .first();
    }
    await expect(entry).toBeVisible();
    await d.step(1, 'Workflows has its own place in the sidebar');
    await d.point(entry);
    await d.pause();
    await d.shot({
      slug: '01-sidebar',
      title: 'Workflows in the sidebar',
      description:
        'The sidebar has an entry for Workflows, under the apps. It is there whenever workflows are switched on.'
    });

    // 2 · The cards: what each workflow needs, the whole card starts it.
    await d.click(entry);
    await expect(page).toHaveURL(/\/workflows$/);
    const all = page.getByTestId('workflows-group-provided');
    const cardOf = name =>
      all
        .getByTestId('workflow-card')
        .filter({ has: page.getByRole('button', { name, exact: true }) });
    const card = cardOf(briefName);
    await expect(card).toBeVisible();
    await expect(
      card.getByText(
        t('workflows.card.needs', { inputs: de ? 'Thema, Zielgruppe' : 'Topic, Audience' })
      )
    ).toBeVisible();
    // The cards fit the screen: no card is wider than the page.
    const viewport = page.viewportSize();
    const box = await card.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    await d.step(2, 'Each card says what the workflow needs');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '02-cards',
      title: 'What each workflow needs',
      description:
        'Each card shows the name, what the workflow does and what it needs to start. Selecting the card starts the workflow; the star keeps it at the top.'
    });

    // The workflows iHub ships: short names, each of them once, with what they need.
    const titles = await all.getByTestId('app-card').locator('.app-card-name').allInnerTexts();
    expect(new Set(titles).size, 'no two cards have the same name').toBe(titles.length);
    const minutes = cardOf(de ? 'Besprechungsprotokoll' : 'Meeting minutes');
    await expect(minutes).toBeVisible();
    await expect(
      cardOf(de ? 'Kurzrecherche im Web' : 'Quick web research').getByTestId(
        'workflow-requirements'
      )
    ).toBeVisible();
    await minutes.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-shipped',
      title: 'The workflows iHub ships',
      description:
        'Short names, a colour per kind of work, and what a workflow uses: a card says so when web search or iFinder is not set up.'
    });

    // 3 · A favourite and the search.
    await d.click(card.getByRole('button', { name: t('pages.appsList.favorite') }));
    const favorites = page.getByTestId('workflows-group-favorites');
    await expect(favorites.getByTestId('workflow-card')).toHaveCount(1);
    await expect(
      favorites.getByRole('heading', { name: t('workflows.list.favorites') })
    ).toBeVisible();
    const search = page.getByTestId('workflows-search');
    await d.type(search, de ? 'vertrag' : 'contract');
    const matches = page.getByTestId('workflows-group-matches');
    await expect(matches.getByTestId('workflow-card')).toHaveCount(1);
    await expect(
      matches.getByRole('heading', { name: t('agentsAndWorkflows.matches', { count: 1 }) })
    ).toBeVisible();
    await d.step(3, 'Search, or keep a workflow at the top with the star');
    await d.point(search);
    await d.pause();
    await d.shot({
      slug: '04-search',
      title: 'Search the workflows',
      description:
        'The search finds workflows by their name and description. A workflow with a star stays under Favorites at the top of the list.'
    });
    await search.fill('');

    // 4 · The start dialog asks for the inputs first.
    await d.click(
      favorites.getByTestId('workflow-card').getByRole('button', { name: briefName, exact: true })
    );
    const dialog = page.getByRole('dialog', { name: briefName });
    await expect(dialog).toBeVisible();
    await d.type(dialog.getByLabel(de ? 'Thema' : 'Topic'), de ? 'Flüsse' : 'Rivers');
    await d.step(4, 'The start dialog asks for what the workflow needs');
    await d.pause();
    await d.shot({
      slug: '05-start-dialog',
      title: 'The inputs come first',
      description:
        'The start dialog shows the name of the workflow and asks for its inputs first. What the workflow does and its steps follow below.'
    });

    // 5 · The run has its own address; Back returns to the tab.
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/?#]+$/);
    const runPath = new URL(page.url()).pathname;
    await expect(
      page
        .locator('header')
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 15_000 });
    const back = page.getByRole('link', { name: t('workflows.backToWorkflows') });
    await d.step(5, 'Each run has its own address');
    await d.point(back);
    await d.pause();
    await d.shot({
      slug: '06-run-address',
      title: 'A run you can link to',
      description:
        'The run opens at an address of its own, which you can bookmark or send. Back to Workflows returns to the list you came from.'
    });

    // 6 · Back on the list, the workflow is under Recently used.
    await d.click(back);
    await expect(page).toHaveURL(/\/workflows$/);
    // A favourite is not repeated under Recently used: take the star away.
    await d.click(
      page
        .getByTestId('workflows-group-favorites')
        .getByRole('button', { name: t('pages.appsList.unfavorite') })
    );
    const recent = page.getByTestId('workflows-group-recent');
    await expect(recent.getByRole('button', { name: briefName, exact: true })).toBeVisible();
    await d.step(6, 'The workflows you used last are at the top');
    await d.point(recent);
    await d.pause();
    await d.shot({
      slug: '07-recently-used',
      title: 'Recently used',
      description:
        'Workflows you started lately are listed under Recently used, above the other sections.'
    });

    // 7 · The runs tab has an address too, and Back returns to it.
    await d.click(page.getByRole('link', { name: t('agentsAndWorkflows.tabs.runs') }));
    await expect(page).toHaveURL(/\/workflows\/runs$/);
    // Each run is a row whose name links to it.
    await d.click(page.getByTestId('my-run-row').first().getByRole('link').first());
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/?#]+$/);
    await d.click(page.getByRole('link', { name: t('workflows.backToWorkflows') }));
    await expect(page).toHaveURL(/\/workflows\/runs$/);
    await expect(
      page.getByRole('link', { name: t('agentsAndWorkflows.tabs.runs') })
    ).toHaveAttribute('aria-current', 'page');
    await d.step(7, 'Back returns to the list you came from');
    await d.pause();
    await d.shot({
      slug: '08-back-to-runs',
      title: 'Back to your runs',
      description:
        'Workflow runs has its own address as well. A run opened from there leads back to it, not to the first tab.'
    });

    // 8 · The old address of a run leads to the new one.
    const executionId = runPath.split('/').pop();
    await page.goto(`/workflows/executions/${executionId}`);
    await expect(page).toHaveURL(new RegExp(`/workflows/runs/${executionId}$`));
  }
});

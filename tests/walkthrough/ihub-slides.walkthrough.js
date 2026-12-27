// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { putCompanyTemplate } from './companySlideTemplate.js';

/**
 * iHub Slides: a presentation the assistant made opens in the chat's file
 * viewer as slides, drawn in the browser from the same slide plan as the
 * PowerPoint file, and can be presented on the whole screen.
 *
 * The deck is built on a company template made here from iHub's built-in one,
 * with a logo, a band and a dark title slide, so the slides show its look.
 *
 * The model is the e2e stub: the question carries the `create_pptx` call it
 * makes (`e2e-tool:create_pptx:{…}`). The journey creates an app with the
 * `pptx` skill, with the preview feature Agent Skills on, and removes the app
 * and its chats and switches the feature off afterwards.
 */

const APP_ID = 'wt-ihub-slides';
const TEMPLATE_ID = 'wt-ihub-slides-acme';

const APP = {
  id: APP_ID,
  order: 1,
  name: { en: 'Presentations', de: 'Präsentationen' },
  description: { en: 'Makes slide decks.', de: 'Erstellt Foliensätze.' },
  color: '#0F766E',
  icon: 'presentation-chart-bar',
  system: { en: 'You make presentations.', de: 'Du erstellst Präsentationen.' },
  preferredModel: 'e2e-stub-tools',
  skills: ['pptx'],
  skillSettings: { enabled: true },
  sendChatHistory: true,
  enabled: true
};

const DECK = {
  filename: 'quarterly-review',
  title: 'Quarterly review',
  language: 'en-US',
  template: TEMPLATE_ID,
  slides: [
    {
      layout: 'title',
      title: 'Q3 review: growth on plan',
      subtitle: 'Leadership meeting · October'
    },
    {
      title: 'Revenue grew 18 % on new customers',
      slots: { kicker: 'RESULTS' },
      metrics: [
        { value: '+18 %', label: 'Revenue', note: 'plan +11 %' },
        { value: '42', label: 'New customers' },
        { value: '96 %', label: 'Retention' }
      ],
      text: '- Two new markets opened\n- Churn at its lowest in two years',
      chart: {
        type: 'column',
        highlight: 'Q3',
        categories: ['Q1', 'Q2', 'Q3'],
        series: [{ name: 'Revenue 2026 (EUR million)', values: [1.2, 1.35, 1.48] }]
      },
      notes: 'Start with the retention number.'
    },
    {
      title: 'Three priorities for Q4',
      cards: [
        {
          number: '01',
          title: 'Expand in Austria',
          text: 'Open the Vienna office.',
          icon: 'building-office-2'
        },
        {
          number: '02',
          title: 'Ship self-service',
          text: 'Let customers onboard alone.',
          icon: 'rocket-launch',
          tone: 'accent'
        },
        { number: '03', title: 'Hire support', text: 'Four people by December.', icon: 'users' }
      ],
      callout: { title: 'Budget approved', text: 'All three are funded.', tone: 'dark' }
    },
    {
      title: 'Self-service moves simple requests away from support',
      slots: { kicker: 'HOW IT WORKS' },
      rows: [
        {
          steps: [
            { title: 'Ask', text: 'The customer describes the request.', icon: 'chat-bubble-left' },
            { title: 'Solve', text: 'The guide answers simple cases.', icon: 'light-bulb' },
            { title: 'Hand over', text: 'Support gets the rest with its history.', icon: 'users' }
          ]
        },
        {
          cards: [
            {
              title: 'Customers',
              text: 'Get an answer at any hour and see the state of each request.',
              icon: 'user-group',
              tone: 'blue'
            },
            {
              title: 'Support',
              text: 'Has time for the hard cases and no longer types the same reply.',
              icon: 'lifebuoy',
              tone: 'green'
            },
            {
              title: 'Product',
              text: 'Sees which questions come up most and fixes their cause.',
              icon: 'wrench-screwdriver',
              tone: 'orange'
            }
          ]
        },
        {
          callout: {
            title: 'Next step',
            text: 'Start with the ten most frequent questions in October.',
            tone: 'dark'
          }
        }
      ]
    }
  ]
};

const QUESTIONS = {
  en: `Make the quarterly review deck e2e-tool:create_pptx:${JSON.stringify(DECK)}`,
  de: `Erstelle die Quartalspräsentation e2e-tool:create_pptx:${JSON.stringify(DECK)}`
};

defineWalkthrough({
  name: 'ihub-slides',
  title: 'iHub Slides: look through and present a generated presentation in the browser',
  looks: ['de'],
  cleanup: async ({ request }) => {
    // Skills are a preview feature, off on a fresh install.
    await request.put('/api/admin/features', { data: { skills: false } });
    const listed = await request.get('/api/chats');
    if (listed.ok()) {
      const { items = [] } = await listed.json();
      for (const chat of items.filter(c => c.appId === APP_ID)) {
        await request.delete(`/api/chats/${chat.id}`);
      }
    }
    const template = await request.delete(`/api/admin/document-templates/${TEMPLATE_ID}`);
    if (!template.ok() && template.status() !== 404) {
      throw new Error(`Deleting the template failed: HTTP ${template.status()}`);
    }
    const deleted = await request.delete(`/api/admin/apps/${APP_ID}`);
    if (!deleted.ok() && deleted.status() !== 404) {
      throw new Error(`Deleting the app failed: HTTP ${deleted.status()}`);
    }
  },
  journey: async ({ page, d, t, look }) => {
    const skills = await page.request.put('/api/admin/features', { data: { skills: true } });
    expect(skills.ok()).toBe(true);
    await putCompanyTemplate(page.request, TEMPLATE_ID);
    await page.request.delete(`/api/admin/apps/${APP_ID}`);
    const created = await page.request.post('/api/admin/apps', { data: APP });
    expect(created.status()).toBe(201);

    // 1 · Ask for a deck: the answer carries the PowerPoint file.
    await page.goto(`/apps/${APP_ID}`);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeEditable({ timeout: 20_000 });
    await d.step(1, 'Ask for a presentation');
    const question = QUESTIONS[look.language] || QUESTIONS.en;
    // The chat page settles after it loads (the language, a restored draft) and may clear
    // the field once: fill until the text holds.
    await page.waitForLoadState('networkidle');
    await expect(async () => {
      await input.fill(question);
      await page.waitForTimeout(700);
      await expect(input).toHaveValue(question, { timeout: 100 });
    }).toPass({ timeout: 20_000 });
    await d.click(page.getByRole('button', { name: t('common.send'), exact: true }));
    const file = page
      .locator('[data-testid="generated-file-open"]:visible', { hasText: 'quarterly-review' })
      .last();
    await expect(file).toBeVisible({ timeout: 60_000 });
    await d.point(file);
    await d.pause();
    await d.shot({
      slug: '01-deck-made',
      title: 'The presentation in the answer',
      description: 'The assistant made a PowerPoint file; its card now opens it.'
    });

    // 2 · Open it: the slides, drawn in the browser in the template's look.
    await d.step(2, 'Open the slides');
    await d.click(file);
    const deck = page.getByTestId('slide-deck');
    await expect(deck).toBeVisible({ timeout: 30_000 });
    await expect(deck.getByText('Revenue grew 18 % on new customers')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-slides',
      title: 'The slides in the file viewer',
      description:
        'The viewer shows every slide of the deck as the PowerPoint file has it, in the look of the company template (dark title slide, logo, band): titles, KPI cards, the chart, the cards with icons, with a Present button.'
    });

    // 3 · Speaker notes under the slides.
    await d.step(3, 'Show the speaker notes');
    await d.click(deck.getByLabel(t('slides.showNotes')));
    const note = deck.getByText('Start with the retention number.');
    await expect(note).toBeVisible();
    await note.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-notes',
      title: 'Speaker notes under each slide',
      description: 'The notes the assistant wrote for a slide are shown below it.'
    });

    // 4 · Present: one slide over the whole screen, stepped with the arrow keys.
    await d.step(4, 'Present');
    await d.click(deck.getByRole('button', { name: t('slides.present'), exact: true }));
    const presenter = page.getByTestId('slide-presenter');
    await expect(presenter).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(presenter.getByText('4 / 4')).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-present',
      title: 'Presenting',
      description:
        'Present shows one slide at a time on the whole screen, here one with rows of steps, coloured cards and a banner; the arrow keys, the space bar or a click step through it, Escape ends.'
    });
    await page.keyboard.press('Escape');
    await expect(presenter).toBeHidden();
  }
});

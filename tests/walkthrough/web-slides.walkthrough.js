// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { putCompanyTemplate } from './companySlideTemplate.js';

/**
 * Web slides: the assistant makes a presentation without a PowerPoint file, the user presents it
 * step by step, has it changed by asking, and takes it along as a web page or as PowerPoint.
 *
 * The model is the e2e stub: each question carries the call it makes
 * (`e2e-tool:create_web_slides:{…}`). The journey creates an app with the `web-slides` skill and
 * a company template, with the preview feature Agent Skills on, and removes all of it afterwards.
 */

const APP_ID = 'wt-web-slides';
const TEMPLATE_ID = 'wt-web-slides-acme';

const APP = {
  id: APP_ID,
  order: 1,
  name: { en: 'Web slides', de: 'Web-Folien' },
  description: { en: 'Makes slides for the browser.', de: 'Erstellt Folien für den Browser.' },
  color: '#6D28D9',
  icon: 'presentation-chart-bar',
  system: { en: 'You make presentations.', de: 'Du erstellst Präsentationen.' },
  preferredModel: 'e2e-stub-tools',
  skills: ['web-slides'],
  skillSettings: { enabled: true },
  sendChatHistory: true,
  enabled: true
};

const DECK = {
  filename: 'city-library-2027',
  title: 'City Library 2027',
  language: 'en-US',
  template: TEMPLATE_ID,
  transition: 'slide',
  slides: [
    { layout: 'title', title: 'City Library 2027', subtitle: 'Plan for the evening hours' },
    {
      title: 'Visits grew for the third year in a row',
      slots: { kicker: 'WHERE WE STAND' },
      text: 'Seats and hours stayed the same.',
      rows: [
        {
          metrics: [
            { value: '412,000', label: 'Visits in 2026', note: '+ 9 % on 2025', tone: 'blue' },
            { value: '96 %', label: 'Seats taken at 4 pm', note: 'was 81 %', tone: 'red' },
            { value: '54 h', label: 'Open per week', note: 'unchanged', tone: 'purple' }
          ]
        },
        {
          columns: [
            {
              width: 3,
              chart: {
                type: 'column',
                title: 'Visits per year (thousand)',
                categories: ['2024', '2025', '2026'],
                series: [{ name: 'Visits', values: [340, 378, 412] }],
                highlight: '2026'
              }
            },
            {
              width: 2,
              cards: [
                {
                  icon: 'users',
                  title: 'Students stay longer',
                  text: '95 minutes on average.',
                  tone: 'blue'
                },
                {
                  icon: 'clock',
                  title: 'Evenings are missing',
                  text: 'One in three asks for hours after 7 pm.',
                  tone: 'red'
                }
              ]
            }
          ]
        }
      ],
      notes: 'Start with the seats at 4 pm.'
    },
    {
      title: 'Three steps open the library in the evening',
      slots: { kicker: 'THE PLAN' },
      text: 'We test with one branch before we decide for all.',
      reveal: true,
      steps: [
        { title: 'Ask', text: 'Survey the visitors of all branches.', icon: 'chat-bubble-left' },
        { title: 'Try', text: 'Keep one branch open until 10 pm.', icon: 'light-bulb' },
        { title: 'Decide', text: 'Compare visits and cost after summer.', icon: 'scale' }
      ],
      callout: { label: 'So what', title: 'The council decides in October.', tone: 'dark' }
    }
  ]
};

const EDIT = {
  filename: 'city-library-2027.slides',
  changes: [
    {
      op: 'update',
      slide: 3,
      set: {
        title: 'Two steps open the library in the evening',
        steps: [
          { title: 'Try', text: 'Keep one branch open until 10 pm.', icon: 'light-bulb' },
          { title: 'Decide', text: 'Compare visits and cost after summer.', icon: 'scale' }
        ]
      }
    }
  ]
};

const QUESTIONS = {
  en: {
    make: `Make web slides about the evening hours e2e-tool:create_web_slides:${JSON.stringify(DECK)}`,
    edit: `Drop the survey from the plan e2e-tool:edit_web_slides:${JSON.stringify(EDIT)}`
  },
  de: {
    make: `Erstelle Web-Folien zu den Abendstunden e2e-tool:create_web_slides:${JSON.stringify(DECK)}`,
    edit: `Nimm die Umfrage aus dem Plan e2e-tool:edit_web_slides:${JSON.stringify(EDIT)}`
  }
};

defineWalkthrough({
  name: 'web-slides',
  title: 'Web slides: a presentation in the browser, without a PowerPoint file',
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
    for (const url of [
      `/api/admin/document-templates/${TEMPLATE_ID}`,
      `/api/admin/apps/${APP_ID}`
    ]) {
      const deleted = await request.delete(url);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting ${url} failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, t, look }) => {
    const skills = await page.request.put('/api/admin/features', { data: { skills: true } });
    expect(skills.ok()).toBe(true);
    await putCompanyTemplate(page.request, TEMPLATE_ID);
    await page.request.delete(`/api/admin/apps/${APP_ID}`);
    const created = await page.request.post('/api/admin/apps', { data: APP });
    expect(created.status()).toBe(201);

    const questions = QUESTIONS[look.language] || QUESTIONS.en;
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    const send = page.getByRole('button', { name: t('common.send'), exact: true });
    const ask = async question => {
      // The chat page settles after it loads and may clear the field once: fill until it holds.
      await expect(async () => {
        await input.fill(question);
        await page.waitForTimeout(700);
        await expect(input).toHaveValue(question, { timeout: 100 });
      }).toPass({ timeout: 20_000 });
      await d.click(send);
    };
    const cards = page.locator('[data-testid="generated-file-open"]:visible', {
      hasText: 'city-library-2027'
    });

    // 1 · Ask for web slides and open them.
    await page.goto(`/apps/${APP_ID}`);
    await expect(input).toBeEditable({ timeout: 20_000 });
    await page.waitForLoadState('networkidle');
    await d.step(1, 'Ask for web slides');
    await ask(questions.make);
    await expect(cards.last()).toBeVisible({ timeout: 60_000 });
    await d.click(cards.last());
    const deck = page.getByTestId('slide-deck');
    await expect(deck.getByText('Visits grew for the third year in a row')).toBeVisible({
      timeout: 30_000
    });
    await d.pause();
    await d.shot({
      slug: '01-deck',
      title: 'Web slides in the chat',
      description:
        'The assistant made the slides without a PowerPoint file. They open beside the chat in the look of the company template.'
    });

    // 2 · Present: the parts of the plan appear one after another.
    await d.step(2, 'Present step by step');
    await d.click(deck.getByRole('button', { name: t('slides.present'), exact: true }));
    const presenter = page.getByTestId('slide-presenter');
    await expect(presenter).toBeVisible();
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('ArrowRight');
      await d.pause();
    }
    await expect(presenter.getByText('3 / 3')).toBeVisible();
    await expect(presenter.locator('[data-part-hidden]')).toHaveCount(3);
    await d.shot({
      slug: '02-present',
      title: 'Presenting step by step',
      description:
        'Two of the three steps are shown; the next click or arrow key brings the third, then the conclusion.'
    });
    await page.keyboard.press('Escape');
    await expect(presenter).toBeHidden();

    // 3 · Change the deck by asking.
    await d.step(3, 'Have the slides changed');
    await ask(questions.edit);
    await expect(cards).toHaveCount(2, { timeout: 60_000 });
    await d.click(cards.last());
    const changed = deck.getByText('Two steps open the library in the evening');
    await expect(changed).toBeVisible({ timeout: 30_000 });
    await deck.getByText('The council decides in October.').scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '03-changed',
      title: 'Changed by asking',
      description: 'The assistant changed one slide of the deck and left the others as they were.'
    });

    // 4 · Take it along: PowerPoint from the menu, a web page from Download.
    await d.step(4, 'Download as PowerPoint or web page');
    await d.click(page.getByTestId('pane-more'));
    const pptxItem = page.getByTestId('artifact-viewer-download-pptx');
    await expect(pptxItem).toBeVisible();
    await d.point(pptxItem);
    await d.pause();
    await d.shot({
      slug: '04-download',
      title: 'Download as PowerPoint',
      description: 'The menu of the viewer builds a PowerPoint file from the web slides.'
    });
    const pptx = page.waitForEvent('download');
    await d.click(pptxItem);
    expect((await pptx).suggestedFilename()).toBe('city-library-2027.pptx');
    const saved = page.waitForEvent('download');
    await d.click(page.getByTestId('artifact-viewer-download'));
    const webPage = await saved;
    expect(webPage.suggestedFilename()).toBe('city-library-2027.html');

    // 5 · The web page presents itself, without iHub.
    await d.step(5, 'Open the web page');
    const file = path.join(path.dirname(await webPage.path()), 'city-library-2027.html');
    await webPage.saveAs(file);
    await page.goto(pathToFileURL(file).href);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#place')).toHaveText('2 / 3');
    await d.pause();
    await d.shot({
      slug: '05-web-page',
      title: 'The deck as a web page of its own',
      description: 'The downloaded file presents the slides in any browser, also offline.'
    });
  }
});

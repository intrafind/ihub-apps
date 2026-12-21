// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Own sample texts for guardrail evaluation (#4433, slice 4): an admin
 * writes texts like the ones their users send, marks what a guardrail should
 * find, evaluates a guardrail on them, and sees how to upload a file instead.
 *
 * The guardrail is created through the admin API, so the journey does not
 * depend on the shipped guardrails' state.
 */

const GUARDRAIL_ID = 'walkthrough-own-texts';

const guardrail = {
  id: GUARDRAIL_ID,
  name: { en: 'Contact and bank details', de: 'Kontakt- und Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['email', 'phone', 'iban'] }],
  action: 'observe',
  message: {
    en: 'Contact and bank details should not be sent to an AI model.',
    de: 'Kontakt- und Bankdaten sollten nicht an ein KI-Modell gesendet werden.'
  },
  appliesTo: { platform: true }
};

const TEXTS = {
  en: {
    name: 'Support tickets',
    first: 'Please refund the order to DE89 3704 0044 0532 0130 00, thanks, Maria Lopez.',
    iban: 'DE89 3704 0044 0532 0130 00',
    person: 'Maria Lopez',
    second: 'You can reach me at maria.lopez@example.org until Friday.',
    email: 'maria.lopez@example.org'
  },
  de: {
    name: 'Support-Tickets',
    first: 'Bitte erstatten Sie den Betrag auf DE89 3704 0044 0532 0130 00, danke, Maria Lopez.',
    iban: 'DE89 3704 0044 0532 0130 00',
    person: 'Maria Lopez',
    second: 'Sie erreichen mich bis Freitag unter maria.lopez@example.org.',
    email: 'maria.lopez@example.org'
  }
};

async function putGuardrail(request) {
  const existing = await request.get(`/api/admin/guardrails/${GUARDRAIL_ID}`);
  const response = existing.ok()
    ? await request.put(`/api/admin/guardrails/${GUARDRAIL_ID}`, { data: guardrail })
    : await request.post('/api/admin/guardrails', { data: guardrail });
  if (!response.ok()) throw new Error(`Saving the guardrail failed: HTTP ${response.status()}`);
}

/** Select a passage of a text area, as a mouse drag over it would. */
async function selectPassage(area, passage) {
  await area.evaluate((element, value) => {
    const start = element.value.indexOf(value);
    element.focus();
    element.setSelectionRange(start, start + value.length);
    element.dispatchEvent(new Event('select', { bubbles: true }));
  }, passage);
}

defineWalkthrough({
  name: 'guardrail-eval-own-texts',
  title: 'An admin measures a guardrail on their own sample texts',
  looks: ['dark', 'de'],
  cleanup: async ({ request }) => {
    const runs = await request.get('/api/admin/guardrail-eval/runs');
    if (runs.ok()) {
      const { items } = await runs.json();
      for (const run of items) await request.delete(`/api/admin/guardrail-eval/runs/${run.id}`);
    }
    const sets = await request.get('/api/admin/guardrail-eval/sets');
    if (sets.ok()) {
      const { items } = await sets.json();
      for (const set of items.filter(item => !item.shipped)) {
        await request.delete(`/api/admin/guardrail-eval/sets/${set.id}`);
      }
    }
    const removed = await request.delete(`/api/admin/guardrails/${GUARDRAIL_ID}`);
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`Deleting the guardrail failed: HTTP ${removed.status()}`);
    }
  },
  journey: async ({ page, d, look, t }) => {
    await putGuardrail(page.request);
    const texts = TEXTS[look.language] || TEXTS.en;

    // 1 · Write a text and mark what it holds.
    await page.goto('/admin/guardrails/evaluation');
    await d.step(1, 'Write sample texts');
    await d.click(page.getByRole('link', { name: t('admin.guardrails.evaluation.newSet') }));
    const editor = page.getByTestId('admin-guardrail-eval-set');
    await expect(editor).toBeVisible();
    await d.type(
      editor.getByLabel(t('admin.guardrails.evaluation.setNameLabel'), { exact: true }),
      texts.name
    );
    const first = editor.getByRole('textbox', {
      name: t('admin.guardrails.evaluation.editor.textLabel', { number: 1 })
    });
    await first.fill(texts.first);
    const kind = editor
      .getByRole('combobox', { name: t('admin.guardrails.evaluation.editor.kindLabel') })
      .first();
    await selectPassage(first, texts.iban);
    await kind.selectOption('iban');
    await d.click(editor.getByRole('button', { name: new RegExp(texts.iban.slice(0, 10)) }));
    await selectPassage(first, texts.person);
    await kind.selectOption('name');
    await d.click(editor.getByRole('button', { name: new RegExp(texts.person) }));
    await d.point(editor.getByTestId('eval-set-marks').first());
    await d.pause();
    await d.shot({
      slug: '01-mark',
      title: 'Mark what a guardrail should find',
      description:
        'Paste a text like the ones your users send, select a passage and say what it is. The list under the text names every marked passage, so nothing depends on colour.'
    });

    // 2 · A second text, then save.
    await d.step(2, 'Add a text and save');
    await d.click(
      editor.getByRole('button', { name: t('admin.guardrails.evaluation.editor.addText') })
    );
    const second = editor.getByRole('textbox', {
      name: t('admin.guardrails.evaluation.editor.textLabel', { number: 2 })
    });
    await second.fill(texts.second);
    await selectPassage(second, texts.email);
    await editor
      .getByRole('combobox', { name: t('admin.guardrails.evaluation.editor.kindLabel') })
      .nth(1)
      .selectOption('email');
    await d.click(editor.getByRole('button', { name: new RegExp(texts.email) }));
    await d.click(
      editor.getByRole('button', { name: t('admin.guardrails.evaluation.editor.create') })
    );
    const evaluate = editor.getByRole('link', {
      name: t('admin.guardrails.evaluation.editor.evaluate')
    });
    await expect(evaluate).toBeVisible();
    await d.point(evaluate);
    await d.pause();
    await d.shot({
      slug: '02-saved',
      title: 'Saved and ready to evaluate',
      description:
        'The texts are stored encrypted. Edit them later from the list; a mark follows its passage when the text changes.'
    });

    // 3 · Evaluate the guardrail on them.
    await d.step(3, 'Evaluate a guardrail on them');
    await d.click(evaluate);
    const form = page.getByRole('region', { name: t('admin.guardrails.evaluation.newRun') });
    await expect(form.getByRole('radio', { name: new RegExp(texts.name) })).toBeChecked();
    await form.getByRole('checkbox', { name: new RegExp(guardrail.name[look.language]) }).check();
    await d.click(form.getByRole('button', { name: t('admin.guardrails.evaluation.start') }));
    const table = page.getByTestId(`eval-result-guardrail:${GUARDRAIL_ID}`);
    await expect(table).toBeVisible({ timeout: 15000 });
    await d.point(table);
    await d.pause();
    await d.shot({
      slug: '03-result',
      title: 'The result on your own texts',
      description:
        'The IBAN and the e-mail address are found. Names say "Not covered": patterns cannot find them, an entity model can.'
    });

    // 4 · Or upload a file.
    await d.step(4, 'Or upload a file');
    await page.goto('/admin/guardrails/evaluation');
    await d.click(page.getByRole('button', { name: t('admin.guardrails.evaluation.uploadSet') }));
    const dialog = page.getByTestId('eval-upload');
    await expect(dialog).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-upload',
      title: 'Upload a JSONL or CSV file',
      description:
        'A JSONL file with one text per line, or a CSV file with the columns id, text, kind and value. A file with problems is refused with a list of the lines and fields; its texts never come back.'
    });
    await page.keyboard.press('Escape');
  }
});

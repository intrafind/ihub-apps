// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin says whose content a connected system holds: Admin → Integrations →
 * draw.io → Content of this system. Runs nobody watches trust the content of a
 * company system; after content from outside they ask before they change
 * another system. The cleanup takes the setting back.
 */

const APPROVAL = '/api/admin/integrations/installed/drawio/approval';

defineWalkthrough({
  name: 'integration-content-trust',
  title: 'Trust the content of a connected system',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.put(APPROVAL, { data: { approval: null } });
    if (!response.ok()) throw new Error(`Resetting draw.io failed: HTTP ${response.status()}`);
  },
  journey: async ({ page, d, t }) => {
    // 1 · The setting stands beside the approval of the integration's actions.
    await page.goto('/admin/integrations/drawio');
    const content = page.getByLabel(t('admin.toolApproval.content'));
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(content).toBeVisible({ timeout: 20_000 });
    await content.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'Whose content is it?');
    await d.point(content);
    await d.shot({
      slug: '01-default',
      title: 'Content of this system',
      description:
        'Each integration says whether its content is trusted. A remote server counts as outside until an admin decides otherwise.'
    });

    // 2 · Trust it and save.
    await d.step(2, 'Trust a system only your people write in');
    await content.selectOption('company');
    await d.pause();
    await d.shot({
      slug: '02-trusted',
      title: 'Trusted company content',
      description: 'The admin trusts the system. The save bar shows the unsaved change.'
    });
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const body = await (
          await page.request.get('/api/admin/integrations/installed/drawio')
        ).json();
        return body.instance?.approval?.content;
      })
      .toBe('company');
  }
});

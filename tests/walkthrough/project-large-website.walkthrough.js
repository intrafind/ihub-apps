// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import http from 'node:http';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A large website in a project: the site search says how large the website is
 * (from its sitemap), "Find more" goes on where it stopped, and an admin raises
 * the pages per search and the items per project.
 *
 * The website is a small server this journey starts: 1,340 pages in chapters,
 * with a sitemap. Its host is on `ssrf.allowedHosts` for the journey, as a
 * company-internal website would be; the cleanup takes it off again.
 */

const HOST = 'localhost';
const PROJECT = 'Handbook';
const CHAPTERS = 20;
const PAGES = 1340;

/** The addresses of the handbook: the start page, its chapters, the rest below them. */
const ADDRESSES = (() => {
  const chapters = Array.from({ length: CHAPTERS }, (_, n) => `/handbook/chapter-${n + 1}/`);
  const articles = Array.from(
    { length: PAGES - 1 - CHAPTERS },
    (_, n) => `${chapters[n % CHAPTERS]}article-${Math.floor(n / CHAPTERS) + 1}`
  );
  return { start: '/handbook/', chapters, articles };
})();

function titleOf(address) {
  const [, chapter, article] = address.match(/chapter-(\d+)\/(?:article-(\d+))?$/) || [];
  if (!chapter) return 'Company handbook';
  return article ? `Chapter ${chapter}, article ${article}` : `Chapter ${chapter}`;
}

async function startWebsite() {
  const { start, chapters, articles } = ADDRESSES;
  const all = new Set([start, ...chapters, ...articles]);
  const server = http.createServer((req, res) => {
    const base = `http://${req.headers.host}`;
    const send = (type, body, status = 200) => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(body);
    };
    if (req.url === '/robots.txt') return send('text/plain', `Sitemap: ${base}/sitemap.xml`);
    if (req.url === '/sitemap.xml') {
      const urls = [...all].map(address => `<url><loc>${base}${address}</loc></url>`).join('');
      return send('application/xml', `<urlset>${urls}</urlset>`);
    }
    if (!all.has(req.url)) return send('text/plain', 'not found', 404);
    const links = req.url === start ? chapters : articles.filter(a => a.startsWith(req.url));
    const title = titleOf(req.url);
    return send(
      'text/html; charset=utf-8',
      `<!doctype html><title>${title}</title><main><h1>${title}</h1><p>The rules of ${title}.</p>${links
        .filter(link => link !== req.url)
        .map(link => `<a href="${link}">${titleOf(link)}</a>`)
        .join(' ')}</main>`
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://${HOST}:${server.address().port}${start}` };
}

async function setAllowedHosts(request, change) {
  const read = await request.get('/api/admin/ssrf/config');
  // Not signed in: the play stopped before the sign-in, so it changed nothing.
  if (read.status() === 401) return;
  const { allowedHosts = [] } = await read.json();
  const saved = await request.put('/api/admin/ssrf/config', {
    data: { allowedHosts: change(allowedHosts) }
  });
  if (!saved.ok()) throw new Error(`Saving the allowed hosts failed: HTTP ${saved.status()}`);
}

/** Switch on personal projects when they are off; the cleanup switches them off again. */
let switchedOn = false;
async function switchOnProjects(request) {
  const read = await request.get('/api/admin/features');
  expect(read.ok(), 'read the feature switches').toBe(true);
  const { items } = await read.json();
  if (items.find(feature => feature.id === 'userProjects')?.enabled) return;
  const saved = await request.put('/api/admin/features', { data: { userProjects: true } });
  expect(saved.ok(), 'switch on personal projects').toBe(true);
  switchedOn = true;
}

defineWalkthrough({
  name: 'project-large-website',
  title: 'Add a large website to a project',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    await setAllowedHosts(request, hosts => hosts.filter(host => host !== HOST));
    const list = await request.get('/api/projects');
    if (!list.ok()) return;
    for (const project of (await list.json()).items || []) {
      if (project.name === PROJECT) await request.delete(`/api/projects/${project.id}`);
    }
    await request.put('/api/admin/projects/_settings', {
      data: { limits: { maxFiles: 100, maxCrawlPages: 200 } }
    });
    if (switchedOn) await request.put('/api/admin/features', { data: { userProjects: false } });
    switchedOn = false;
  },
  journey: async ({ page, d, t }) => {
    const website = await startWebsite();
    try {
      await setAllowedHosts(page.request, hosts => [...new Set([...hosts, HOST])]);
      await switchOnProjects(page.request);
      const created = await page.request.post('/api/projects', { data: { name: PROJECT } });
      expect(created.ok(), 'create the project').toBe(true);
      const { id } = await created.json();

      // 1 · The admin raises the two limits.
      await page.goto('/admin/projects');
      await d.step(1, 'Raise the limits in the project settings');
      await d.click(page.getByText(t('admin.projects.settings.title'), { exact: true }));
      const items = page.getByLabel(t('admin.projects.limits.maxFiles'), { exact: true });
      const pages = page.getByLabel(t('admin.projects.limits.maxCrawlPages'), { exact: true });
      await d.type(items, '1000');
      await d.type(pages, '1000');
      await items.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await d.pause();
      await d.shot({
        slug: '01-limits',
        title: 'The limits of projects',
        description:
          'Items per project goes up to 1,000, documents from iFinder at most 200 of them. The new field "Pages per website search" sets how many pages one search may list.'
      });
      await d.click(
        page
          .getByRole('region', { name: t('admin.ui.saveBar.label') })
          .getByRole('button', { name: t('admin.ui.save'), exact: true })
      );
      await expect(
        page.getByText(t('admin.projects.sharing.saved'), { exact: true })
      ).toBeVisible();

      // 2 · A user searches the website for its pages.
      await page.goto(`/projects/${id}`);
      await d.step(2, 'Search the website for its pages');
      await d.click(
        page.getByRole('button', { name: t('projects.items.add'), exact: true }).first()
      );
      const dialog = page.getByRole('dialog');
      await d.click(dialog.locator('[role="tab"][data-tab-id="url"]'));
      await d.type(dialog.locator('#project-item-url'), website.url);
      await d.click(dialog.getByRole('button', { name: t('projects.addItem.crawlTitle') }));
      await d.click(dialog.getByRole('button', { name: t('projects.addItem.crawl'), exact: true }));
      const more = dialog.getByRole('button', {
        name: t('projects.addItem.crawlMore'),
        exact: true
      });
      await expect(more).toBeVisible({ timeout: 40_000 });
      await expect(dialog.getByText(/1[.,]340/)).toBeVisible();
      await more.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await d.point(more);
      await d.pause();
      await d.shot({
        slug: '02-size',
        title: 'How large the website is',
        description:
          'The search listed the 50 pages asked for and says how many the website has: about 1,340, from its sitemap. Find more is next to it.'
      });

      // 3 · Go on where the search stopped.
      await d.step(3, 'Find more pages');
      await d.click(more);
      await expect(dialog.getByTestId('crawl-status')).toContainText('100', { timeout: 40_000 });
      await expect(more).toBeEnabled();
      await d.click(dialog.getByRole('button', { name: t('projects.addItem.crawlSelectAll') }));
      await more.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await d.pause();
      await d.shot({
        slug: '03-find-more',
        title: 'The search went on',
        description:
          'Find more added the next 50 pages to the list; all 100 are ticked. The list says how many more fit into the project.'
      });
    } finally {
      await new Promise(resolve => website.server.close(resolve));
    }
  }
});

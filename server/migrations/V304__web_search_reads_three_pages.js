// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V304: a web search returns ten results and reads three pages
 *
 * Until now a search engine (Brave, Staan, SearXNG) returned `maxResults`
 * results and read the page of every one. Now the number of pages has its own
 * setting (`maxPages`, 3 unless set), so more results cost little. Apps that
 * still have the former standard values get the new ones. An app with other
 * values stays as it is, and so does one that names a third-party engine: that
 * may still read the page of every result.
 */

export const version = '304';
export const description = 'web_search_reads_three_pages';

const SHIPPED_ENGINES = new Set([undefined, 'auto', 'brave', 'staan', 'searxng']);

function hasFormerStandard(websearch) {
  return (
    websearch?.maxResults === 5 &&
    websearch.maxPages === undefined &&
    (websearch.extractContent ?? true) === true &&
    (websearch.contentMaxLength ?? 3000) === 3000 &&
    SHIPPED_ENGINES.has(websearch.provider)
  );
}

export async function precondition(ctx) {
  return await ctx.fileExists('apps');
}

export async function up(ctx) {
  let changed = 0;
  for (const file of await ctx.listFiles('apps', '*.json')) {
    const app = await ctx.readJson(`apps/${file}`);
    if (!hasFormerStandard(app?.websearch)) continue;
    app.websearch.maxResults = 10;
    app.websearch.maxPages = 3;
    await ctx.writeJson(`apps/${file}`, app);
    changed += 1;
  }
  ctx.log(`Web search: ${changed} app(s) now get ten results and read three pages`);
}

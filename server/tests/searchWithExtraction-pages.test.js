// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which pages a web search reads and what the model gets of them: every result
 * once, the text of `maxPages` readable pages on the results themselves, and
 * the next result's page in place of one that cannot be read.
 */
import { jest } from '@jest/globals';

const readWebPage = jest.fn();
jest.unstable_mockModule('../services/pageReader/pageReader.js', () => ({ readWebPage }));

const { default: searchWithExtraction } = await import('../tools/lib/searchWithExtraction.js');
const { default: webSearchService, SearchProvider } =
  await import('../services/WebSearchService.js');
const { runToolCallScope } = await import('../services/sources/toolCallScope.js');

const urlOf = n => `https://site${n}.example/page`;
const failure = code => Object.assign(new Error('a long technical message'), { code });

class PagesEngine extends SearchProvider {
  getName() {
    return 'pages-engine';
  }
  async search() {
    return {
      results: Array.from({ length: 10 }, (_, i) => ({
        title: `Result ${i + 1}`,
        url: urlOf(i + 1),
        description: `Excerpt ${i + 1}`,
        snippets: ['a', 'b', 'c', 'd', 'e'],
        favicon: `https://icons.example/${i + 1}.png`
      }))
    };
  }
}
webSearchService.registerProvider(new PagesEngine());

/** Pages by result number: a code fails, '' is empty, anything else is the text. */
function pages(outcomes) {
  readWebPage.mockReset();
  readWebPage.mockImplementation(async ({ url }) => {
    const n = Number(/site(\d+)/.exec(url)[1]);
    const outcome = outcomes[n] ?? `Text ${n}`;
    if (outcome instanceof Error) throw outcome;
    return { url, title: 'x', content: outcome, sourceNotice: 'notice', extractedAt: 'now' };
  });
}

const run = extra =>
  searchWithExtraction({
    query: 'a question',
    provider: 'pages-engine',
    component: 'Test',
    extractContent: true,
    ...extra
  });
const readOf = result => result.results.filter(item => item.contentExtracted).map(item => item.url);

describe('the pages a web search reads', () => {
  test('ten results, the text of the first three pages, each result once', async () => {
    pages({});
    const result = await run();
    expect(result.results).toHaveLength(10);
    expect(readOf(result)).toEqual([1, 2, 3].map(urlOf));
    expect(readWebPage).toHaveBeenCalledTimes(3);
    expect(result.extractedContent).toBeUndefined();
    expect(result.results[0]).toEqual({
      title: 'Result 1',
      url: urlOf(1),
      description: 'Excerpt 1',
      hostname: 'site1.example',
      contentExtracted: true,
      content: 'Text 1'
    });
    // Not tried: the excerpt and a few snippets, and nothing about extraction.
    expect(result.results[9]).toEqual({
      title: 'Result 10',
      url: urlOf(10),
      description: 'Excerpt 10',
      hostname: 'site10.example',
      snippets: ['a', 'b', 'c']
    });
    expect(JSON.stringify(result).split('Excerpt 1"')).toHaveLength(2);
  });

  test('an unreadable or empty page is replaced by the next result', async () => {
    pages({ 1: failure('TIMEOUT'), 2: '  ', 4: failure('BOT_PROTECTION') });
    const result = await run();
    expect(readOf(result)).toEqual([3, 5, 6].map(urlOf));
    expect(result.results.slice(0, 2).map(item => item.extractionErrorCode)).toEqual([
      'TIMEOUT',
      'NO_CONTENT'
    ]);
    expect(result.results[3]).toMatchObject({
      contentExtracted: false,
      extractionErrorCode: 'BOT_PROTECTION',
      extractionRetryable: false
    });
    expect(result.stats).toEqual({
      totalSearchResults: 10,
      successfulExtractions: 3,
      failedExtractions: 3
    });
    expect(result.summary).toMatch(/site4\.example block automated access/);
    expect(JSON.stringify(result)).not.toContain('technical message');
  });

  test('when no page can be read, every result is tried once and kept', async () => {
    pages(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, failure('TIMEOUT')])));
    const result = await run({ maxPages: 2 });
    expect(readWebPage).toHaveBeenCalledTimes(10);
    expect(readOf(result)).toEqual([]);
    expect(result.results).toHaveLength(10);
  });

  test('a slow page does not hold up the search', async () => {
    jest.useFakeTimers();
    try {
      pages({});
      const answer = readWebPage.getMockImplementation();
      readWebPage.mockImplementation(args =>
        args.url === urlOf(2) ? new Promise(() => {}) : answer(args)
      );
      const pending = run();
      await jest.advanceTimersByTimeAsync(3000);
      const result = await pending;
      expect(readOf(result)).toEqual([1, 3, 4].map(urlOf));
      expect(result.results[1].contentExtracted).toBeUndefined();

      // Only slow pages left: the search goes on with what it has.
      const short = run({ maxResults: 2 });
      await jest.advanceTimersByTimeAsync(12000);
      expect(readOf(await short)).toEqual([urlOf(1)]);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('the icons go to the sources panel, not to the model', async () => {
    pages({});
    const reported = [];
    const result = await runToolCallScope(reported, () => run({ maxResults: 2 }));
    expect(JSON.stringify(result)).not.toContain('icons.example');
    expect(reported.map(item => item.favicon)).toEqual([
      'https://icons.example/1.png',
      'https://icons.example/2.png'
    ]);
  });
});

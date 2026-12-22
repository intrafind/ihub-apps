// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The URL and iFinder pickers of the project "Add item" dialog (#1036): a
 * slow URL check never reports on an earlier URL. The iFinder document picker
 * is gone (S6c: the iFinder browser adds documents); the saved-search picker
 * stays for the edit dialog until F5 and reads its profiles from E1
 * (`{ items, defaultProfile, fixed }`).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from 'react';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    // The default text, as `t(key, default, values)` or, for plurals,
    // `t(key, {count, defaultValue_one, defaultValue_other, ...values})`.
    t: (key, def, options) => {
      const values = typeof def === 'object' && def ? def : options || {};
      const text =
        typeof def === 'string'
          ? def
          : values.count === 1
            ? values.defaultValue_one
            : values.defaultValue_other;
      if (typeof text !== 'string') return key;
      return Object.entries(values).reduce(
        (out, [name, value]) => out.replaceAll(`{{${name}}}`, value),
        text
      );
    },
    i18n: { language: 'en' }
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const {
  LinkKindPicker,
  UrlPicker
} = require('../../../client/src/features/projects/components/item-dialog/ItemPickers');
const { comparableUrl } = require('../../../client/src/features/projects/utils/projectItems');

const errorMessage = err => err.message;

/** The dialog's draft, held in state the way `ItemFormBody` holds it. */
function WithDraft({ picker: Picker, initial, probe, ...props }) {
  const [draft, setDraft] = useState(initial);
  const update = changes => setDraft(prev => ({ ...prev, ...changes }));
  return (
    <>
      <Picker draft={draft} update={update} {...props} />
      <output data-testid="draft">{JSON.stringify(probe ? probe(draft) : draft)}</output>
      <input
        aria-label="Item name"
        value={draft.name || ''}
        onChange={e => update({ name: e.target.value })}
      />
    </>
  );
}

const draftOf = () => JSON.parse(screen.getByTestId('draft').textContent);

function deferred() {
  let resolve;
  const promise = new Promise(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('UrlPicker', () => {
  test('a slow check for an earlier URL does not report on the current one', async () => {
    const first = deferred();
    const second = deferred();
    const checkUrl = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://old.example' }}
        checkUrl={checkUrl}
        errorMessage={errorMessage}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://new.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(checkUrl).toHaveBeenLastCalledWith('https://new.example');

    // The earlier URL's answer arrives while the new check runs: dropped.
    await act(async () => {
      first.resolve({ ok: false, error: 'not found' });
    });
    expect(screen.queryByText(/cannot be read/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Checking...' })).toBeInTheDocument();

    await act(async () => {
      second.resolve({ ok: true });
    });
    expect(screen.getByText('The page can be read.')).toBeInTheDocument();
  });

  test('a check that answers after the URL was edited shows nothing', async () => {
    const pending = deferred();
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://old.example' }}
        checkUrl={() => pending.promise}
        errorMessage={errorMessage}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://new.example' } });
    await act(async () => {
      pending.resolve({ ok: true });
    });
    expect(screen.queryByText('The page can be read.')).toBeNull();
  });
});

describe('UrlPicker — preview and site crawl', () => {
  const CRAWL = {
    ok: true,
    truncated: false,
    pages: [
      { url: 'https://x.com/docs/', title: 'Docs', depth: 0, type: 'page' },
      { url: 'https://x.com/docs/a', title: 'Page A', depth: 1, type: 'page' },
      { url: 'https://x.com/docs/b.pdf', title: 'b.pdf', depth: 1, type: 'document' },
      { url: 'https://x.com/docs/old', title: 'Old page', depth: 1, type: 'page' }
    ]
  };

  test('shows the text a page gives the model before it is added', async () => {
    const previewUrl = jest.fn().mockResolvedValue({
      ok: true,
      title: 'Handbook',
      finalUrl: 'https://x.com/handbook',
      text: '# Handbook\n\nHello',
      chars: 18,
      truncated: true
    });
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/handbook' }}
        checkUrl={jest.fn()}
        previewUrl={previewUrl}
        errorMessage={errorMessage}
      />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    });
    expect(previewUrl).toHaveBeenCalledWith('https://x.com/handbook');
    const panel = screen.getByTestId('url-preview');
    expect(panel).toHaveTextContent('Extracted content: Handbook');
    expect(panel).toHaveTextContent('# Handbook');
    expect(panel).toHaveTextContent('only this part is given to the model');

    fireEvent.click(screen.getByRole('button', { name: 'Close the preview' }));
    expect(screen.queryByTestId('url-preview')).toBeNull();
  });

  test('a failed preview says why', async () => {
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/missing' }}
        checkUrl={jest.fn()}
        previewUrl={() => Promise.reject(new Error('HTTP 404'))}
        errorMessage={errorMessage}
      />
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The page cannot be read: HTTP 404');
  });

  const openCrawl = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Find more pages of this website' }));

  test('keeps the site search folded away until it is opened', () => {
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={jest.fn()}
        errorMessage={errorMessage}
      />
    );
    const toggle = screen.getByRole('button', { name: 'Find more pages of this website' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Find pages' })).toBeNull();
    openCrawl();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Find pages' })).toBeInTheDocument();
  });

  test('lists the pages of a site and puts the ticked ones into the draft', async () => {
    const crawlUrl = jest.fn().mockResolvedValue({
      ...CRAWL,
      scope: { origin: 'https://x.com', path: '/docs/' },
      robotsExcluded: 2
    });
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={crawlUrl}
        // Written differently from the crawl's address: a trailing slash, a fragment.
        existingUrls={new Set([comparableUrl('https://X.com/docs/old/#top')])}
        errorMessage={errorMessage}
        probe={draft => draft.selectedUrls}
      />
    );
    openCrawl();
    fireEvent.change(screen.getByLabelText('Link depth'), { target: { value: '3' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Find pages' }));
    });
    expect(crawlUrl).toHaveBeenCalledWith(
      'https://x.com/docs/',
      { maxPages: 50, maxDepth: 3, samePath: true, otherHostDocuments: false },
      { signal: expect.any(AbortSignal) }
    );
    expect(screen.getByTestId('crawl-status')).toHaveTextContent(
      '0 of 4 pages selected · 1 already added'
    );
    expect(screen.getByText(/Searched https:\/\/x\.com\/docs\/…/)).toHaveTextContent(
      '2 links were left out because the website excludes them in its robots.txt.'
    );

    // A page the project has already cannot be picked again.
    const old = screen.getByRole('checkbox', { name: /Old page/ });
    expect(old).toBeDisabled();
    expect(old).toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: /Page A/ }));
    expect(draftOf()).toEqual([{ url: 'https://x.com/docs/a', title: 'Page A' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(draftOf().map(page => page.url)).toEqual([
      'https://x.com/docs/a',
      'https://x.com/docs/',
      'https://x.com/docs/b.pdf'
    ]);

    // The filter narrows what "Select none" clears.
    fireEvent.change(screen.getByLabelText('Filter pages'), { target: { value: 'pdf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select none' }));
    expect(draftOf().map(page => page.url)).toEqual([
      'https://x.com/docs/a',
      'https://x.com/docs/'
    ]);

    // Another address: the list and the picks go.
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://y.com/' } });
    expect(draftOf()).toEqual([]);
    expect(screen.queryByTestId('crawl-results')).toBeNull();
  });

  describe('a large website', () => {
    const batch = (from, count, crawlId, extra = {}) => ({
      ok: true,
      pages: Array.from({ length: count }, (_, i) => ({
        url: `https://x.com/p${from + i}`,
        title: `Page ${from + i}`,
        depth: 1,
        type: 'page'
      })),
      crawlId,
      listed: from + count,
      siteSize: { pages: 1340, basis: 'sitemap', atLeast: false },
      ...extra
    });
    const open = (crawlUrl, props = {}) => {
      render(
        <WithDraft
          picker={UrlPicker}
          initial={{ url: 'https://x.com/', selectedUrls: [] }}
          checkUrl={jest.fn()}
          crawlUrl={crawlUrl}
          errorMessage={errorMessage}
          probe={draft => draft.selectedUrls}
          {...props}
        />
      );
      openCrawl();
    };
    const click = name =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', { name }));
      });

    test('shows the size, and Find more goes on where the search stopped', async () => {
      const crawlUrl = jest
        .fn()
        .mockResolvedValueOnce(batch(0, 50, 'c1', { more: true, truncated: true }))
        .mockResolvedValueOnce(batch(50, 50, 'c2', { more: true, truncated: true }));
      open(crawlUrl);
      await click('Find pages');
      expect(crawlUrl).toHaveBeenCalledTimes(1);
      expect(screen.getByText('50 of about 1,340 pages found.')).toBeInTheDocument();

      await click('Find more');
      expect(crawlUrl).toHaveBeenLastCalledWith(
        'https://x.com/',
        { continueFrom: 'c1', maxPages: 50 },
        { signal: expect.any(AbortSignal) }
      );
      expect(screen.getByText('100 of about 1,340 pages found.')).toBeInTheDocument();
      // Each page names the search that read it.
      fireEvent.click(screen.getByRole('checkbox', { name: /Page 0\b/ }));
      fireEvent.click(screen.getByRole('checkbox', { name: /Page 99/ }));
      expect(draftOf().map(page => page.crawlId)).toEqual(['c1', 'c2']);
    });

    test('goes on by itself while a request ended early, until "At most" is reached', async () => {
      const crawlUrl = jest
        .fn()
        .mockResolvedValueOnce(batch(0, 30, 'c1', { more: true, truncated: true }))
        .mockResolvedValueOnce(batch(30, 20, 'c2', { more: true, truncated: true }));
      open(crawlUrl);
      await click('Find pages');
      expect(crawlUrl.mock.calls.map(([, options]) => options.maxPages)).toEqual([50, 20]);
      expect(screen.getByTestId('crawl-status')).toHaveTextContent('0 of 50 pages selected');
    });

    test('Stop keeps what was found', async () => {
      const crawlUrl = jest
        .fn()
        .mockResolvedValueOnce(batch(0, 30, 'c1', { more: true, truncated: true }))
        .mockReturnValueOnce(new Promise(() => {}));
      open(crawlUrl);
      await click('Find pages');
      expect(screen.getByTestId('crawl-status')).toHaveTextContent('30 found so far');
      await click('Stop');
      expect(crawlUrl.mock.calls[1][2].signal.aborted).toBe(true);
      expect(screen.getByTestId('crawl-status')).toHaveTextContent('0 of 30 pages selected');
      expect(screen.getByRole('button', { name: 'Find more' })).toBeEnabled();
    });

    test('offers pages up to the admin limit and says when a search reached it', async () => {
      const crawlUrl = jest
        .fn()
        .mockResolvedValue(batch(0, 50, 'c1', { more: false, limitReached: true }));
      open(crawlUrl, { maxPagesLimit: 800 });
      expect(
        [...screen.getByLabelText('At most').options].map(option => Number(option.value))
      ).toEqual([25, 50, 100, 200, 500, 800]);
      await click('Find pages');
      expect(screen.getByText(/A search lists at most 800 pages/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Find more' })).toBeNull();
    });

    test('a search that expired says so and keeps the list', async () => {
      const crawlUrl = jest
        .fn()
        .mockResolvedValueOnce(batch(0, 50, 'c1', { more: true, truncated: true }))
        .mockResolvedValueOnce({ ok: false, code: 'CRAWL_EXPIRED', error: 'expired' });
      open(crawlUrl);
      await click('Find pages');
      await click('Find more');
      expect(screen.getByRole('alert')).toHaveTextContent('The search could not go on: expired');
      expect(screen.getByTestId('crawl-status')).toHaveTextContent('0 of 50 pages selected');
      expect(screen.queryByRole('button', { name: 'Find more' })).toBeNull();
    });
  });

  test('a crawl that answers after the URL was edited lists nothing', async () => {
    const pending = deferred();
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={() => pending.promise}
        errorMessage={errorMessage}
      />
    );
    openCrawl();
    fireEvent.click(screen.getByRole('button', { name: 'Find pages' }));
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://y.com/' } });
    await act(async () => {
      pending.resolve(CRAWL);
    });
    expect(screen.queryByTestId('crawl-results')).toBeNull();
  });

  test('a failed crawl says why', async () => {
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={jest.fn().mockResolvedValue({ ok: false, error: 'HTTP 503' })}
        errorMessage={errorMessage}
      />
    );
    openCrawl();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Find pages' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The website cannot be read: HTTP 503');
  });

  test('no more pages can be ticked than the project takes', async () => {
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={jest.fn().mockResolvedValue(CRAWL)}
        remaining={2}
        errorMessage={errorMessage}
        probe={draft => draft.selectedUrls.map(page => page.url)}
      />
    );
    openCrawl();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Find pages' }));
    });
    expect(screen.getByTestId('crawl-status')).toHaveTextContent('2 more fit into the project');

    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(draftOf()).toEqual(['https://x.com/docs/', 'https://x.com/docs/a']);
    expect(screen.getByTestId('crawl-status')).toHaveTextContent('0 more fit into the project');
    expect(screen.getByText(/The project takes no more pages/)).toBeInTheDocument();
    // The rest cannot be ticked; a ticked one can still be unticked.
    expect(screen.getByRole('checkbox', { name: /Old page/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Select all' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Page A/ }));
    expect(draftOf()).toEqual(['https://x.com/docs/']);
  });

  test('a page of the list can be previewed, and the focus comes back to it', async () => {
    const previewUrl = jest.fn().mockResolvedValue({ ok: true, text: 'A text', chars: 1 });
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        previewUrl={previewUrl}
        crawlUrl={jest.fn().mockResolvedValue(CRAWL)}
        errorMessage={errorMessage}
      />
    );
    openCrawl();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Find pages' }));
    });
    const eye = screen.getByRole('button', { name: 'Preview Page A' });
    eye.focus();
    await act(async () => {
      fireEvent.click(eye);
    });
    expect(previewUrl).toHaveBeenCalledWith('https://x.com/docs/a');
    const panel = screen.getByTestId('url-preview');
    expect(panel).toHaveTextContent('Extracted content: Page A');
    expect(panel).toHaveTextContent('1 character');
    // The panel takes the focus, and its text can be scrolled by keyboard.
    expect(panel).toHaveFocus();
    expect(screen.getByLabelText('Text of Page A')).toHaveAttribute('tabindex', '0');

    fireEvent.click(screen.getByRole('button', { name: 'Close the preview' }));
    expect(eye).toHaveFocus();
  });

  test('nothing can be ticked while the picked pages are being added', async () => {
    render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={jest.fn().mockResolvedValue(CRAWL)}
        busy
        errorMessage={errorMessage}
      />
    );
    openCrawl();
    expect(screen.getByRole('button', { name: 'Find pages' })).toBeDisabled();
  });
  // S6b PR 1: CheckableList shows a text badge instead of opacity-60.
  test('a page the project has already says "Already added" in its name, and a file keeps its "File" mark', async () => {
    const { container } = render(
      <WithDraft
        picker={UrlPicker}
        initial={{ url: 'https://x.com/docs/', selectedUrls: [] }}
        checkUrl={jest.fn()}
        crawlUrl={jest.fn().mockResolvedValue(CRAWL)}
        existingUrls={new Set([comparableUrl('https://x.com/docs/old')])}
        errorMessage={errorMessage}
      />
    );
    openCrawl();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Find pages' }));
    });
    const old = screen.getByRole('checkbox', { name: /Old page/ });
    expect(old).toBeDisabled();
    expect(old).toBeChecked();
    expect(old.getAttribute('aria-label')).toBeNull();
    expect(old).toHaveAccessibleName(expect.stringMatching(/Old page.*Already added$/));
    const file = screen.getByRole('checkbox', { name: /b\.pdf/ });
    expect(file).toBeEnabled();
    expect(file).toHaveAccessibleName(expect.stringMatching(/File$/));
    expect(file).not.toHaveAccessibleName(expect.stringMatching(/Already added/));
    // One status badge, on the page that is there already; nothing dimmed.
    expect(screen.getAllByTestId('checkable-row-status')).toHaveLength(1);
    expect(container.querySelector('.opacity-60')).toBeNull();
  });
});

describe('LinkKindPicker: no iFinder pickers (S6c, S7)', () => {
  test('Given an iFinder document or a saved iFinder search, then no picker is shown and nothing is loaded', () => {
    // Documents are added and saved searches kept and edited in the iFinder
    // browser ("Edit search"); the edit dialog keeps their name and For the AI.
    const api = { fetchPages: jest.fn(), checkUrl: jest.fn() };
    for (const [kind, draft] of [
      ['ifinder-document', { documentId: 'd1' }],
      ['ifinder-query', { query: 'lease', searchProfile: 'standard' }]
    ]) {
      const view = render(<LinkKindPicker kind={kind} draft={draft} update={() => {}} api={api} />);
      expect(view.container).toBeEmptyDOMElement();
      view.unmount();
    }
    expect(api.fetchPages).not.toHaveBeenCalled();
    expect(api.checkUrl).not.toHaveBeenCalled();
  });
});

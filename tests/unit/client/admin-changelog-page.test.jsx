/**
 * Admin → What's New: a grouped release switcher, one release at a time, a table of contents per
 * release, breaking changes ahead of features and fixes, and release notes rendered as real
 * Markdown.
 *
 * The page, the shared `marked` configuration and DOMPurify are real here; only the admin API
 * and the translation hook are stubbed.
 */
import '@testing-library/jest-dom';
import { fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: p => `/api/${p}`,
  buildPath: p => p
}));

// The page reads `?version=` and the fragment from the router.
/** The switcher's controls in reading order: group toggles are buttons, releases are links. */
const switcherItems = nav => [...nav.querySelectorAll('a, button')].map(item => item.textContent);
/** "In this release": inside the reading column (the outline column repeats it on wide screens). */
const releaseContents = () => screen.getAllByRole('navigation', { name: 'In this release' })[0];

const render = (ui, { route = '/admin/changelog' } = {}) =>
  rtlRender(<MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>);

const mockMakeAdminApiCall = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  makeAdminApiCall: (...args) => mockMakeAdminApiCall(...args)
}));

const t = (key, fallback, options) => {
  const template = typeof fallback === 'string' ? fallback : key;
  const vars = (typeof fallback === 'object' ? fallback : options) || {};
  return template.replace(/\{\{(\w+)\}\}/g, (match, name) =>
    name in vars ? String(vars[name]) : match
  );
};
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t, i18n: { language: 'en' } })
}));

import AdminChangelogPage from '../../../client/src/features/admin/pages/AdminChangelogPage';

const INDEX = {
  currentVersion: '5.5.7',
  previousVersion: '5.5.5',
  versions: [
    {
      version: 'next',
      unreleased: true,
      installed: false,
      isNew: false,
      counts: { total: 1, breakingChanges: 0, features: 1, fixes: 0 }
    },
    {
      version: '5.5.7',
      unreleased: false,
      installed: true,
      isNew: true,
      counts: { total: 3, breakingChanges: 1, features: 1, fixes: 1 }
    },
    {
      version: '5.5.6',
      unreleased: false,
      installed: false,
      isNew: true,
      counts: { total: 1, breakingChanges: 0, features: 1, fixes: 0 }
    }
  ]
};

/** A release per minor series, enough of them to hit the ten-per-group cap. */
const LONG_INDEX = {
  currentVersion: '5.5.12',
  previousVersion: null,
  versions: [
    ...Array.from({ length: 13 }, (_, i) => ({
      version: `5.5.${12 - i}`,
      unreleased: false,
      installed: i === 0,
      isNew: false,
      counts: { total: 1, breakingChanges: 0, features: 1, fixes: 0 }
    })),
    {
      version: '5.4.1',
      unreleased: false,
      installed: false,
      isNew: false,
      counts: { total: 1, breakingChanges: 0, features: 1, fixes: 0 }
    },
    {
      version: '4.9.0',
      unreleased: false,
      installed: false,
      isNew: false,
      counts: { total: 1, breakingChanges: 0, features: 1, fixes: 0 }
    }
  ]
};

const RELEASES = {
  next: {
    version: 'next',
    unreleased: true,
    sections: {
      breakingChanges: [],
      features: [{ id: 'coming-soon', title: 'Coming Soon', body: 'Not tagged yet.' }],
      fixes: []
    }
  },
  '5.5.7': {
    version: '5.5.7',
    unreleased: false,
    sections: {
      breakingChanges: [
        {
          id: 'reasoning-effort-is-a-level',
          title: 'Reasoning Effort Is a Level',
          body: '**Before upgrading:** check the `reasoning` setting.'
        }
      ],
      features: [
        {
          id: 'grant-tools-to-a-group',
          title: 'Grant `tools` to a Group',
          body: [
            'A paragraph that is hard-wrapped',
            'onto a second line.',
            '',
            '- Outer item',
            '  - Nested item',
            '',
            '1. First step',
            '2. Second step',
            '',
            '### Configuration',
            '',
            '> The endpoint could not be reached',
            '',
            '| Setting | Value |',
            '| ------- | ----- |',
            '| `tools` | `["*"]` |',
            '',
            'See [the docs](https://example.com/docs) and',
            '[compatibility](../../integrations.md#version-compatibility-and-release-notes).'
          ].join('\n')
        }
      ],
      fixes: [{ id: 'image-models-save-again', title: 'Image Models Save Again', body: 'Body.' }]
    }
  },
  '5.5.6': {
    version: '5.5.6',
    unreleased: false,
    sections: {
      breakingChanges: [],
      features: [{ id: 'older', title: 'Older Feature', body: 'Older body.' }],
      fixes: []
    }
  }
};

function mockApi({ index = INDEX, releases = RELEASES, failVersion } = {}) {
  mockMakeAdminApiCall.mockImplementation(url => {
    if (url === '/admin/changelog') return Promise.resolve({ data: index });
    const match = /^\/admin\/changelog\/(.+)$/.exec(url);
    if (match) {
      const version = decodeURIComponent(match[1]);
      if (version === failVersion) return Promise.reject(new Error('boom'));
      if (releases[version]) return Promise.resolve({ data: releases[version] });
      return Promise.reject(new Error('Release not found'));
    }
    return Promise.reject(new Error(`unexpected call ${url}`));
  });
}

const detailCalls = () =>
  mockMakeAdminApiCall.mock.calls.map(([url]) => url).filter(url => url !== '/admin/changelog');

beforeEach(() => {
  mockMakeAdminApiCall.mockReset();
});

describe('AdminChangelogPage', () => {
  test('lists the releases, opens the first one and renders its notes as Markdown', async () => {
    mockApi();
    render(<AdminChangelogPage />);

    const releases = await screen.findByRole('navigation', { name: 'Releases' });
    expect(switcherItems(releases)).toEqual([
      'Unreleased',
      '5.x22 new',
      '5.5.x22 new',
      '5.5.7InstalledNew',
      '5.5.6New'
    ]);

    // Unreleased changes open first on a build that has them.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Unreleased changes' })
    ).toBeVisible();
    expect(detailCalls()).toEqual(['/admin/changelog/next']);

    // Open the tagged release.
    const release = within(releases).getByRole('link', { name: /5\.5\.7/ });
    expect(release.getAttribute('href')).toBe('/admin/changelog?version=5.5.7');
    fireEvent.click(release);
    expect(await screen.findByRole('heading', { level: 1, name: 'Version 5.5.7' })).toBeVisible();
    expect(screen.getByText('1 Breaking changes · 1 New & improved · 1 Fixes')).toBeVisible();
    await screen.findByRole('heading', { level: 3, name: 'Image Models Save Again' });

    // Table of contents: a quick link per section, then one link per entry, grouped by section,
    // breaking changes first.
    const toc = releaseContents();
    const links = within(toc)
      .getAllByRole('link')
      .map(link => link.textContent);
    expect(links).toEqual([
      'Breaking changes 1',
      'New & improved 1',
      'Fixes 1',
      'Breaking changes 1',
      'Reasoning Effort Is a Level',
      'New & improved 1',
      'Grant tools to a Group',
      'Fixes 1',
      'Image Models Save Again'
    ]);
    expect(within(toc).getByText('tools').tagName).toBe('CODE');

    // Sections in reading order.
    const sectionHeadings = screen
      .getAllByRole('heading', { level: 2 })
      .map(heading => heading.textContent);
    expect(sectionHeadings).toEqual(['Breaking changes 1', 'New & improved 1', 'Fixes 1']);

    // The entry body is real Markdown, hard-wrapped lines stay one paragraph, and sub-headings
    // sit below the entry's own <h3>.
    const entry = document
      .getElementById('release-5-5-7-features-grant-tools-to-a-group')
      ?.closest('article');
    expect(entry).toBeTruthy();
    expect(within(entry).getByRole('heading', { level: 3 }).textContent).toBe(
      'Grant tools to a Group'
    );
    // The newline of a hard-wrapped line survives as whitespace in the text, not as a <br>.
    expect(entry.querySelector('p').textContent.replace(/\s+/g, ' ')).toBe(
      'A paragraph that is hard-wrapped onto a second line.'
    );
    expect(entry.querySelector('p br')).toBeNull();
    expect(entry.querySelector('ul ul li').textContent).toBe('Nested item');
    expect(entry.querySelectorAll('ol li')).toHaveLength(2);
    expect(entry.querySelector('h4').textContent).toBe('Configuration');
    expect(entry.querySelector('blockquote').textContent).toContain('could not be reached');
    expect(entry.querySelector('table td code').textContent).toBe('tools');
    // A wide table scrolls inside its frame, so the frame is a focusable, named region (WCAG 2.1.1).
    const frame = entry.querySelector('.docs-table');
    expect(frame.getAttribute('role')).toBe('region');
    expect(frame.getAttribute('aria-label')).toBe('Table');
    expect(frame.getAttribute('tabindex')).toBe('0');
    expect(entry.querySelector('a[href="https://example.com/docs"]')).not.toBeNull();
    // A repository-relative link to a doc opens Admin → Documentation, not `/integrations.md`.
    const docLink = within(entry).getByRole('link', { name: 'compatibility' });
    expect(docLink.getAttribute('href')).toBe(
      '/admin/docs/integrations.md#version-compatibility-and-release-notes'
    );

    // Breaking changes render their migration note.
    expect(screen.getByText('Before upgrading:').tagName).toBe('STRONG');

    // Each opened release is fetched once and then kept.
    fireEvent.click(within(releases).getByRole('link', { name: /Unreleased/ }));
    await screen.findByRole('heading', { level: 1, name: 'Unreleased changes' });
    expect(detailCalls()).toEqual(['/admin/changelog/next', '/admin/changelog/5.5.7']);
  });

  test('says what the upgrade brought in, and marks every release it spanned', async () => {
    mockApi();
    render(<AdminChangelogPage />);

    const notice = await screen.findByRole('region', { name: /Upgraded from/ });
    expect(notice.textContent).toContain('Upgraded from 5.5.5 to 5.5.7');
    expect(notice.textContent).toContain('2 releases are new to this installation');

    // Both releases since 5.5.5 carry the badge, not only the one being run.
    const releases = screen.getByRole('navigation', { name: 'Releases' });
    expect(within(releases).getByRole('link', { name: /^5\.5\.7/ }).textContent).toBe(
      '5.5.7InstalledNew'
    );
    expect(within(releases).getByRole('link', { name: /^5\.5\.6/ }).textContent).toBe('5.5.6New');
  });

  test('says nothing about an upgrade on an installation that never had one', async () => {
    mockApi({ index: LONG_INDEX });
    render(<AdminChangelogPage />);

    await screen.findByRole('navigation', { name: 'Releases' });
    expect(screen.queryByRole('region', { name: /Upgraded from/ })).toBeNull();
  });

  test('groups the releases by major and minor, and opens only what is worth opening', async () => {
    mockApi({ index: LONG_INDEX });
    render(<AdminChangelogPage />);

    const releases = await screen.findByRole('navigation', { name: 'Releases' });
    // The installed release's series is open; the others stay shut.
    expect(switcherItems(releases).slice(0, 4)).toEqual([
      '5.x14',
      '5.5.x13',
      '5.5.12Installed',
      '5.5.11'
    ]);
    expect(within(releases).queryByRole('link', { name: /^5\.4\.1/ })).toBeNull();

    // Opening 5.4.x brings its release into the list.
    fireEvent.click(within(releases).getByRole('button', { name: '5.4.x 1' }));
    expect(within(releases).getByRole('link', { name: /^5\.4\.1/ })).toBeVisible();

    // The 4.x major is collapsed, so its releases are not listed at all.
    expect(within(releases).queryByRole('link', { name: /^4\.9\.0/ })).toBeNull();
    fireEvent.click(within(releases).getByRole('button', { name: '4.x 1' }));
    fireEvent.click(within(releases).getByRole('button', { name: '4.9.x 1' }));
    expect(within(releases).getByRole('link', { name: /^4\.9\.0/ })).toBeVisible();

    // Collapsing a group hides what it holds again.
    fireEvent.click(within(releases).getByRole('button', { name: '5.5.x 13' }));
    expect(within(releases).queryByRole('link', { name: /^5\.5\.12/ })).toBeNull();
  });

  test('shows the newest ten releases of a series and the rest on request', async () => {
    mockApi({ index: LONG_INDEX });
    render(<AdminChangelogPage />);

    const releases = await screen.findByRole('navigation', { name: 'Releases' });
    const listed = () => switcherItems(releases).filter(text => /^5\.5\.\d/.test(text));

    expect(listed()).toHaveLength(10);
    expect(listed()[0]).toBe('5.5.12Installed');
    expect(within(releases).queryByRole('link', { name: /^5\.5\.0/ })).toBeNull();

    fireEvent.click(within(releases).getByRole('button', { name: 'Show 3 older' }));
    expect(listed()).toHaveLength(13);
    expect(within(releases).getByRole('link', { name: /^5\.5\.0/ })).toBeVisible();
  });

  test('links in the table of contents scroll to and focus their entry', async () => {
    mockApi({ index: { ...INDEX, versions: INDEX.versions.slice(1) } });
    render(<AdminChangelogPage />);

    await screen.findByRole('heading', { level: 3, name: 'Image Models Save Again' });
    const scrollIntoView = jest.fn();
    const entry = document.getElementById('release-5-5-7-fixes-image-models-save-again');
    entry.scrollIntoView = scrollIntoView;

    const toc = releaseContents();
    fireEvent.click(within(toc).getByRole('link', { name: 'Image Models Save Again' }));

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(document.activeElement).toBe(entry);
  });

  test('every section links back to the table of contents', async () => {
    mockApi({ index: { ...INDEX, versions: INDEX.versions.slice(1) } });
    render(<AdminChangelogPage />);

    await screen.findByRole('heading', { level: 3, name: 'Image Models Save Again' });
    const toc = releaseContents();
    toc.scrollIntoView = jest.fn();

    const back = screen.getAllByRole('link', { name: /Back to contents/ });
    expect(back).toHaveLength(3);
    fireEvent.click(back[2]);

    expect(toc.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(document.activeElement).toBe(toc);
  });

  test('shows an error for a release that fails to load and retries on request', async () => {
    mockApi({ index: { ...INDEX, versions: INDEX.versions.slice(1) }, failVersion: '5.5.7' });
    render(<AdminChangelogPage />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom');

    mockApi({ index: { ...INDEX, versions: INDEX.versions.slice(1) } });
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByRole('heading', { level: 3, name: 'Image Models Save Again' })
    ).toBeVisible();
  });

  test('opens the release a ?version= link names', async () => {
    mockApi();
    render(<AdminChangelogPage />, { route: '/admin/changelog?version=5.5.6#older' });

    expect(await screen.findByRole('heading', { level: 3, name: 'Older Feature' })).toBeVisible();
    expect(detailCalls()).toEqual(['/admin/changelog/5.5.6']);
  });

  test('shows the highlights above the breaking changes, linked from the contents', async () => {
    const withHighlights = {
      ...RELEASES['5.5.7'],
      highlights: {
        id: 'highlights',
        title: 'Highlights',
        body: '- **Tools per group.** [Read more](#grant-tools-to-a-group)'
      }
    };
    mockApi({
      index: { ...INDEX, versions: INDEX.versions.slice(1) },
      releases: { ...RELEASES, '5.5.7': withHighlights }
    });
    render(<AdminChangelogPage />);

    const panel = await screen.findByRole('region', { name: 'Highlights' });
    expect(within(panel).getByText('Tools per group.')).toBeVisible();
    const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent);
    expect(headings.slice(0, 2)).toEqual(['Highlights', 'Breaking changes 1']);
    // A summary, not an entry: it has no count and is not a feature.
    expect(screen.getByRole('heading', { level: 2, name: /New & improved/ }).textContent).toBe(
      'New & improved 1'
    );

    const target = document.getElementById('release-5-5-7-highlights-highlights');
    target.scrollIntoView = jest.fn();
    fireEvent.click(within(releaseContents()).getByRole('link', { name: 'Highlights' }));
    expect(target.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(document.activeElement).toBe(target);
  });

  test('a release without highlights shows no panel', async () => {
    mockApi({ index: { ...INDEX, versions: INDEX.versions.slice(1) } });
    render(<AdminChangelogPage />);

    await screen.findByRole('heading', { level: 3, name: 'Image Models Save Again' });
    expect(screen.queryByRole('region', { name: 'Highlights' })).toBeNull();
  });

  test('a malformed fragment does not break the page', async () => {
    mockApi();
    render(<AdminChangelogPage />, { route: '/admin/changelog?version=5.5.6#50%' });

    expect(await screen.findByRole('heading', { level: 3, name: 'Older Feature' })).toBeVisible();
  });

  test('says so when there are no release notes', async () => {
    mockApi({ index: { currentVersion: '5.5.7', versions: [] } });
    render(<AdminChangelogPage />);

    expect(await screen.findByText('No changelog entries yet.')).toBeVisible();
    expect(detailCalls()).toEqual([]);
  });

  test('reports a failure to load the list', async () => {
    mockMakeAdminApiCall.mockRejectedValue(new Error('offline'));
    render(<AdminChangelogPage />);

    expect((await screen.findByRole('alert')).textContent).toContain('offline');
  });
});

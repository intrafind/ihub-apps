// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two findings of the review of S13 (PR #4267), fixed with S14:
 *
 * 1. A ticked value page 1 does not list ("unlisted", an excluded value)
 *    leaves its group's list when it is unticked. Focus then goes to the row
 *    now in its place, else to the group's heading, else to the panel's
 *    heading; never to the page body.
 * 2. The exclude toggle of a group header merges a group's including and excluding
 *    filters into one. One filter may hold at most 50 values (the server's
 *    `IFINDER_MAX_FILTER_VALUES`): a merge beyond that keeps the filters as
 *    they are and says why.
 */
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/features/documentPreview/components/DocumentPreviewModal', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const IFinderFacetPanel =
  require('../../../client/src/features/ifinder-browser/components/IFinderFacetPanel').default;
const {
  setTermGroupExclude,
  termGroupMergeFits,
  toggleGroupValue
} = require('../../../client/src/features/ifinder-browser/filters');
const { FILTER_VALUES_MAX } = require('../../../client/src/features/ifinder-browser/config');

const FILE_TYPE = 'application.keyword';
const FACETS = [{ id: FILE_TYPE, label: 'Dateityp', kind: 'terms', expanded: true }];
const blockOf = values => ({
  id: FILE_TYPE,
  label: 'Dateityp',
  kind: 'terms',
  hasMore: false,
  values: values.map(value => ({ value, label: value, count: 10, selected: false }))
});

/** The panel over its own filters, ticked through the real `toggleGroupValue`. */
function Panel({ initialFilters, block }) {
  const [filters, setFilters] = useState(initialFilters);
  return (
    <IFinderFacetPanel
      facets={FACETS}
      blocks={block ? [block] : []}
      filters={filters}
      onToggle={(facet, value, label) =>
        setFilters(current => toggleGroupValue(current, facet, value, label))
      }
      onDatePreset={() => {}}
      onReset={() => setFilters([])}
      source="ifinder"
      busy={false}
      valuesContext={{ profileId: 'contracts', q: '' }}
    />
  );
}

/** A value's checkbox; in an excluding group its name reads "not Visio" (plan S13). */
const checkbox = name => screen.getByRole('checkbox', { name: new RegExp(`^(not )?${name}`) });
const untick = name => {
  const box = checkbox(name);
  act(() => box.focus());
  fireEvent.click(box);
};

beforeEach(() => {
  api.__control.reset();
  mockAnnounce.mockReset();
});

describe('finding 1: unticking a value page 1 does not list moves focus, not to the page body', () => {
  test('Given Visio and Zip ticked but not on page 1, when Visio is unticked, then its row goes and the next row (Zip) has focus', () => {
    render(
      <Panel
        initialFilters={[{ facet: FILE_TYPE, values: ['Visio', 'Zip'], exclude: true }]}
        block={blockOf(['PDF', 'Word'])}
      />
    );
    untick('Visio');
    expect(screen.queryByRole('checkbox', { name: /^Visio/ })).toBeNull();
    expect(document.activeElement).toBe(checkbox('Zip'));
  });

  test('Given the last unlisted value, when it is unticked, then the first listed row takes its place and has focus', () => {
    render(
      <Panel
        initialFilters={[{ facet: FILE_TYPE, values: ['Zip'], exclude: true }]}
        block={blockOf(['PDF', 'Word'])}
      />
    );
    untick('Zip');
    expect(document.activeElement).toBe(checkbox('PDF'));
  });

  test('Given a group without counted values and two unlisted ones, when the last row is unticked, then no row follows and the group heading has focus', () => {
    render(
      <Panel initialFilters={[{ facet: FILE_TYPE, values: ['Visio', 'Zip'] }]} block={null} />
    );
    untick('Zip');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dateityp' }));
  });

  test("Given the group's only row, when it is unticked, then the group goes and the panel heading has focus", () => {
    render(<Panel initialFilters={[{ facet: FILE_TYPE, values: ['Visio'] }]} block={null} />);
    untick('Visio');
    expect(screen.queryByRole('button', { name: 'Dateityp' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Filters' }));
  });

  test('Given a value page 1 lists, when it is unticked, then its row stays and keeps focus', () => {
    render(
      <Panel initialFilters={[{ facet: FILE_TYPE, values: ['PDF'] }]} block={blockOf(['PDF'])} />
    );
    untick('PDF');
    expect(document.activeElement).toBe(checkbox('PDF'));
    expect(checkbox('PDF').checked).toBe(false);
  });
});

describe('finding 2: the exclude toggle does not merge a group beyond 50 values', () => {
  const values = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
  const mixed = (included, excluded) => [
    { facet: FILE_TYPE, values: values('in', included) },
    { facet: FILE_TYPE, values: values('out', excluded), exclude: true }
  ];

  test("Given the limit, then it is the server's (IFINDER_MAX_FILTER_VALUES = 50)", () => {
    expect(FILTER_VALUES_MAX).toBe(50);
  });

  test('Given 25 including and 25 excluding values, then the merge fits and makes one filter of 50', () => {
    const filters = mixed(25, 25);
    expect(termGroupMergeFits(filters, FILE_TYPE)).toBe(true);
    const merged = setTermGroupExclude(filters, FILE_TYPE, true);
    expect(merged).toHaveLength(1);
    expect(merged[0].values).toHaveLength(50);
    expect(merged[0].exclude).toBe(true);
  });

  test('Given 26 including and 25 excluding values, then the merge does not fit and the filters are returned as they are', () => {
    const filters = mixed(26, 25);
    expect(termGroupMergeFits(filters, FILE_TYPE)).toBe(false);
    expect(setTermGroupExclude(filters, FILE_TYPE, true)).toBe(filters);
    // A value in both counts once.
    const overlapping = [
      { facet: FILE_TYPE, values: values('v', 30) },
      { facet: FILE_TYPE, values: values('v', 30), exclude: true }
    ];
    expect(termGroupMergeFits(overlapping, FILE_TYPE)).toBe(true);
  });

  /** Let the mock's answers settle. */
  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };

  test('Given a saved search with 26 including and 25 excluding values on File type, when its exclude toggle is pressed, then nothing is searched, the filters stay, the toggle stays unpressed, and the panel says why', async () => {
    jest.useFakeTimers();
    try {
      render(
        <IFinderBrowser
          destination={{ key: 'project:prj_1', projectId: 'prj_1', room: null }}
          userId="user-a"
          start={{
            profile: 'contracts',
            query: 'rahmenvertrag',
            filters: mixed(26, 25),
            autoRun: true
          }}
        />
      );
      await flush();
      const before = api.searchIFinderDocuments.mock.calls.length;
      expect(before).toBeGreaterThan(0);
      const rail = screen.getAllByRole('region', { name: 'Filters' })[0];
      const toggle = within(rail).getByRole('button', {
        name: 'Exclude ticked values',
        description: 'Dateityp'
      });
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(toggle);
      act(() => jest.advanceTimersByTime(300));
      await flush();

      const message =
        'Dateityp cannot switch: its filters hold more than 50 values together. Untick some values first.';
      expect(api.searchIFinderDocuments.mock.calls).toHaveLength(before);
      expect(within(rail).getByText(message)).toBeTruthy();
      expect(mockAnnounce).toHaveBeenCalledWith(message);
      expect(toggle.getAttribute('aria-pressed')).toBe('false');

      // Unticking a value of the group takes the message away.
      fireEvent.click(within(rail).getAllByRole('checkbox', { name: /^in1$/ })[0]);
      expect(within(rail).queryByText(message)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('review of PR #4270: the "too many values" notice goes when its group\'s filters change', () => {
  const values = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
  const ADDED = { id: 'cust.region.keyword', label: 'Region', kind: 'terms' };
  const mixedOn = facet => [
    { facet, values: values('in', 26) },
    { facet, values: values('out', 25), exclude: true }
  ];
  const message = label =>
    `${label} cannot switch: its filters hold more than 50 values together. Untick some values first.`;

  /**
   * The panel over filters the test sets from outside (Reset, a chip removed), with an
   * exclude toggle that refuses, as the search hook does for a merge beyond 50 values.
   */
  function renderRefusing(initialFilters) {
    let setOutside;
    function Harness() {
      const [filters, setFilters] = useState(initialFilters);
      setOutside = setFilters;
      return (
        <IFinderFacetPanel
          facets={FACETS}
          blocks={[blockOf(['PDF', 'Word'])]}
          filters={filters}
          onToggle={() => {}}
          onExcludeChange={() => false}
          onDatePreset={() => {}}
          onReset={() => setFilters([])}
          source="ifinder"
          busy={false}
          valuesContext={{ profileId: 'contracts', q: '' }}
          addedFacets={[ADDED]}
          onAddFacet={() => {}}
          onRemoveFacet={() => {}}
        />
      );
    }
    render(<Harness />);
    return { setFilters: next => act(() => setOutside(next)) };
  }
  const pressExclude = description =>
    fireEvent.click(screen.getByRole('button', { name: 'Exclude ticked values', description }));

  test('Given a profile group refused, when the panel is Reset, then the still visible group no longer says it', () => {
    renderRefusing(mixedOn(FILE_TYPE));
    pressExclude('Dateityp');
    expect(screen.getByText(message('Dateityp'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByRole('checkbox', { name: /^PDF/ })).toBeTruthy();
    expect(screen.queryByText(message('Dateityp'))).toBeNull();
  });

  test("Given an added terms group refused, when a chip of it is removed outside the panel, then the notice goes; another group's change keeps it", () => {
    const { setFilters } = renderRefusing(mixedOn(ADDED.id));
    pressExclude('Region');
    expect(screen.getByText(message('Region'))).toBeTruthy();

    // A filter of another group changes: the refused filters are unchanged, the notice stays.
    setFilters([...mixedOn(ADDED.id), { facet: FILE_TYPE, values: ['PDF'] }]);
    expect(screen.getByText(message('Region'))).toBeTruthy();

    // The excluding filter of the refused group goes (its chip removed): the notice goes.
    setFilters([mixedOn(ADDED.id)[0], { facet: FILE_TYPE, values: ['PDF'] }]);
    expect(screen.queryByText(message('Region'))).toBeNull();

    // The same filters coming back do not bring an old notice back.
    setFilters(mixedOn(ADDED.id));
    expect(screen.queryByText(message('Region'))).toBeNull();
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "+ Add filter" (plan S14): a filter on a field beyond the profile's facets.
 * `IFinderBrowser` with its real hooks and components over the S6a API mock,
 * whose E8 answer is `tests/fixtures/ifinder-browser/fields.json` (Dokumentart,
 * Erstellt, mediaType, Region). The one live region is `useAnnounce` (K15),
 * mocked here to read what is said.
 *
 * Covers the combobox keyboard, adding and removing a group, the added terms
 * and date groups, the Exclude switch on an added group, the limit of five,
 * a field list that cannot be read, and "Edit search" re-creating the groups
 * of a saved search.
 */
import { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';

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
const IFinderAddFilter =
  require('../../../client/src/features/ifinder-browser/components/IFinderAddFilter').default;
const {
  matchingFieldsOf
} = require('../../../client/src/features/ifinder-browser/components/IFinderAddFilter');
const IFinderFacetPanel =
  require('../../../client/src/features/ifinder-browser/components/IFinderFacetPanel').default;
const { normalizeAddableFields } = require('../../../client/src/features/ifinder-browser/contract');
const {
  addedFacetIdsOf,
  reconcileAddedIds,
  toggleGroupValue
} = require('../../../client/src/features/ifinder-browser/filters');
const {
  useIFinderAddableFields
} = require('../../../client/src/features/ifinder-browser/hooks/useIFinderAddableFields');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const FIELDS = loadFixture('fields').items;
const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};
const DOCUMENT_TYPE = 'cust.documentType.keyword';

/** Let the mock's answers settle. */
const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

async function renderBrowser(props = {}) {
  const view = render(<IFinderBrowser destination={PROJECT} userId="user-a" {...props} />);
  await flush();
  return view;
}

async function search(query) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: query }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

/** Run the search the last change scheduled. */
async function settle() {
  act(() => jest.advanceTimersByTime(300));
  await flush();
}

const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);
const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);
const rail = () => screen.getAllByRole('region', { name: 'Filters' })[0];
const addButton = () => within(rail()).queryByRole('button', { name: 'Add filter' });
const combobox = () => within(rail()).getByRole('combobox', { name: 'Find a field' });
const fieldOptions = () => within(rail()).queryAllByRole('option');
const groupHeading = name =>
  within(rail())
    .getAllByRole('button', { name })
    .find(button => button.hasAttribute('aria-expanded'));

/** Open "+ Add filter" and choose the field whose label is `label`, with the keyboard. */
async function addField(label) {
  fireEvent.click(addButton());
  fireEvent.change(combobox(), { target: { value: label } });
  fireEvent.keyDown(combobox(), { key: 'Enter' });
  await flush();
}

beforeEach(() => {
  api.__control.reset();
  mockAnnounce.mockReset();
  sessionStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the field list (E8)', () => {
  test('Given the browser opens on contracts, then E8 is read once for it, with the language', async () => {
    await renderBrowser();
    expect(api.fetchIFinderAddableFields).toHaveBeenCalledTimes(1);
    expect(api.fetchIFinderAddableFields.mock.calls[0][0]).toMatchObject({
      profileId: 'contracts',
      lang: 'en'
    });
  });

  test('Given an E8 answer with entries the browser cannot use, then they are dropped and the order is kept', () => {
    expect(
      normalizeAddableFields({
        items: [
          { id: 'b.keyword', label: 'B', kind: 'terms' },
          { id: '', label: 'Empty', kind: 'terms' },
          { id: 'n', label: 'Number', kind: 'number' },
          { id: 'b.keyword', label: 'Again', kind: 'terms' },
          { id: 'a', kind: 'date' },
          'x'
        ]
      })
    ).toEqual({
      items: [
        { id: 'b.keyword', label: 'B', kind: 'terms' },
        { id: 'a', label: 'a', kind: 'date' }
      ]
    });
    expect(normalizeAddableFields(null)).toEqual({ items: [] });
  });

  test('Given the field list cannot be read, then no "+ Add filter" shows and the profile filters still work', async () => {
    api.__control.rejectNext('fetchIFinderAddableFields', 'upstream-error');
    await renderBrowser();
    await search('rahmenvertrag');
    expect(addButton()).toBeNull();
    fireEvent.click(within(rail()).getAllByRole('checkbox', { name: /^PDF/ })[0]);
    await settle();
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'] }
    ]);
  });
});

describe('"+ Add filter" is a combobox (APG combobox pattern)', () => {
  test('Given the rail, then "+ Add filter" comes after the last group; pressing it opens a focused filter field over a listbox of E8\'s fields, each with its field id as secondary text', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const button = addButton();
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const groups = within(rail())
      .getAllByRole('button')
      .filter(entry => entry.hasAttribute('aria-expanded'));
    expect(groups.at(-1)).toBe(button);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(combobox());
    expect(combobox().getAttribute('aria-expanded')).toBe('true');
    expect(combobox().getAttribute('aria-autocomplete')).toBe('list');
    const listbox = within(rail()).getByRole('listbox', { name: 'Fields to filter by' });
    expect(combobox().getAttribute('aria-controls')).toBe(listbox.id);
    expect(fieldOptions().map(option => option.textContent)).toEqual([
      `Dokumentart${DOCUMENT_TYPE}`,
      'ErstelltcreationDate',
      'mediaTypemediaType.keyword',
      'Regioncust.region.keyword'
    ]);
  });

  test('Given the popup, when ↓ and ↑ are pressed, then the active option moves and wraps (aria-activedescendant, aria-selected)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(addButton());
    const active = () => document.getElementById(combobox().getAttribute('aria-activedescendant'));
    expect(active().textContent).toContain('Dokumentart');
    fireEvent.keyDown(combobox(), { key: 'ArrowDown' });
    expect(active().textContent).toContain('Erstellt');
    expect(active().getAttribute('aria-selected')).toBe('true');
    expect(fieldOptions()[0].getAttribute('aria-selected')).toBe('false');
    fireEvent.keyDown(combobox(), { key: 'ArrowUp' });
    fireEvent.keyDown(combobox(), { key: 'ArrowUp' });
    expect(active().textContent).toContain('Region');
  });

  test('Given text typed, then the list narrows by label or field id; nothing matching says "No fields match"', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(addButton());
    fireEvent.change(combobox(), { target: { value: 'REG' } });
    expect(fieldOptions().map(option => option.textContent)).toEqual(['Regioncust.region.keyword']);
    fireEvent.change(combobox(), { target: { value: 'creation' } });
    expect(fieldOptions()).toHaveLength(1);
    fireEvent.change(combobox(), { target: { value: 'zzz' } });
    expect(fieldOptions()).toHaveLength(0);
    expect(within(rail()).getByText('No fields match')).toBeTruthy();
    expect(combobox().hasAttribute('aria-activedescendant')).toBe(false);
    expect(matchingFieldsOf(FIELDS, '  ')).toBe(FIELDS);
  });

  test('Given the popup, when Escape is pressed, then only the popup closes and focus returns to "+ Add filter"; nothing is added', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(addButton());
    fireEvent.keyDown(document, { key: 'Escape' });
    await flush();
    expect(within(rail()).queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(addButton());
    expect(addButton().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('region', { name: 'Filters' }).length).toBeGreaterThan(0);
  });

  test('Given the popup, when Tab is pressed, then it closes without taking focus back', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(addButton());
    fireEvent.keyDown(combobox(), { key: 'Tab' });
    await flush();
    expect(within(rail()).queryByRole('combobox')).toBeNull();
  });
});

describe('an added group', () => {
  test('Given "Dokumentart" chosen with Enter, then an open group comes last, its heading has focus, the addition is said, and the field leaves the list', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const before = searchCalls().length;
    await addField('Dokumentart');

    const heading = groupHeading('Dokumentart');
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(heading);
    expect(spoken()).toContain('Filter Dokumentart added.');
    // Adding a group searches nothing: it holds no filter yet.
    expect(searchCalls()).toHaveLength(before);
    const headings = within(rail())
      .getAllByRole('button')
      .filter(
        button => button.hasAttribute('aria-expanded') && !button.hasAttribute('aria-haspopup')
      )
      .map(button => button.textContent);
    expect(headings.at(-1)).toBe('Dokumentart');

    fireEvent.click(addButton());
    expect(fieldOptions().map(option => option.textContent)).not.toContain(
      `Dokumentart${DOCUMENT_TYPE}`
    );
  });

  test('Given an added terms group, then its values load through E4 at once, ticking one searches with that filter, the chip names the field, and its exclude toggle works on it (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Dokumentart');
    const valuesCall = api.searchIFinderFacetValues.mock.calls.find(
      ([request]) => request.facetId === DOCUMENT_TYPE
    );
    expect(valuesCall[0]).toMatchObject({ profileId: 'contracts', q: 'rahmenvertrag' });
    // The heading keeps focus: the values' filter field does not take it.
    expect(document.activeElement).toBe(groupHeading('Dokumentart'));

    fireEvent.click(within(rail()).getByRole('checkbox', { name: /^Vertrag/ }));
    await settle();
    expect(searchCalls().at(-1).filters).toEqual([{ facet: DOCUMENT_TYPE, values: ['Vertrag'] }]);
    expect(screen.getAllByRole('button', { name: /Dokumentart: Vertrag/ }).length).toBeGreaterThan(
      0
    );

    const exclude = within(rail()).getByRole('button', {
      name: 'Exclude ticked values',
      description: 'Dokumentart'
    });
    fireEvent.click(exclude);
    await settle();
    expect(exclude.getAttribute('aria-pressed')).toBe('true');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: DOCUMENT_TYPE, values: ['Vertrag'], exclude: true }
    ]);
    expect(spoken()).toContain('Dokumentart: results have none of the ticked values.');
  });

  test('Given an added date group, then it offers the presets, and "Last 30 days" sends a range on the field', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Erstellt');
    const group = groupHeading('Erstellt').closest('div.border-b');
    expect(
      within(group)
        .getAllByRole('radio')
        .map(radio => radio.labels[0].textContent)
    ).toEqual(['Any time', 'Last 7 days', 'Last 30 days', 'Last 12 months']);
    fireEvent.click(within(group).getByRole('radio', { name: 'Last 30 days' }));
    await settle();
    const filter = searchCalls().at(-1).filters[0];
    expect(filter.facet).toBe('creationDate');
    expect(filter.range.from).toEqual(expect.any(String));
  });

  test('Given an added group with a ticked value, when "Remove filter Dokumentart" is pressed, then the group and its filter go, the search runs without it, the removal is said, and "+ Add filter" has focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Dokumentart');
    fireEvent.click(within(rail()).getByRole('checkbox', { name: /^Vertrag/ }));
    await settle();

    fireEvent.click(within(rail()).getByRole('button', { name: 'Remove filter Dokumentart' }));
    await settle();
    expect(within(rail()).queryByRole('button', { name: 'Dokumentart' })).toBeNull();
    expect(searchCalls().at(-1).filters).toEqual([]);
    expect(spoken()).toContain('Filter Dokumentart removed.');
    expect(document.activeElement).toBe(addButton());
  });

  test('Given an added group without a ticked value, when it is removed, then nothing is searched', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Region');
    const before = searchCalls().length;
    fireEvent.click(within(rail()).getByRole('button', { name: 'Remove filter Region' }));
    await settle();
    expect(searchCalls()).toHaveLength(before);
  });

  test('Given an added group, when the last ticked value is unticked, then the group stays', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Dokumentart');
    const vertrag = () => within(rail()).getByRole('checkbox', { name: /^Vertrag/ });
    fireEvent.click(vertrag());
    await settle();
    fireEvent.click(vertrag());
    await settle();
    expect(searchCalls().at(-1).filters).toEqual([]);
    expect(groupHeading('Dokumentart')).toBeTruthy();
  });

  /** Switch the profile through the scope menu. */
  async function switchProfile(name) {
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name }));
    await flush();
  }

  test('Given an added group, when the profile is switched, then the group goes with it, and it does not come back on the return trip', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Region');
    await switchProfile('Angebote & Ausschreibungen');
    expect(within(rail()).queryByRole('button', { name: 'Region' })).toBeNull();

    // Back to contracts without adding a group in offers: the empty Region group of the
    // first visit is not shown again, and "+ Add filter" offers it again.
    await switchProfile(/^Verträge/);
    expect(within(rail()).queryByRole('button', { name: 'Region' })).toBeNull();
    fireEvent.click(addButton());
    expect(fieldOptions().map(option => option.textContent)).toContain('Regioncust.region.keyword');
  });

  test('Given an added group with a ticked value, when the profile is switched and switched back with "Switch back", then that group comes back with its filter, an empty one does not', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await addField('Dokumentart');
    fireEvent.click(within(rail()).getByRole('checkbox', { name: /^Vertrag/ }));
    await settle();
    await addField('Region');
    await switchProfile('Angebote & Ausschreibungen');
    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    await settle();
    expect(searchCalls().at(-1)).toMatchObject({
      profileId: 'contracts',
      filters: [{ facet: DOCUMENT_TYPE, values: ['Vertrag'] }]
    });
    expect(groupHeading('Dokumentart')).toBeTruthy();
    expect(within(rail()).queryByRole('button', { name: 'Region' })).toBeNull();
  });
});

describe('at most five added groups', () => {
  const MANY = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({
    id: `${id}.keyword`,
    label: id.toUpperCase(),
    kind: 'terms'
  }));

  test('Given five added groups, then the panel shows a note in place of "+ Add filter"', () => {
    render(
      <IFinderFacetPanel
        facets={[]}
        blocks={[]}
        filters={[]}
        onToggle={() => {}}
        onDatePreset={() => {}}
        onReset={() => {}}
        source="ifinder"
        busy={false}
        valuesContext={{ profileId: 'contracts', q: '' }}
        addedFacets={MANY.slice(0, 5)}
        addableFields={MANY.slice(5)}
        onAddFacet={() => {}}
        onRemoveFacet={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: 'Add filter' })).toBeNull();
    expect(screen.getByTestId('ifinder-add-filter-limit').textContent).toBe(
      'You can add up to 5 filters. Remove one to add another.'
    );
  });

  test('Given no field left to add, then "+ Add filter" is not shown', () => {
    const { container } = render(
      <IFinderAddFilter fields={[]} onAdd={() => {}} limitReached={false} max={5} />
    );
    expect(container.innerHTML).toBe('');
  });
});

describe('"Edit search" re-creates the added groups (saved search restore)', () => {
  test("Given a saved search with a filter on an added field, when the browser opens it, then the group is shown with its value ticked, after the profile's groups", async () => {
    await renderBrowser({
      start: {
        profile: 'contracts',
        query: 'rahmenvertrag',
        filters: [{ facet: DOCUMENT_TYPE, values: ['Vertrag'], labels: { Vertrag: 'Vertrag' } }],
        autoRun: true
      }
    });
    await flush();
    expect(searchCalls()[0].filters).toEqual([{ facet: DOCUMENT_TYPE, values: ['Vertrag'] }]);
    const heading = groupHeading('Dokumentart');
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(within(rail()).getByRole('checkbox', { name: /^Vertrag/ }).checked).toBe(true);
    expect(within(rail()).getByRole('button', { name: 'Remove filter Dokumentart' })).toBeTruthy();
  });

  test('Given filters, then the added facets are those E8 lists and the profile does not, once each, in filter order', () => {
    expect(
      addedFacetIdsOf(
        [
          { facet: 'cust.region.keyword', values: ['Nord'] },
          { facet: 'application.keyword', values: ['PDF'] },
          { facet: 'creationDate', range: { from: '2025-01-01' } },
          { facet: 'cust.region.keyword', values: ['Süd'], exclude: true },
          { facet: 'unknown', values: ['x'] }
        ],
        ['application.keyword'],
        [...FIELDS, { id: 'application.keyword', label: 'Dateityp', kind: 'terms' }]
      )
    ).toEqual(['cust.region.keyword', 'creationDate']);
  });
});

describe('review findings of PR #4270', () => {
  /** The panel with one added terms group and the given filters. */
  function renderAddedPanel(filters, { onToggle = () => {}, facets = [], extra = {} } = {}) {
    return render(
      <IFinderFacetPanel
        facets={facets}
        blocks={[]}
        filters={filters}
        onToggle={onToggle}
        onExcludeChange={() => true}
        onDatePreset={extra.onDatePreset ?? (() => {})}
        onReset={() => {}}
        source="ifinder"
        busy={false}
        valuesContext={{ profileId: 'contracts', q: '' }}
        addedFacets={[{ id: DOCUMENT_TYPE, label: 'Dokumentart', kind: 'terms' }]}
        addableFields={[]}
        onAddFacet={() => {}}
        onRemoveFacet={() => {}}
      />
    );
  }

  test('Given five empty added groups, when a filter on another added field comes back (Cancel), then an empty group makes room and the filtered one is never hidden', () => {
    expect(reconcileAddedIds(['a', 'b', 'c', 'd', 'e'], ['x'], 5)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'x'
    ]);
    // Empty groups go from the most recently added; groups with a filter stay.
    expect(reconcileAddedIds(['a', 'b', 'c', 'd', 'e'], ['e', 'x', 'y'], 5)).toEqual([
      'a',
      'b',
      'e',
      'x',
      'y'
    ]);
    // Under the limit nothing goes; an id already shown is not added twice.
    expect(reconcileAddedIds(['a'], ['a', 'x'], 5)).toEqual(['a', 'x']);
    // More filtered groups than the limit: none of them is hidden.
    expect(reconcileAddedIds(['a'], ['x', 'y'], 1)).toEqual(['x', 'y']);
  });

  test('Given a saved date range without a preset, then the group does not say "Any time": a checked "Custom" radio names the range, and "Any time" removes it', () => {
    const onDatePreset = jest.fn();
    render(
      <IFinderFacetPanel
        facets={[{ id: 'modificationDate', label: 'Geändert', kind: 'date', presets: ['30d'] }]}
        blocks={[]}
        filters={[{ facet: 'modificationDate', range: { from: '2025-01-01' } }]}
        onToggle={() => {}}
        onDatePreset={onDatePreset}
        onReset={() => {}}
        source="ifinder"
        busy={false}
        valuesContext={{ profileId: 'contracts', q: '' }}
      />
    );
    expect(screen.getByRole('radio', { name: 'Any time' }).checked).toBe(false);
    expect(screen.getByRole('radio', { name: 'Last 30 days' }).checked).toBe(false);
    const custom = screen.getByRole('radio', { name: 'Custom: since 2025-01-01' });
    expect(custom.checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Any time' }));
    expect(onDatePreset).toHaveBeenCalledWith('modificationDate', null);
  });

  test('Given a date group with a preset or no range, then no "Custom" radio shows', () => {
    const facets = [{ id: 'modificationDate', label: 'Geändert', kind: 'date', presets: ['30d'] }];
    const props = {
      facets,
      blocks: [],
      onToggle: () => {},
      onDatePreset: () => {},
      onReset: () => {},
      source: 'ifinder',
      busy: false,
      valuesContext: { profileId: 'contracts', q: '' }
    };
    const { rerender } = render(<IFinderFacetPanel {...props} filters={[]} />);
    expect(screen.getByRole('radio', { name: 'Any time' }).checked).toBe(true);
    expect(screen.queryByRole('radio', { name: /^Custom/ })).toBeNull();
    rerender(
      <IFinderFacetPanel
        {...props}
        filters={[{ facet: 'modificationDate', range: { from: '2026-11-13' }, preset: '30d' }]}
      />
    );
    expect(screen.getByRole('radio', { name: 'Last 30 days' }).checked).toBe(true);
    expect(screen.queryByRole('radio', { name: /^Custom/ })).toBeNull();
  });

  test('Given an added group with a ticked value E4 does not list, then it shows on top, ticked and without a count, and can be unticked; focus goes to the row in its place', async () => {
    function Stateful() {
      const [filters, setFilters] = useState([
        { facet: DOCUMENT_TYPE, values: ['Gutachten'], labels: { Gutachten: 'Gutachten' } }
      ]);
      return (
        <IFinderFacetPanel
          facets={[]}
          blocks={[]}
          filters={filters}
          onToggle={(facet, value, label) =>
            setFilters(current => toggleGroupValue(current, facet, value, label))
          }
          onDatePreset={() => {}}
          onReset={() => {}}
          source="ifinder"
          busy={false}
          valuesContext={{ profileId: 'contracts', q: '' }}
          addedFacets={[{ id: DOCUMENT_TYPE, label: 'Dokumentart', kind: 'terms' }]}
          addableFields={[]}
          onAddFacet={() => {}}
          onRemoveFacet={() => {}}
        />
      );
    }
    render(<Stateful />);
    await flush();
    const region = screen.getByRole('region', { name: 'Filters' });
    const boxes = within(region).getAllByRole('checkbox');
    expect(boxes[0]).toBe(screen.getByRole('checkbox', { name: 'Gutachten' }));
    expect(boxes[0].checked).toBe(true);
    expect(boxes[0].closest('label').textContent).toBe('Gutachten');
    expect(screen.getAllByRole('checkbox', { name: /^Gutachten/ })).toHaveLength(1);
    const next = boxes[1];
    act(() => boxes[0].focus());
    fireEvent.click(boxes[0]);
    expect(screen.queryByRole('checkbox', { name: 'Gutachten' })).toBeNull();
    expect(document.activeElement).toBe(next);
  });

  test('Given an excluding added group with an unlisted value, then that value is struck through and reads "not Gutachten"', async () => {
    renderAddedPanel([
      {
        facet: DOCUMENT_TYPE,
        values: ['Gutachten'],
        labels: { Gutachten: 'Gutachten' },
        exclude: true
      }
    ]);
    await flush();
    const box = screen.getByRole('checkbox', { name: 'not Gutachten' });
    expect(box.checked).toBe(true);
    expect(within(box.closest('label')).getByText('Gutachten').className).toContain('line-through');
  });

  test('Given E8 answers an empty list (the catalog could not be read), then it is not kept: the profile asks again when it comes back, and a non-empty list is kept', async () => {
    api.__control.resolveNext('fetchIFinderAddableFields', { items: [] });
    const { result, rerender } = renderHook(({ profileId }) => useIFinderAddableFields(profileId), {
      initialProps: { profileId: 'contracts' }
    });
    await flush();
    expect(result.current).toEqual({ items: [], status: 'ready' });
    rerender({ profileId: 'offers' });
    await flush();
    rerender({ profileId: 'contracts' });
    await flush();
    expect(api.fetchIFinderAddableFields).toHaveBeenCalledTimes(3);
    expect(result.current.items.length).toBeGreaterThan(0);
    // Now kept: back on contracts after offers, nothing is asked for it.
    rerender({ profileId: 'offers' });
    await flush();
    rerender({ profileId: 'contracts' });
    await flush();
    expect(
      api.fetchIFinderAddableFields.mock.calls.filter(
        ([request]) => request.profileId === 'contracts'
      )
    ).toHaveLength(2);
  });
});

describe('review of PR #4270: an empty group that makes room takes its Exclude mode with it', () => {
  const SIX = [1, 2, 3, 4, 5, 6].map(n => ({
    id: `cust.f${n}.keyword`,
    label: `F${n}`,
    kind: 'terms'
  }));
  const excludeOf = label =>
    within(rail()).getByRole('button', { name: 'Exclude ticked values', description: label });

  test('Given five empty added groups, the last set to Exclude, when Cancel brings back a filter on a sixth field, then that group goes and is not excluding when added again', async () => {
    api.__control.resolveNext('fetchIFinderAddableFields', { items: SIX });
    // The mock's search knows only the fixture's fields: the first page is answered as is.
    api.__control.resolveNext('searchIFinderDocuments', loadFixture('search-page1'));
    await renderBrowser({
      start: {
        profile: 'contracts',
        query: 'rahmenvertrag',
        filters: [{ facet: SIX[5].id, values: ['Vertrag'], labels: { Vertrag: 'Vertrag' } }],
        autoRun: true
      }
    });
    await flush();
    expect(groupHeading('F6')).toBeTruthy();

    // F6 goes with its filter (that search hangs), five empty groups come, F5 set to Exclude.
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(within(rail()).getByRole('button', { name: 'Remove filter F6' }));
    await flush();
    for (const field of SIX.slice(0, 5)) await addField(field.label);
    fireEvent.click(excludeOf('F5'));
    expect(excludeOf('F5').getAttribute('aria-pressed')).toBe('true');

    act(() => jest.advanceTimersByTime(5300));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await flush();
    // The shown list's filter on F6 is back with its group; F5, empty and added last, made room.
    expect(groupHeading('F6')).toBeTruthy();
    expect(within(rail()).queryByRole('button', { name: 'F5' })).toBeNull();

    fireEvent.click(within(rail()).getByRole('button', { name: 'Remove filter F6' }));
    await settle();
    await addField('F5');
    expect(excludeOf('F5').getAttribute('aria-pressed')).toBe('false');
  });
});

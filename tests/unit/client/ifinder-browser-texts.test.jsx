// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of the iFinder browser as real i18next renders them (frontend.md
 * 1.15; i18n review 1–3, 5–7, 9): numbers in the user's locale, the `_zero`
 * forms, one key per variant of the count line, the chip label, and the
 * wording of "Select all shown". `ifinder-browser-i18n.test.jsx` checks that
 * the keys exist; this suite checks what they say.
 */
import i18next from 'i18next';
import { render, screen } from '@testing-library/react';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => () => {}
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const {
  countTextOf
} = require('../../../client/src/features/ifinder-browser/components/IFinderResultsHeader');
const {
  chipLabelOf
} = require('../../../client/src/features/ifinder-browser/components/IFinderFilterChips');
const {
  FacetCheckbox
} = require('../../../client/src/features/ifinder-browser/components/IFinderFacetValues');
const { noticeTitleOf } = require('../../../client/src/features/ifinder-browser/errorStates');

/** `t` of the real i18next in `lng`, set up as the client sets it up (no HTML escaping). */
const tIn = lng => mockI18n.getFixedT(lng);

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false },
    parseMissingKeyHandler: key => `MISSING:${key}`
  });
});

afterEach(async () => {
  await mockI18n.changeLanguage('en');
});

describe('numbers in the user locale (i18n 5)', () => {
  test('Given 1234 results in German, then the count line reads "1.234 Treffer für „vertrag“ in Verträge"', () => {
    expect(countTextOf(tIn('de'), { q: 'vertrag', total: 1234, profileName: 'Verträge' })).toBe(
      '1.234 Treffer für „vertrag“ in Verträge'
    );
  });

  test('Given 1234 results in English, then the count line reads "1,234 results for "vertrag" in Contracts"', () => {
    expect(countTextOf(tIn('en'), { q: 'vertrag', total: 1234, profileName: 'Contracts' })).toBe(
      '1,234 results for "vertrag" in Contracts'
    );
  });

  test('Given rows 21–40 of 1234 in German, then "Showing" reads "21–40 von 1.234 angezeigt"', () => {
    expect(tIn('de')('ifinderBrowser.results.showing', { from: 21, to: 40, total: 1234 })).toBe(
      '21–40 von 1.234 angezeigt'
    );
  });

  test('Given the 1000 result limit, then the truncation note reads "the first 1,000" in English and "die ersten 1.000" in German', () => {
    expect(tIn('en')('ifinderBrowser.results.truncated', { max: 1000 })).toBe(
      'Only the first 1,000 results are shown. Narrow your search to find the others.'
    );
    expect(tIn('de')('ifinderBrowser.results.truncated', { max: 1000 })).toContain(
      'die ersten 1.000 Treffer'
    );
  });

  test('Given a facet value with 1234 documents in German, then its checkbox and its count say 1.234', async () => {
    await mockI18n.changeLanguage('de');
    render(
      <ul>
        <FacetCheckbox
          value={{ value: 'PDF', label: 'PDF', count: 1234 }}
          checked={false}
          onChange={() => {}}
        />
      </ul>
    );
    const box = screen.getByRole('checkbox');
    expect(box.getAttribute('aria-label')).toContain('1.234');
    expect(box.closest('label').textContent).toContain('1.234');
    expect(box.closest('label').textContent).not.toContain('1234');
  });
});

describe('a count of zero (i18n 1)', () => {
  test.each([['en'], ['de']])(
    'Given no selected document in %s, then "signed out" and "unavailable" do not talk about kept documents',
    lng => {
      const t = tIn(lng);
      expect(t('ifinderBrowser.states.signedOutBody', { count: 0 })).toBe(
        lng === 'en' ? 'Sign in again.' : 'Melden Sie sich erneut an.'
      );
      expect(t('ifinderBrowser.states.unavailableBody', { count: 0 })).not.toMatch(
        /kept|erhalten|\b0\b/
      );
    }
  );

  test('Given 3 selected documents, then "signed out" says they are kept in this tab', () => {
    expect(tIn('en')('ifinderBrowser.states.signedOutBody', { count: 3 })).toBe(
      'Sign in again. Your 3 selected documents are kept in this tab.'
    );
  });
});

describe('a browse without a query and a rate limit that is over (i18n 2, 3)', () => {
  test('Given a browse that found nothing, then it says "No documents in Verträge", without empty quotes', () => {
    expect(tIn('en')('ifinderBrowser.states.noResultsBrowse', { profile: 'Verträge' })).toBe(
      'No documents in Verträge'
    );
    expect(tIn('de')('ifinderBrowser.states.noResultsBrowse', { profile: 'Verträge' })).toBe(
      'Keine Dokumente in Verträge'
    );
  });

  test('Given a rate limit with 0 seconds left, then the title says "Try again now", not "in 0 s"', () => {
    expect(noticeTitleOf('rateLimited', { seconds: 0 }, tIn('en'))).toBe(
      'Too many searches in a short time. Try again now.'
    );
    expect(noticeTitleOf('rateLimited', { seconds: 0 }, tIn('de'))).toBe(
      'Zu viele Suchen in kurzer Zeit. Versuchen Sie es jetzt erneut.'
    );
  });

  test('Given a rate limit without a wait time, when its title is read, then it says "Try again now"', () => {
    // Given
    const t = tIn('en');
    const now = 'Too many searches in a short time. Try again now.';

    // When
    const titles = [
      noticeTitleOf('rateLimited', undefined, t),
      noticeTitleOf('rateLimited', {}, t),
      noticeTitleOf('rateLimited', { seconds: null }, t)
    ];

    // Then
    expect(titles).toEqual([now, now, now]);
  });

  test('Given a rate limit with seconds left, when its title is read, then it names the wait', () => {
    // Given
    const t = tIn('en');

    // When
    const title = noticeTitleOf('rateLimited', { seconds: 30 }, t);

    // Then
    expect(title).toBe('Too many searches in a short time. Try again in 30 s.');
  });
});

describe('one key per variant of the count line (i18n 6)', () => {
  test.each([
    ['en', { q: 'x', total: 1, profileName: 'P' }, '1 result for "x" in P'],
    ['en', { q: '', total: 1, profileName: 'P' }, '1 document in P'],
    ['en', { q: '', total: 143, profileName: 'P' }, '143 documents in P'],
    ['en', { q: '', total: 143, profileName: null }, '143 documents'],
    ['de', { q: '', total: 143, profileName: 'P' }, '143 Dokumente in P'],
    ['de', { q: 'x', total: 1, profileName: null }, '1 Treffer für „x“'],
    ['de', { q: '', total: 37, profileName: 'P', folder: ['Hosting'] }, '37 Dokumente in Hosting'],
    [
      'de',
      { q: '', total: 37, profileName: 'P', folder: ['Hosting'], folderExcluded: true },
      '37 Dokumente außerhalb von Hosting'
    ],
    [
      'en',
      { q: '', total: 1, profileName: 'P', folder: ['Hosting'], folderExcluded: true },
      '1 document outside Hosting'
    ]
  ])('Given %s and %j, then the line reads %s', (lng, result, text) => {
    expect(countTextOf(tIn(lng), result)).toBe(text);
  });
});

describe('the chip label and "Select all shown" (i18n 7, 9)', () => {
  test('Given a chip, then its label is "<facet>: <value>" in both languages', () => {
    const chip = { facet: 'application.keyword', label: 'PDF' };
    expect(chipLabelOf(tIn('en'), chip, () => 'File type')).toBe('File type: PDF');
    expect(chipLabelOf(tIn('de'), chip, () => 'Dateityp')).toBe('Dateityp: PDF');
  });

  test('Given the select-all button, then it says "Select all shown" / "Alle angezeigten auswählen"', () => {
    expect(tIn('en')('ifinderBrowser.results.selectPage')).toBe('Select all shown');
    expect(tIn('de')('ifinderBrowser.results.selectPage')).toBe('Alle angezeigten auswählen');
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The document text of the preview as a keyboard-reachable region (decision
 * of the coordinator, 2026-12-03; axe `scrollable-region-focusable`, WCAG
 * 2.1.1 / 2.4.7), with the real `TextPassageViewer` of a text-only project
 * document:
 *   - the scroll container is a `region` named "Document text", in the Tab
 *     order, with the keys that step through the highlights and a visible
 *     focus ring;
 *   - once the text has loaded it takes the focus from the panel;
 *   - Enter / Shift+Enter on it step through the highlights.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  fetchIntegrationFileContent: () =>
    Promise.resolve({
      data: 'The tenant may terminate. Notice is three months. The tenant may terminate early.'
    }),
  fetchIntegrationFileMetadata: () => Promise.resolve({})
}));
// pdf.js and the API client behind it do not load in jest; a text-only
// document never reaches the PDF viewer.
jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => ({
  __esModule: true,
  default: () => null
}));

const DocumentPreviewModal =
  require('../../../client/src/features/documentPreview/components/DocumentPreviewModal').default;
const TextPassageViewer =
  require('../../../client/src/features/documentPreview/components/TextPassageViewer').default;
const {
  nextMatchIndex
} = require('../../../client/src/features/documentPreview/utils/documentTextRegion');

/** A project item kept as text only: the preview shows it in text mode. */
const TEXT_SOURCE = { provider: 'project', ref: { id: 'itm_1' }, provenance: { kind: 'upload' } };

describe('Document text region', () => {
  test('Given a text-only document, when it has loaded, then its text is a named, focusable region that holds the focus', async () => {
    const { unmount } = render(
      <DocumentPreviewModal
        source={TEXT_SOURCE}
        title="Lease.txt"
        passages={['The tenant may terminate']}
        onClose={jest.fn()}
      />
    );
    // While the text loads, the panel holds the focus.
    expect(screen.getByRole('dialog', { name: 'Lease.txt' })).toHaveFocus();
    await act(async () => {});
    const region = within(screen.getByRole('dialog', { name: 'Lease.txt' })).getByRole('region', {
      name: 'Document text'
    });
    expect(region).toHaveFocus();
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveAttribute('aria-keyshortcuts', 'Enter Shift+Enter');
    expect(region).toHaveClass('focus-visible:ring-2', 'ring-inset', 'ring-indigo-500');
    expect(region).toContainElement(screen.getByTestId('text-passage-viewer'));
    unmount();
  });

  test('Given focus on the document text, when Enter / Shift+Enter is pressed, then the highlights step forward and back', async () => {
    const { unmount } = render(
      <DocumentPreviewModal
        source={TEXT_SOURCE}
        title="Lease.txt"
        passages={['The tenant may terminate', 'Notice is three months']}
        onClose={jest.fn()}
      />
    );
    await act(async () => {});
    const dialog = screen.getByRole('dialog', { name: 'Lease.txt' });
    const region = within(dialog).getByRole('region', { name: 'Document text' });
    expect(within(dialog).getByText('1 of 2')).toBeInTheDocument();
    fireEvent.keyDown(region, { key: 'Enter' });
    expect(within(dialog).getByText('2 of 2')).toBeInTheDocument();
    fireEvent.keyDown(region, { key: 'Enter', shiftKey: true });
    expect(within(dialog).getByText('1 of 2')).toBeInTheDocument();
    unmount();
  });

  test('Given a regionRef object, then the viewer hands it its scroll container', () => {
    const regionRef = { current: null };
    const { unmount } = render(
      <TextPassageViewer
        text="Alpha beta"
        passages={['beta']}
        controlRef={{ current: null }}
        onStateChange={jest.fn()}
        regionRef={regionRef}
      />
    );
    expect(regionRef.current).toBe(screen.getByRole('region', { name: 'Document text' }));
    unmount();
    expect(regionRef.current).toBeNull();
  });
});

describe('nextMatchIndex', () => {
  test.each([
    [0, 12, 1, 1],
    [11, 12, 1, 0],
    [0, 12, -1, 11],
    [-1, 3, 1, 0],
    [-1, 3, -1, 1],
    [0, 0, 1, -1]
  ])('from %i of %i, a step of %i lands on %i', (current, total, delta, expected) => {
    expect(nextMatchIndex(current, total, delta)).toBe(expected);
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `DocumentPreviewModal` as a modal dialog in the shared overlay stack (plan
 * K14, frontend concept C4 / F1): Escape reaches the preview only while it is
 * the topmost overlay, so opened from inside a `Modal` (the "Add item"
 * dialog) one Escape closes the preview and leaves the dialog open. The
 * preview is a named `role="dialog"` with `aria-modal`, takes focus, and
 * gives focus back to the element that opened it.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from 'react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// The document never arrives: the preview stays on its loading state, which
// is all these tests need.
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  fetchIntegrationFileContent: () => new Promise(() => {})
}));
jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => ({
  __esModule: true,
  default: () => <div data-testid="pdf-viewer" />
}));

const DocumentPreviewModal =
  require('../../../client/src/features/documentPreview/components/DocumentPreviewModal').default;
const Modal = require('../../../client/src/shared/components/Modal').default;
const { getOpenOverlayCount } = require('../../../client/src/shared/hooks/useOverlayStack');

const SOURCE = { provider: 'ifinder', ref: { id: 'doc-1' } };

/** Lets the focus trap's queued focus restoration run. */
const flush = () => act(async () => {});

/** A dialog with a button that opens the preview inside it. */
function PreviewInsideModal({ onModalClose }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <Modal isOpen onClose={onModalClose} labelledBy="host-title">
      <h3 id="host-title">Add item</h3>
      <button type="button" onClick={() => setPreviewOpen(true)}>
        Preview Lease.pdf
      </button>
      {previewOpen && (
        <DocumentPreviewModal
          source={SOURCE}
          title="Lease.pdf"
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </Modal>
  );
}

/** A page with a button that opens the preview on its own. */
function PreviewOnPage() {
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setPreviewOpen(true)}>
        Preview Lease.pdf
      </button>
      {previewOpen && (
        <DocumentPreviewModal
          source={SOURCE}
          title="Lease.pdf"
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </>
  );
}

/** Focuses the opener and clicks it, as a keyboard user would. */
function openPreview() {
  const opener = screen.getByRole('button', { name: 'Preview Lease.pdf' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

afterEach(() => {
  expect(getOpenOverlayCount()).toBe(0);
});

describe('DocumentPreviewModal in the overlay stack', () => {
  test('Given a DocumentPreviewModal opened from inside a Modal, when Escape is pressed once, then only the preview closes and focus returns to the opener', async () => {
    const onModalClose = jest.fn();
    const { unmount } = render(<PreviewInsideModal onModalClose={onModalClose} />);
    expect(getOpenOverlayCount()).toBe(1);
    const opener = openPreview();
    expect(screen.getByRole('dialog', { name: 'Lease.pdf' })).toBeInTheDocument();
    expect(getOpenOverlayCount()).toBe(2);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Lease.pdf' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add item' })).toBeInTheDocument();
    expect(getOpenOverlayCount()).toBe(1);
    expect(onModalClose).not.toHaveBeenCalled();
    await flush();
    expect(opener).toHaveFocus();

    // The next Escape belongs to the dialog.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onModalClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('Given an open preview, then it is a modal dialog named by its title that holds the focus', () => {
    const { unmount } = render(<PreviewOnPage />);
    openPreview();
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    expect(preview).toHaveAttribute('aria-modal', 'true');
    expect(preview).toHaveFocus();
    unmount();
  });

  test('Given a preview opened on the page, when Escape is pressed, then it closes and focus returns to the opener', async () => {
    const { unmount } = render(<PreviewOnPage />);
    const opener = openPreview();
    expect(getOpenOverlayCount()).toBe(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getOpenOverlayCount()).toBe(0);
    await flush();
    expect(opener).toHaveFocus();
    unmount();
  });

  test('Given an open preview, when the close button is used, then focus returns to the opener', async () => {
    const { unmount } = render(<PreviewOnPage />);
    const opener = openPreview();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await flush();
    expect(opener).toHaveFocus();
    unmount();
  });

  test('Given an open preview, when an Escape arrives that another handler already consumed, then the preview stays open', () => {
    // The overlay stack leaves a consumed Escape (`defaultPrevented`, e.g. a
    // listbox closing its popup) alone; the old document listener did not.
    const { unmount } = render(<PreviewOnPage />);
    openPreview();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    event.preventDefault();
    act(() => {
      document.dispatchEvent(event);
    });
    expect(screen.getByRole('dialog', { name: 'Lease.pdf' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    unmount();
  });
});

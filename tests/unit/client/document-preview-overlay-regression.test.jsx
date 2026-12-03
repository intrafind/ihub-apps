// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Regression watch for `DocumentPreviewModal` after it moved into the shared
 * overlay stack (plan K14 and 5.2 S6b PR 1; frontend concept F1). What the
 * preview did before must still work, wherever it is opened:
 *   - once loaded, focus is on the document text region, where Enter /
 *     Shift+Enter step through the highlights (each step is announced), and
 *     Enter on a control is left alone;
 *   - a click beside the panel closes it, a click on the panel does not, and
 *     a click inside the panel does not bubble to the React parent;
 *   - the title is a level-2 heading; the step buttons name their keys;
 *   - two previews, or a preview over a dirty or nested `Modal` or a `Drawer`,
 *     close one layer per Escape, top first, and only the top preview takes Enter;
 *   - Tab stays inside the preview, even when it is opened from inside a Modal;
 *   - the project page's caller (`useProjectItemDocumentActions`) gets the
 *     same Escape and focus return.
 * The chat caller (`AnswerSources`) is covered in answer-sources.test.jsx.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AnnouncerProvider } from '../../../client/src/shared/announce/AnnouncerProvider';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { useState } from 'react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
// The PDF arrives at once; the viewer below stands in for pdf.js.
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  fetchIntegrationFileContent: () => Promise.resolve({ data: new ArrayBuffer(8) }),
  fetchIntegrationFileMetadata: () => Promise.resolve({})
}));

/**
 * The match controls of every viewer on screen, by the first passage it
 * highlights (`mockViewers.get('alpha').nextMatch`).
 */
const mockViewers = new Map();
jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => {
  const { useEffect: useMockEffect } = require('react');
  const {
    documentTextRegionProps
  } = require('../../../client/src/features/documentPreview/utils/documentTextRegion');
  return {
    __esModule: true,
    // Like the real viewer, the stub's scroll container is the "Document
    // text" region it hands to the preview through `regionRef`.
    default: function PdfPassageViewerStub({ passages, controlRef, onStateChange, regionRef }) {
      // Keyed on the passage text: the host passes a new array on every render.
      const first = passages[0];
      useMockEffect(() => {
        const control = { nextMatch: jest.fn(), previousMatch: jest.fn() };
        controlRef.current = control;
        mockViewers.set(first, control);
        onStateChange({ loading: false, numPages: 2, totalMatches: 3, currentMatch: 0 });
      }, [controlRef, onStateChange, first]);
      return (
        <div
          ref={regionRef}
          {...documentTextRegionProps((key, fallback) => fallback)}
          data-testid="pdf-viewer"
        >
          PDF
        </div>
      );
    }
  };
});

const DocumentPreviewModal =
  require('../../../client/src/features/documentPreview/components/DocumentPreviewModal').default;
const Modal = require('../../../client/src/shared/components/Modal').default;
const Drawer = require('../../../client/src/shared/components/Drawer').default;
const {
  useProjectItemDocumentActions
} = require('../../../client/src/features/projects/components/ProjectItemDocumentActions');
const { getOpenOverlayCount } = require('../../../client/src/shared/hooks/useOverlayStack');

const SOURCE = { provider: 'ifinder', ref: { id: 'doc-1' } };
const OTHER_SOURCE = { provider: 'ifinder', ref: { id: 'doc-2' } };

/** Lets the PDF load and the focus trap's queued restoration run. */
const flush = () => act(async () => {});

/**
 * A button that opens a preview of `title`, highlighting `passage`.
 *
 * @param {{title: string, passage: string, source?: Object}} props
 */
function PreviewButton({ title, passage, source = SOURCE }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Preview {title}
      </button>
      {open && (
        <DocumentPreviewModal
          source={source}
          title={title}
          passages={[passage]}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Focuses the opener and clicks it, as a keyboard user would. */
async function openPreview(title) {
  const opener = screen.getByRole('button', { name: `Preview ${title}` });
  opener.focus();
  fireEvent.click(opener);
  await flush();
  return opener;
}

afterEach(() => {
  mockViewers.clear();
  expect(getOpenOverlayCount()).toBe(0);
});

/** The document text region of the preview named `title`. */
const documentText = title =>
  within(screen.getByRole('dialog', { name: title })).getByRole('region', {
    name: 'Document text'
  });

describe('DocumentPreviewModal regression: highlights and pointer', () => {
  // Decision (coordinator, 2026-12-03): the loaded document text is the
  // initial focus (axe scrollable-region-focusable), not the panel.
  test('Given an open preview with focus on the document text, when Enter / Shift+Enter is pressed, then it steps to the next / previous highlight', async () => {
    const { unmount } = render(<PreviewButton title="Lease.pdf" passage="alpha" />);
    await openPreview('Lease.pdf');
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    const region = documentText('Lease.pdf');
    expect(region).toHaveFocus();
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveAttribute('aria-keyshortcuts', 'Enter Shift+Enter');
    expect(within(preview).getByText('1 of 3')).toBeInTheDocument();

    fireEvent.keyDown(region, { key: 'Enter' });
    expect(mockViewers.get('alpha').nextMatch).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(region, { key: 'Enter', shiftKey: true });
    expect(mockViewers.get('alpha').previousMatch).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('Given an open preview, when Enter steps to a highlight, then the position is said through the page’s one live region', async () => {
    const { unmount } = render(
      <AnnouncerProvider>
        <PreviewButton title="Lease.pdf" passage="alpha" />
      </AnnouncerProvider>
    );
    await openPreview('Lease.pdf');
    expect(screen.getByTestId('announcer')).toHaveTextContent('');
    fireEvent.keyDown(documentText('Lease.pdf'), { key: 'Enter' });
    // The viewer is on 1 of 3: the step lands on the second highlight.
    expect(screen.getByTestId('announcer')).toHaveTextContent('2 of 3');
    // No live region of its own (K15): the announcer is the only one.
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1);
    unmount();
  });

  test('Given an open preview, when the previous-highlight button is used, then it steps back and says where it landed', async () => {
    const { unmount } = render(
      <AnnouncerProvider>
        <PreviewButton title="Lease.pdf" passage="alpha" />
      </AnnouncerProvider>
    );
    await openPreview('Lease.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Previous highlight' }));
    expect(mockViewers.get('alpha').previousMatch).toHaveBeenCalledTimes(1);
    // From 1 of 3 one back wraps to the last highlight.
    expect(screen.getByTestId('announcer')).toHaveTextContent('3 of 3');
    unmount();
  });

  test('Given an open preview, then its title is a level-2 heading and the step buttons name their keys', async () => {
    const { unmount } = render(<PreviewButton title="Lease.pdf" passage="alpha" />);
    await openPreview('Lease.pdf');
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    expect(within(preview).getByRole('heading', { level: 2, name: 'Lease.pdf' })).toHaveClass(
      'text-sm',
      'font-semibold',
      'truncate'
    );
    expect(within(preview).getByRole('button', { name: 'Next highlight' })).toHaveAttribute(
      'title',
      'Next highlight (Enter)'
    );
    expect(within(preview).getByRole('button', { name: 'Previous highlight' })).toHaveAttribute(
      'title',
      'Previous highlight (Shift+Enter)'
    );
    unmount();
  });

  test('Given a preview inside a clickable parent, when the panel or the backdrop is clicked, then the click does not reach the parent', async () => {
    const onParentClick = jest.fn();
    const { unmount } = render(
      <div onClick={onParentClick}>
        <PreviewButton title="Lease.pdf" passage="alpha" />
      </div>
    );
    await openPreview('Lease.pdf');
    onParentClick.mockClear();
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    fireEvent.click(within(preview).getByRole('heading', { name: 'Lease.pdf' }));
    fireEvent.click(documentText('Lease.pdf'));
    fireEvent.click(preview);
    expect(onParentClick).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Lease.pdf' })).toBeInTheDocument();
    // The backdrop closes the preview, and its click stays inside too.
    fireEvent.click(preview.previousElementSibling);
    expect(screen.queryByRole('dialog', { name: 'Lease.pdf' })).not.toBeInTheDocument();
    expect(onParentClick).not.toHaveBeenCalled();
    unmount();
  });

  test('Given focus on a control of the preview, when Enter is pressed, then the highlights do not move (the control keeps Enter)', async () => {
    const { unmount } = render(<PreviewButton title="Lease.pdf" passage="alpha" />);
    await openPreview('Lease.pdf');
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    expect(fireEvent.keyDown(close, { key: 'Enter' })).toBe(true);
    expect(mockViewers.get('alpha').nextMatch).not.toHaveBeenCalled();
    unmount();
  });

  test('Given an open preview, when the area beside the panel is clicked, then it closes and focus returns to the opener', async () => {
    const { unmount } = render(<PreviewButton title="Lease.pdf" passage="alpha" />);
    const opener = await openPreview('Lease.pdf');
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    // A click on the panel itself (its header text, the document) keeps it open.
    fireEvent.click(within(preview).getByText('Lease.pdf'));
    fireEvent.click(within(preview).getByTestId('pdf-viewer'));
    expect(screen.getByRole('dialog', { name: 'Lease.pdf' })).toBeInTheDocument();

    const backdrop = preview.previousElementSibling;
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog', { name: 'Lease.pdf' })).not.toBeInTheDocument();
    await flush();
    expect(opener).toHaveFocus();
    unmount();
  });
});

describe('DocumentPreviewModal regression: stacked layers', () => {
  test('Given two previews open, when Escape is pressed, then only the later one closes, and only the top one takes Enter', async () => {
    const { unmount } = render(
      <>
        <PreviewButton title="Lease.pdf" passage="alpha" />
        <PreviewButton title="Offer.pdf" passage="beta" source={OTHER_SOURCE} />
      </>
    );
    await openPreview('Lease.pdf');
    await openPreview('Offer.pdf');
    expect(getOpenOverlayCount()).toBe(2);

    fireEvent.keyDown(document.activeElement, { key: 'Enter' });
    expect(mockViewers.get('beta').nextMatch).toHaveBeenCalledTimes(1);
    expect(mockViewers.get('alpha').nextMatch).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Offer.pdf' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Lease.pdf' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Lease.pdf' }), { key: 'Enter' });
    expect(mockViewers.get('alpha').nextMatch).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();
  });

  test('Given a preview opened from a Modal with unsaved input, when Escape is pressed, then only the preview closes and no discard question appears', async () => {
    const onClose = jest.fn();
    const { unmount } = render(
      <Modal isOpen isDirty dirtyTitle="Add item" onClose={onClose} labelledBy="host">
        <h3 id="host">Add item</h3>
        <PreviewButton title="Lease.pdf" passage="alpha" />
      </Modal>
    );
    await openPreview('Lease.pdf');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Lease.pdf' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // The next Escape is the dialog's, which asks first.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('alertdialog', { name: 'Discard changes?' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('Given a preview opened from a Modal inside another Modal, when Escape is pressed three times, then the layers close one at a time, top first', async () => {
    function Nested() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(true);
      return (
        <Modal isOpen={outer} onClose={() => setOuter(false)} labelledBy="outer">
          <h3 id="outer">Outer</h3>
          <Modal isOpen={inner} onClose={() => setInner(false)} labelledBy="inner">
            <h3 id="inner">Inner</h3>
            <PreviewButton title="Lease.pdf" passage="alpha" />
          </Modal>
        </Modal>
      );
    }
    const { unmount } = render(<Nested />);
    await openPreview('Lease.pdf');
    expect(getOpenOverlayCount()).toBe(3);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Lease.pdf' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Inner' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Inner' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();
  });

  test('Given a preview opened from a Drawer, when Escape is pressed, then only the preview closes', async () => {
    function InDrawer() {
      const [open, setOpen] = useState(true);
      return (
        <Drawer isOpen={open} onClose={() => setOpen(false)} title="Sources">
          <PreviewButton title="Lease.pdf" passage="alpha" />
        </Drawer>
      );
    }
    const { unmount } = render(<InDrawer />);
    await openPreview('Lease.pdf');
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Lease.pdf' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Sources' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument();
    unmount();
  });
});

describe('DocumentPreviewModal regression: Tab stays inside the preview', () => {
  // jsdom has no layout; give elements a box so the focus traps see them.
  const layoutProps = ['offsetWidth', 'offsetHeight', 'offsetParent'];
  const originals = {};
  beforeAll(() => {
    for (const prop of layoutProps) {
      originals[prop] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
    }
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 100
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get: () => 20
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get() {
        return this.parentNode;
      }
    });
  });
  afterAll(() => {
    for (const prop of layoutProps) {
      if (originals[prop]) Object.defineProperty(HTMLElement.prototype, prop, originals[prop]);
    }
  });

  test('Given a preview opened from inside a Modal, when Tab and Shift+Tab go round, then focus never leaves the preview', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <Modal isOpen onClose={jest.fn()} labelledBy="host">
        <h3 id="host">Add item</h3>
        <button type="button">Control of the dialog below</button>
        <PreviewButton title="Lease.pdf" passage="alpha" />
      </Modal>
    );
    await openPreview('Lease.pdf');
    const preview = screen.getByRole('dialog', { name: 'Lease.pdf' });
    expect(documentText('Lease.pdf')).toHaveFocus();

    // Shift+Tab from the panel itself (it holds the focus while the document
    // loads) goes to its last stop, the document text below the toolbar.
    preview.focus();
    await user.tab({ shift: true });
    expect(documentText('Lease.pdf')).toHaveFocus();
    // The toolbar's last control comes right before it.
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();

    const visited = [];
    for (let step = 0; step < 12; step += 1) {
      await user.tab();
      visited.push(document.activeElement);
    }
    for (let step = 0; step < 12; step += 1) {
      await user.tab({ shift: true });
      visited.push(document.activeElement);
    }
    for (const element of visited) expect(preview).toContainElement(element);
    expect(screen.getByRole('button', { name: 'Control of the dialog below' })).not.toHaveFocus();
    unmount();
  });
});

describe('DocumentPreviewModal regression: the project page caller', () => {
  function ProjectItemsHarness() {
    const { onDocumentAction, dialogs } = useProjectItemDocumentActions('prj_1');
    const item = { id: 'itm_1', kind: 'ifinder-document', name: 'Lease.pdf' };
    return (
      <>
        <button type="button" onClick={() => onDocumentAction('previewDocument', item)}>
          Preview Lease.pdf
        </button>
        {dialogs}
      </>
    );
  }

  test('Given a preview opened from a project item, when Escape is pressed, then it closes and focus returns to the opener', async () => {
    const { unmount } = render(<ProjectItemsHarness />);
    const opener = screen.getByRole('button', { name: 'Preview Lease.pdf' });
    opener.focus();
    await act(async () => {
      fireEvent.click(opener);
    });
    const preview = await screen.findByRole('dialog', { name: 'Lease.pdf' });
    expect(preview).toHaveAttribute('aria-modal', 'true');
    await flush();
    expect(within(preview).getByRole('region', { name: 'Document text' })).toHaveFocus();

    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await flush();
    expect(opener).toHaveFocus();
    unmount();
  });
});

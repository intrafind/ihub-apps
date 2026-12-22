/**
 * Everything an answer found, in the chat (issue #2637) — web pages and
 * documents alike, whichever integration found them:
 *  - every citation scheme becomes the same numbered badge: links to a source
 *    (`[n](url)`, a document's deep link) and iAssistant's `<cite>` markers;
 *    other links stay links (utils/sourceCitationTransformer.js);
 *  - hovering or focusing a badge highlights its passage and its card, a click
 *    or tap (or Enter on a badge without a link) opens the sources panel on
 *    that card and pins the highlight (StreamingMarkdown, sourcesStore);
 *  - the panel lists what the answer cites (or, when it cites nothing, what
 *    was read for it) and what it only considered, with one card design for
 *    pages and documents, and no list without sources (AnswerSources);
 *  - a reopened chat restores the sources (transformStoredMessage);
 *  - the model picker marks the models web search works with.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { resolveCitations } from '../../../shared/sources/index.js';
import {
  applyCitationHighlight,
  transformSourceCitations
} from '../../../client/src/utils/sourceCitationTransformer';
import StreamingMarkdown from '../../../client/src/features/chat/components/StreamingMarkdown';
import AnswerSources, {
  CitedSources,
  ReadSources
} from '../../../client/src/features/chat/components/AnswerSources';
import ModelSelector from '../../../client/src/features/chat/components/ModelSelector';
import {
  _resetSourcesStore,
  closeSources,
  currentCitationHighlight,
  useSourcesState
} from '../../../client/src/features/chat/sources/sourcesStore';
import {
  answerScopeLabel,
  originNounOf,
  originSummaryOf,
  scopeLabelOf,
  sourceScopesOf
} from '../../../client/src/features/chat/sources/sourcesView';
import { modelSupportsWebSearch } from '../../../client/src/features/chat/webSearch';
import { transformStoredMessage } from '../../../client/src/features/chat/hooks/useChatMessages';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, defaultOrOptions, maybeOptions) => {
      const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions || {};
      if (typeof defaultOrOptions !== 'string') {
        return options.count !== undefined ? `${key}:${options.count}` : key;
      }
      return Object.entries(options).reduce(
        (text, [name, value]) => text.replace(`{{${name}}}`, value),
        defaultOrOptions
      );
    }
  })
}));

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));

jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  __esModule: true,
  fetchIntegrationFileContent: jest.fn(),
  fetchIntegrationFileMetadata: jest.fn(() => Promise.resolve({}))
}));

// pdf.js and the API client behind it do not load in jest; the preview's
// viewer is not what these tests look at.
jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/features/workflows/components/AppSelectionModal', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));

const langdock = {
  id: 'url:langdock.com',
  provider: 'web',
  kind: 'page',
  url: 'https://langdock.com/',
  title: 'Langdock | The Platform for AI Adoption',
  snippet: 'Langdock enables you to roll out AI safely.',
  favicon: 'https://imgs.search.brave.com/langdock.png',
  publishedDate: '2026-09-01T00:00:00.000Z',
  private: false
};
const docs = {
  id: 'url:docs.langdock.com',
  provider: 'web',
  kind: 'page',
  url: 'https://docs.langdock.com/',
  title: 'Docs',
  read: { ok: true, words: 812, truncated: true },
  private: false
};
const yc = {
  id: 'url:ycombinator.com/companies/langdock',
  provider: 'web',
  kind: 'page',
  url: 'https://www.ycombinator.com/companies/langdock',
  title: 'Langdock | Y Combinator',
  private: false
};
const contract = {
  id: 'ifinder:sp-7f3a9c11',
  provider: 'ifinder',
  kind: 'document',
  title: 'Supplier contract ACME',
  url: 'https://sp.example/sites/legal/acme.pdf',
  site: 'SharePoint',
  fileName: 'acme.pdf',
  type: 'PDF',
  ref: { id: 'sp-7f3a9c11', scope: 'sales' },
  passages: [
    { text: 'The notice period is three months.', marker: 's:3' },
    { text: 'Either party may terminate in writing.', marker: 's:4' }
  ],
  markers: ['r:1'],
  private: true
};
const minutes = {
  id: 'ifinder:fs-1234abcd',
  provider: 'ifinder',
  kind: 'document',
  title: 'Board minutes',
  ref: { id: 'fs-1234abcd', scope: 'sales' },
  markers: ['r:2'],
  private: true
};

const sources = {
  queries: ['what is langdock'],
  items: [langdock, docs, yc, contract, minutes]
};
const answer =
  'Langdock is an AI platform for companies [1](https://langdock.com/).\n\n' +
  'Read [the documentation](https://docs.langdock.com/) for details. ' +
  'The notice period is three months <cite type="s">3</cite>. ' +
  'Unrelated [link](https://elsewhere.example/).';

const citationsFor = (content = answer) => {
  const view = resolveCitations(content, sources);
  return {
    view,
    citations: {
      messageKey: 'msg-1',
      numberOfUrl: view.numberOfUrl,
      numberOfMarker: view.numberOfMarker,
      byNumber: new Map(view.cited.map(source => [source.n, source]))
    }
  };
};

beforeEach(() => {
  act(() => _resetSourcesStore());
});

describe('transformSourceCitations', () => {
  const { citations } = citationsFor();

  test('replaces a marker link with a numbered badge and keeps worded links', () => {
    const html = transformSourceCitations(
      '<p>AI platform <a href="https://langdock.com/">1</a>.</p>' +
        '<p>Read <a href="https://docs.langdock.com/">the documentation</a>.</p>',
      citations
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const badges = doc.querySelectorAll('a.source-citation');
    expect([...badges].map(b => b.textContent)).toEqual(['1', '2']);
    expect(badges[0].getAttribute('data-source-citation')).toBe('1');
    // The worded link stays, the badge follows it.
    expect(
      doc.querySelector('a[href="https://docs.langdock.com/"]:not(.source-citation)').textContent
    ).toBe('the documentation');
  });

  test('turns iAssistant markers into the same badges, numbered with the rest', () => {
    const html = transformSourceCitations(
      '<p>Three months <cite type="s">3</cite>, see also <cite type="r">2</cite> and <cite type="r">9</cite>.</p>',
      citationsFor(
        'Langdock [1](https://langdock.com/). Docs [2](https://docs.langdock.com/). ' +
          'Three months <cite type="s">3</cite>, see <cite type="r">2</cite>.'
      ).citations
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const badges = [...doc.querySelectorAll('a.source-citation')];
    // Passage 3 belongs to the contract (cited third), result 2 is the minutes (fourth).
    expect(badges.map(b => b.textContent)).toEqual(['3', '4']);
    // The contract has a link to open; the minutes do not: that badge is a button.
    expect(badges[0].getAttribute('href')).toBe('https://sp.example/sites/legal/acme.pdf');
    expect(badges[1].hasAttribute('href')).toBe(false);
    expect(badges[1].getAttribute('role')).toBe('button');
    expect(badges[1].getAttribute('tabindex')).toBe('0');
    // A marker no source carries stays as the model wrote it.
    expect(doc.querySelector('cite[type="r"]').textContent).toBe('9');
  });

  test('leaves links to anything the answer did not find alone', () => {
    const input = '<p><a href="https://elsewhere.example/">1</a></p>';
    expect(transformSourceCitations(input, citations)).toBe(input);
  });

  test('turns ([host](url), [host](url)) into a run of badges', () => {
    const html = transformSourceCitations(
      '<p>Claim (<a href="https://langdock.com/?utm_source=openai">langdock.com</a>, <a href="https://docs.langdock.com/">docs.langdock.com</a>).</p>',
      citations
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('p').textContent).toBe('Claim12.');
  });

  test('highlights the badges of a citation and the passages they sit in', () => {
    const container = document.createElement('div');
    container.innerHTML = transformSourceCitations(
      '<p>One <a href="https://langdock.com/">1</a></p><ul><li>Two <a href="https://langdock.com/">1</a></li></ul><p>Three</p>',
      citations
    );
    applyCitationHighlight(container, 1);
    expect(container.querySelectorAll('.source-citation-active')).toHaveLength(2);
    expect(container.querySelectorAll('.source-citation-passage')).toHaveLength(2);
    expect(container.querySelector('p:last-child')).not.toHaveClass('source-citation-passage');
    applyCitationHighlight(container, null);
    expect(container.querySelectorAll('.source-citation-passage')).toHaveLength(0);
  });
});

describe('inline citations in a rendered answer', () => {
  test('hover highlights, a click opens the sources panel and pins the highlight', () => {
    const { citations } = citationsFor();
    const { container } = render(<StreamingMarkdown content={answer} citations={citations} />);
    const badges = container.querySelectorAll('a.source-citation');
    expect([...badges].map(b => b.textContent)).toEqual(['1', '2', '3']);
    expect(container.querySelector('a[href="https://elsewhere.example/"]')).not.toHaveClass(
      'source-citation'
    );

    fireEvent.mouseOver(badges[1]);
    expect(currentCitationHighlight()).toEqual({ messageKey: 'msg-1', n: 2 });
    expect(badges[1].closest('p')).toHaveClass('source-citation-passage');
    fireEvent.mouseOut(badges[1]);
    expect(currentCitationHighlight()).toBeNull();

    fireEvent.click(badges[0]);
    expect(currentCitationHighlight()).toEqual({ messageKey: 'msg-1', n: 1 });
    // Pinned: a hover elsewhere shows on top and the pin returns after it.
    fireEvent.mouseOver(badges[1]);
    expect(currentCitationHighlight().n).toBe(2);
    fireEvent.mouseOut(badges[1]);
    expect(currentCitationHighlight().n).toBe(1);
  });

  test('keyboard focus highlights like hover; Enter presses a badge without a link', () => {
    const content = 'Minutes <cite type="r">2</cite>.';
    const { citations } = citationsFor(content);
    let open = null;
    function Probe() {
      open = useSourcesState().open;
      return null;
    }
    const { container } = render(
      <>
        <StreamingMarkdown content={content} citations={citations} />
        <Probe />
      </>
    );
    const badge = container.querySelector('a.source-citation');
    fireEvent.focusIn(badge);
    expect(currentCitationHighlight()).toEqual({ messageKey: 'msg-1', n: 1 });
    fireEvent.keyDown(badge, { key: 'Enter' });
    expect(open).toEqual({ messageKey: 'msg-1', focus: 1 });
  });
});

describe('focus when the sources panel closes (#3521)', () => {
  test('returns to the inline badge that opened it, also after the markup was rebuilt', () => {
    const { view, citations } = citationsFor();
    const ui = content => (
      <>
        <StreamingMarkdown content={content} citations={citations} />
        <AnswerSources messageKey="msg-1" sources={sources} citations={view} entryHidden />
      </>
    );
    const { container, rerender } = render(ui(answer));
    // While the answer streams there is no entry; the badges open the panel.
    expect(screen.queryByRole('button', { name: /sources.resultsCount/ })).toBeNull();
    fireEvent.click(container.querySelector('[data-source-citation="2"]'));
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();

    // The answer streams on: its markup is rebuilt and the badge replaced.
    const before = container.querySelector('[data-source-citation="2"]');
    rerender(ui(`${answer} More text.`));
    const after = container.querySelector('[data-source-citation="2"]');
    expect(after).not.toBe(before);

    act(() => closeSources());
    expect(after).toHaveFocus();
  });
});

describe('one panel per answer, however often it is on the page', () => {
  // AppChat renders the chat twice (phone and desktop layout, one hidden);
  // each copy's panel would go to document.body, where hiding does not reach.
  function Twice({ first = true }) {
    const { view } = citationsFor();
    return (
      <>
        {first && <AnswerSources messageKey="msg-1" sources={sources} citations={view} />}
        <AnswerSources messageKey="msg-1" sources={sources} citations={view} />
      </>
    );
  }

  test('opening it from either copy shows one panel', () => {
    render(<Twice />);
    const [, second] = screen.getAllByRole('button', { name: /sources.resultsCount/ });
    fireEvent.click(second);
    expect(screen.getAllByRole('dialog', { name: 'Sources' })).toHaveLength(1);
    // Both copies say the panel is open.
    for (const entry of screen.getAllByRole('button', { name: /sources.resultsCount/ })) {
      expect(entry).toHaveAttribute('aria-expanded', 'true');
    }
  });

  test('when the copy that shows it goes away, the other one keeps it open', () => {
    const { rerender } = render(<Twice />);
    fireEvent.click(screen.getAllByRole('button', { name: /sources.resultsCount/ })[0]);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    rerender(<Twice first={false} />);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    // The entry that opened it is gone: focus goes to the one that is left.
    act(() => closeSources());
    expect(screen.getByRole('button', { name: /sources.resultsCount/ })).toHaveFocus();
  });
});

describe('AnswerSources', () => {
  const renderSources = (props = {}) => {
    const { view } = citationsFor();
    return render(
      <AnswerSources messageKey="msg-1" sources={sources} citations={view} {...props} />
    );
  };

  test('shows an "N results" entry that opens the sources panel', () => {
    renderSources();
    // Results, not sources: it counts everything found, cited or not (#3521).
    const entry = screen.getByRole('button', { name: 'sources.resultsCount:5' });
    expect(entry).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(entry);
    expect(entry).toHaveAttribute('aria-expanded', 'true');

    const dialog = screen.getByRole('dialog', { name: 'Sources' });
    const [cited, considered] = dialog.querySelectorAll('section');
    expect(within(cited).getByText('Cited in this answer')).toBeInTheDocument();
    expect(within(cited).getByText('Langdock | The Platform for AI Adoption')).toBeInTheDocument();
    expect(within(cited).getByText('Docs')).toBeInTheDocument();
    expect(within(cited).getByText('Supplier contract ACME')).toBeInTheDocument();
    expect(within(considered).getByText('Also considered')).toBeInTheDocument();
    expect(within(considered).getByText('Langdock | Y Combinator')).toBeInTheDocument();
    expect(within(considered).getByText('Board minutes')).toBeInTheDocument();
    // The card's link opens the page in a new tab.
    const link = within(cited).getByText('Docs').closest('a');
    expect(link).toHaveAttribute('href', 'https://docs.langdock.com/');
    expect(link).toHaveAttribute('target', '_blank');
    // Read status, words read and the truncated hint.
    expect(within(cited).getByText('toolActivity.wordsRead:812')).toBeInTheDocument();
    expect(within(cited).getByText('truncated')).toBeInTheDocument();
  });

  // A source's card in the open panel (the cited list under the answer names
  // the same sources).
  const cardOf = title => within(screen.getByRole('dialog')).getByText(title).closest('li');

  test('a document card shows where it lives, its passages and its menu', () => {
    renderSources();
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    const card = cardOf('Supplier contract ACME');
    expect(within(card).getByText('SharePoint')).toBeInTheDocument();
    expect(within(card).getByText('acme.pdf')).toBeInTheDocument();
    // The first passage is the excerpt; all of them fold out.
    expect(within(card).getByText('“The notice period is three months.”')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'sources.passages:2' }));
    expect(within(card).getByText('Either party may terminate in writing.')).toBeInTheDocument();
    expect(
      within(card).getAllByRole('button', { name: 'Show this passage in the document' })
    ).toHaveLength(2);
    fireEvent.click(within(card).getByTitle('Actions'));
    expect(within(card).getByText('Preview (PDF)')).toBeInTheDocument();
    expect(within(card).getByText('Download')).toBeInTheDocument();
    expect(within(card).getByText('Details')).toBeInTheDocument();
  });

  test('hovering a card highlights the passages that cite it', () => {
    renderSources();
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    const card = cardOf('Docs');
    fireEvent.mouseEnter(card);
    expect(currentCitationHighlight()).toEqual({ messageKey: 'msg-1', n: 2 });
    fireEvent.mouseLeave(card);
    expect(currentCitationHighlight()).toBeNull();
  });

  test('closes with Escape, but a menu takes the first Escape', () => {
    renderSources();
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    const card = cardOf('Supplier contract ACME');
    fireEvent.click(within(card).getByTitle('Actions'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(within(card).queryByText('Download')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // S6b PR 1 (K14): the preview's Escape goes through the overlay stack.
  test('a preview opened from the panel is a modal dialog and takes the first Escape; the panel stays open', async () => {
    const {
      fetchIntegrationFileContent
    } = require('../../../client/src/api/endpoints/integrationFiles');
    fetchIntegrationFileContent.mockReturnValue(new Promise(() => {}));
    renderSources();
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    const card = cardOf('Supplier contract ACME');
    fireEvent.click(within(card).getByTitle('Actions'));
    fireEvent.click(within(card).getByText('Preview (PDF)'));
    const preview = await screen.findByRole('dialog', { name: 'Supplier contract ACME' });
    expect(preview).toHaveAttribute('aria-modal', 'true');

    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Supplier contract ACME' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Sources' })).not.toBeInTheDocument();
  });

  // Reviewer finding on S6b PR 1: the menu item that opened the preview is
  // gone when the preview closes; focus goes back to the menu's ⋮ button.
  // (The phone sheet: see "the phone sheet gives the focus back …" below.)
  test('a preview opened from the ⋮ menu of the side panel gives the focus back to the ⋮ button when it closes', async () => {
    const original = window.matchMedia;
    window.matchMedia = jest.fn(() => ({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn()
    }));
    try {
      const {
        fetchIntegrationFileContent
      } = require('../../../client/src/api/endpoints/integrationFiles');
      fetchIntegrationFileContent.mockReturnValue(new Promise(() => {}));
      renderSources();
      fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
      const card = cardOf('Supplier contract ACME');
      const trigger = within(card).getByTitle('Actions');
      fireEvent.click(trigger);
      const item = within(card).getByRole('menuitem', { name: 'Preview (PDF)' });
      item.focus();
      fireEvent.click(item);
      // The menu is closed and the ⋮ button holds the focus before the preview takes it.
      expect(within(card).queryByRole('menu')).not.toBeInTheDocument();
      const preview = await screen.findByRole('dialog', { name: 'Supplier contract ACME' });

      fireEvent.keyDown(preview, { key: 'Escape' });
      await act(async () => {});
      expect(trigger).toHaveFocus();
    } finally {
      window.matchMedia = original;
    }
  });

  test('the phone sheet is modal and keeps Tab inside it', () => {
    // No matchMedia in jsdom: the panel renders as the phone sheet.
    renderSources();
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sources' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    // The trap takes the Tab key (fireEvent returns false when it was prevented).
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(false);
  });

  test('the desktop side panel is not modal: the answer stays usable next to it', () => {
    const original = window.matchMedia;
    window.matchMedia = jest.fn(() => ({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn()
    }));
    try {
      renderSources();
      fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
      const dialog = screen.getByRole('dialog', { name: 'Sources' });
      expect(dialog).not.toHaveAttribute('aria-modal');
      const close = within(dialog).getByRole('button', { name: 'Close' });
      expect(close).toHaveFocus();
      expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(true);
    } finally {
      window.matchMedia = original;
    }
  });

  // The entry above the answer and the cited list at its end, as ChatMessage renders them.
  const renderWithCited = (set = sources, content = answer) => {
    const view = resolveCitations(content, set);
    return render(
      <>
        <AnswerSources messageKey="msg-1" sources={set} citations={view} />
        <CitedSources messageKey="msg-1" sources={view.cited} />
      </>
    );
  };

  test('the entry itself lists no sources; the cited list does', () => {
    renderSources();
    expect(screen.queryByRole('list', { name: 'Cited in this answer' })).not.toBeInTheDocument();
  });

  test('lists the cited sources at the end of the answer, not the ones only considered', () => {
    renderWithCited();
    const list = screen.getByRole('list', { name: 'Cited in this answer' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('Langdock | The Platform for AI Adoption'),
      expect.stringContaining('Docs'),
      expect.stringContaining('Supplier contract ACME')
    ]);
    expect(within(list).queryByText('Langdock | Y Combinator')).not.toBeInTheDocument();
    expect(within(list).queryByText('Board minutes')).not.toBeInTheDocument();
    // Numbered like the badges; a page's title is its link, a document says where it lives.
    expect(within(rows[0]).getByRole('button', { name: /source 1/ })).toHaveTextContent('1');
    const link = within(rows[1]).getByRole('link');
    expect(link).toHaveAttribute('href', 'https://docs.langdock.com/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(within(rows[2]).getByText('SharePoint')).toBeInTheDocument();
    // Nothing opens until asked.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test("a cited source's number opens the panel on its card; hover highlights its badges", () => {
    let open;
    function Probe() {
      open = useSourcesState().open;
      return null;
    }
    renderWithCited();
    render(<Probe />);
    const row = within(screen.getByRole('list', { name: 'Cited in this answer' }))
      .getByText('Docs')
      .closest('li');
    fireEvent.mouseEnter(row);
    expect(currentCitationHighlight()).toEqual({ messageKey: 'msg-1', n: 2 });
    fireEvent.mouseLeave(row);
    expect(currentCitationHighlight()).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: /source 2/ }));
    expect(open).toEqual({ messageKey: 'msg-1', focus: 2 });
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();
  });

  test('a click anywhere on a cited row opens the panel; its link still opens the source', () => {
    let open;
    function Probe() {
      open = useSourcesState().open;
      return null;
    }
    renderWithCited();
    render(<Probe />);
    const row = within(screen.getByRole('list', { name: 'Cited in this answer' }))
      .getByText('Docs')
      .closest('li');
    // The link keeps its own action: with a modifier key the browser handles it.
    fireEvent.click(within(row).getByRole('link'), { ctrlKey: true });
    expect(open).toBeNull();
    fireEvent.click(row);
    expect(open).toEqual({ messageKey: 'msg-1', focus: 2 });
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();
  });

  test('a source without a link opens the panel from its title', () => {
    const items = [{ ...minutes, markers: ['r:1'] }];
    const content = 'See the minutes <cite type="r">1</cite>.';
    renderWithCited({ queries: [], items }, content);
    const list = screen.getByRole('list', { name: 'Cited in this answer' });
    expect(within(list).queryByRole('link')).not.toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: 'Board minutes' }));
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();
  });

  test('a long list folds after five', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      id: `url:site${i}.example`,
      provider: 'web',
      kind: 'page',
      url: `https://site${i}.example/`,
      title: `Site ${i}`,
      private: false
    }));
    const content = many.map((source, i) => `Claim ${i} [${i + 1}](${source.url}).`).join(' ');
    renderWithCited({ queries: [], items: many }, content);
    expect(screen.getByRole('button', { name: 'sources.resultsCount:7' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Cited in this answer' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'sources.showMoreCited:2' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
  });

  test('nothing cited, no list', () => {
    const { container } = render(<CitedSources messageKey="m" sources={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('a search that found nothing shows no entry either', () => {
    const searched = { items: [], queries: ['what is langdock'] };
    const { container } = render(
      <AnswerSources messageKey="m" sources={searched} citations={resolveCitations('', searched)} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  test('an answer that found nothing shows no entry', () => {
    const empty = { items: [], queries: [] };
    const { container } = render(
      <AnswerSources messageKey="m" sources={empty} citations={resolveCitations('', empty)} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

// CodeRabbit on #4110: on a phone, the sheet's focus trap activates again when
// a dialog on top of it closes. It put the focus on the sheet's Close button
// instead of the ⋮ button that opened the dialog.
describe('the phone sheet gives the focus back to the control that opened a dialog', () => {
  let originalMatchMedia;
  beforeEach(() => {
    originalMatchMedia = window.matchMedia;
    // Below `md`: the panel is the modal bottom sheet.
    window.matchMedia = jest.fn(query => ({
      matches: false,
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn()
    }));
    const integrationFiles = require('../../../client/src/api/endpoints/integrationFiles');
    integrationFiles.fetchIntegrationFileContent.mockReturnValue(new Promise(() => {}));
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  const openSheet = (set = sources, content = answer) => {
    render(
      <AnswerSources messageKey="msg-1" sources={set} citations={resolveCitations(content, set)} />
    );
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    return screen.getByRole('dialog', { name: 'Sources' });
  };

  // Chooses a menu entry of a card as a keyboard user does: the entry holds
  // the focus when it is chosen.
  const chooseFromMenu = (sheet, title, entry) => {
    const card = within(sheet).getByText(title).closest('li');
    const trigger = within(card).getByTitle('Actions');
    fireEvent.click(trigger);
    const item = within(card).getByRole('menuitem', { name: entry });
    item.focus();
    fireEvent.click(item);
    return trigger;
  };

  test('given the sheet opens, then the focus is on Close and Tab stays in the sheet', () => {
    const sheet = openSheet();
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    const close = within(sheet).getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(false);
  });

  test('when the preview opened from ⋮ closes with Escape, then the focus is on that ⋮ button', async () => {
    const sheet = openSheet();
    const trigger = chooseFromMenu(sheet, 'Supplier contract ACME', 'Preview (PDF)');
    const preview = await screen.findByRole('dialog', { name: 'Supplier contract ACME' });

    fireEvent.keyDown(preview, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'Supplier contract ACME' })).toBeNull();
    expect(trigger).toHaveFocus();
    // The sheet is still open and modal: Escape and Tab work as before.
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Sources' })).toBeNull();
  });

  test('when the preview opened from ⋮ closes with its close button, then the focus is on that ⋮ button', async () => {
    const sheet = openSheet();
    const trigger = chooseFromMenu(sheet, 'Supplier contract ACME', 'Preview (PDF)');
    const preview = await screen.findByRole('dialog', { name: 'Supplier contract ACME' });

    fireEvent.click(within(preview).getByRole('button', { name: 'Close' }));
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'Supplier contract ACME' })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  test('when the details opened from ⋮ close with Escape, then the focus is on that ⋮ button', async () => {
    const sheet = openSheet();
    const trigger = chooseFromMenu(sheet, 'Supplier contract ACME', 'Details');
    const details = await screen.findByRole('dialog', { name: 'Details' });

    fireEvent.keyDown(details, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  test('when the details opened from ⋮ close with their close button, then the focus is on that ⋮ button', async () => {
    const sheet = openSheet();
    const trigger = chooseFromMenu(sheet, 'Supplier contract ACME', 'Details');
    const details = await screen.findByRole('dialog', { name: 'Details' });

    fireEvent.click(within(details).getByRole('button', { name: 'Close' }));
    await act(async () => {});
    expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  test('when the ⋮ button left the sheet while the dialog was open, then the focus is on Close', async () => {
    const inContracts = { ...contract, ref: { id: 'sp-7f3a9c11', scope: 'contracts' } };
    const inHr = { ...minutes, ref: { id: 'fs-1234abcd', scope: 'hr' }, scopeName: 'HR' };
    inContracts.scopeName = 'Contracts';
    const scoped = { queries: [], items: [inContracts, inHr] };
    const sheet = openSheet(
      scoped,
      'Notice <cite type="r">1</cite>, minutes <cite type="r">2</cite>.'
    );
    const trigger = chooseFromMenu(sheet, 'Supplier contract ACME', 'Details');
    const details = await screen.findByRole('dialog', { name: 'Details' });
    // The list is narrowed to the other profile meanwhile: the card is gone.
    const filter = within(sheet).getByRole('group', {
      name: 'Filter by where the sources were found'
    });
    fireEvent.click(within(filter).getByRole('button', { name: /HR/ }));
    expect(trigger).not.toBeInTheDocument();

    fireEvent.keyDown(details, { key: 'Escape' });
    await act(async () => {});
    expect(within(sheet).getByRole('button', { name: 'Close' })).toHaveFocus();
  });
});

describe('an earlier chat of the agent as a source', () => {
  const agentId = `agt_${'a'.repeat(32)}`;
  const path = `/agents/${agentId}/chats/chat-1`;
  const chat = {
    id: 'agent-chat:chat-1',
    provider: 'agent-chat',
    kind: 'item',
    title: 'Budget 2027',
    origin: { kind: 'chats' },
    chat: { agentId, chatId: 'chat-1' },
    private: true
  };
  const set = { items: [chat], queries: [] };

  test('the cited list opens the chat in iHub, in the same tab', () => {
    const { cited } = resolveCitations(`It is ZEBRA-42 [1](${path}).`, set);
    render(<CitedSources messageKey="m" sources={cited} />);
    const link = screen.getByRole('link', { name: 'Budget 2027' });
    expect(link).toHaveAttribute('href', path);
    expect(link).not.toHaveAttribute('target');
  });

  test('the badge in the text leads to the chat', () => {
    const view = resolveCitations(`It is ZEBRA-42 [1](${path}).`, set);
    const html = transformSourceCitations(`<p>It is ZEBRA-42 <a href="${path}">1</a>.</p>`, {
      ...view,
      byNumber: new Map(view.cited.map(source => [source.n, source]))
    });
    const badge = new DOMParser().parseFromString(html, 'text/html').querySelector('a');
    expect(badge.className).toBe('source-citation');
    expect(badge.getAttribute('href')).toBe(path);
  });
});

describe('an answer that cites none of its sources', () => {
  // A web search that read two of its results; the model wrote no links.
  const weather = {
    id: 'url:weather.example/berlin',
    provider: 'web',
    kind: 'page',
    url: 'https://weather.example/berlin',
    title: 'Berlin weather',
    read: { ok: true, words: 240 },
    private: false
  };
  const news = {
    id: 'url:news.example/berlin-today',
    provider: 'web',
    kind: 'page',
    url: 'https://news.example/berlin-today',
    title: 'Berlin today',
    read: { ok: true },
    private: false
  };
  const blocked = {
    id: 'url:blocked.example',
    provider: 'web',
    kind: 'page',
    url: 'https://blocked.example/',
    title: 'Blocked page',
    read: { ok: false },
    private: false
  };
  const searched = { queries: ['berlin weather'], items: [weather, news, blocked, yc] };
  const uncited = 'It is sunny and 24 degrees, and the outdoor pools open this weekend.';

  const openPanel = (set = searched, content = uncited) => {
    render(
      <AnswerSources messageKey="msg-1" sources={set} citations={resolveCitations(content, set)} />
    );
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    return screen.getByRole('dialog', { name: 'Sources' });
  };
  const sectionTitles = dialog =>
    [...dialog.querySelectorAll('section h3')].map(heading => heading.textContent);

  test('the panel shows no empty "Cited in this answer", but what was read for it', () => {
    const dialog = openPanel();
    expect(sectionTitles(dialog)).toEqual(['Read for this answer (2)', 'Also considered (2)']);
    expect(within(dialog).queryByText('Cited in this answer')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/cites none/)).not.toBeInTheDocument();
    const [read, considered] = dialog.querySelectorAll('section');
    expect(within(read).getByText('Berlin weather')).toBeInTheDocument();
    expect(within(read).getByText('Berlin today')).toBeInTheDocument();
    expect(within(considered).getByText('Blocked page')).toBeInTheDocument();
    expect(within(considered).getByText('Langdock | Y Combinator')).toBeInTheDocument();
    // The entry counts every result, read or not.
    expect(screen.getByRole('button', { name: 'sources.resultsCount:4' })).toBeInTheDocument();
  });

  test('many searches fold to the first three, so the sources stay in view', () => {
    const queries = ['q1', 'q2', 'q3', 'q4', 'q5'];
    const dialog = openPanel({ ...searched, queries });
    const list = within(dialog).getByRole('list', { name: 'Searches' });
    const listed = () =>
      within(list)
        .getAllByRole('listitem')
        .map(item => item.textContent);
    expect(listed()).toEqual(['q1', 'q2', 'q3']);
    // The sources are still there below the folded searches.
    expect(sectionTitles(dialog)).toEqual(['Read for this answer (2)', 'Also considered (2)']);

    const toggle = within(dialog).getByRole('button', { name: 'sources.showAllQueries:5' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(listed()).toEqual(queries);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Show fewer' }));
    expect(listed()).toEqual(['q1', 'q2', 'q3']);
  });

  test('a few searches are all listed, with nothing to unfold', () => {
    const dialog = openPanel({ ...searched, queries: ['q1', 'q2', 'q3'] });
    const list = within(dialog).getByRole('list', { name: 'Searches' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(dialog).queryByRole('button', { name: /showAllQueries/ })).toBeNull();
  });

  test('nothing cited and nothing read: one list of what was found, no empty section', () => {
    const dialog = openPanel({ queries: ['langdock'], items: [langdock, yc] });
    expect(sectionTitles(dialog)).toEqual(['Considered (2)']);
  });

  test('an answer that cites a page keeps its cited list; what was read stays with the rest', () => {
    const dialog = openPanel(searched, `Sunny [1](${weather.url}).`);
    expect(sectionTitles(dialog)).toEqual(['Cited in this answer (1)', 'Also considered (3)']);
  });

  test('a scope without a cited source shows no empty cited list', () => {
    const inContracts = {
      ...contract,
      ref: { id: 'sp-7f3a9c11', scope: 'contracts' },
      scopeName: 'Contracts'
    };
    const inHr = { ...minutes, ref: { id: 'fs-1234abcd', scope: 'hr' }, scopeName: 'HR policies' };
    const dialog = openPanel(
      { queries: [], items: [inContracts, inHr] },
      'Notice <cite type="r">1</cite>.'
    );
    fireEvent.click(within(dialog).getByRole('button', { name: /HR policies/ }));
    expect(sectionTitles(dialog)).toEqual(['Considered (1)']);
  });

  test('at the end of the answer, the pages read are listed with their links, unnumbered', () => {
    const view = resolveCitations(uncited, searched);
    render(<ReadSources messageKey="msg-1" sources={view.read} />);
    const list = screen.getByRole('list', { name: 'Read for this answer' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole('link')).toHaveAttribute('href', weather.url);
    expect(within(rows[0]).getByText('weather.example')).toBeInTheDocument();
    expect(within(rows[1]).getByRole('link')).toHaveAttribute('href', news.url);
    // No citation numbers: the answer has no badges that point at them.
    expect(within(list).queryByRole('button', { name: /source \d/ })).not.toBeInTheDocument();
    expect(within(list).queryByText('Blocked page')).not.toBeInTheDocument();
  });

  test('nothing read, no list', () => {
    const { container } = render(<ReadSources messageKey="m" sources={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('where each source was found (#3056)', () => {
  const inContracts = {
    ...contract,
    ref: { id: 'sp-7f3a9c11', scope: 'contracts' },
    scopeName: 'Contracts'
  };
  const inHr = {
    ...minutes,
    ref: { id: 'fs-1234abcd', scope: 'hr' },
    scopeName: 'HR policies'
  };
  const nda = {
    id: 'ifinder:nda-1',
    provider: 'ifinder',
    kind: 'document',
    title: 'NDA template',
    ref: { id: 'nda-1', scope: 'contracts' },
    scopeName: 'Contracts',
    private: true
  };
  const allProfiles = {
    integrationId: 'iassistant',
    id: 'all',
    name: { en: 'All my search profiles', de: 'Alle meine Suchprofile' },
    action: 'ask'
  };
  const scoped = { queries: [], items: [inContracts, inHr, nda], scopes: [allProfiles] };
  const scopedAnswer = 'Notice <cite type="r">1</cite>, minutes <cite type="r">2</cite>.';

  const openPanel = set => {
    render(
      <AnswerSources
        messageKey="msg-1"
        sources={set}
        citations={resolveCitations(scopedAnswer, set)}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    return screen.getByRole('dialog', { name: 'Sources' });
  };

  test('every card names the profile its document was found in', () => {
    const dialog = openPanel(scoped);
    const card = within(dialog).getByText('Supplier contract ACME').closest('li');
    expect(within(card).getByText('Contracts')).toBeInTheDocument();
    expect(within(card).getByText('Found in Contracts')).toBeInTheDocument();
    expect(within(card).getByTitle('Found in Contracts')).toBeInTheDocument();
    const minutesCard = within(dialog).getByText('Board minutes').closest('li');
    expect(within(minutesCard).getByText('HR policies')).toBeInTheDocument();
  });

  test('the panel says whom the answer asked', () => {
    const dialog = openPanel(scoped);
    expect(within(dialog).getByText('Asked All my search profiles')).toBeInTheDocument();
  });

  test('sources found in several profiles can be narrowed to one', () => {
    const dialog = openPanel(scoped);
    const filter = within(dialog).getByRole('group', {
      name: 'Filter by where the sources were found'
    });
    const all = within(filter).getByRole('button', { name: /All/ });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(within(filter).getByRole('button', { name: /Contracts/ })).toHaveTextContent('2');

    fireEvent.click(within(filter).getByRole('button', { name: /HR policies/ }));
    expect(within(filter).getByRole('button', { name: /HR policies/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(dialog).getByText('Board minutes')).toBeInTheDocument();
    expect(within(dialog).queryByText('Supplier contract ACME')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('NDA template')).not.toBeInTheDocument();

    fireEvent.click(within(filter).getByRole('button', { name: /Contracts/ }));
    expect(within(dialog).getByText('Supplier contract ACME')).toBeInTheDocument();
    expect(within(dialog).getByText('NDA template')).toBeInTheDocument();
    expect(within(dialog).queryByText('Board minutes')).not.toBeInTheDocument();

    fireEvent.click(all);
    expect(within(dialog).getByText('Board minutes')).toBeInTheDocument();
  });

  test('one profile only: labels on the cards, no filter', () => {
    const dialog = openPanel({
      queries: [],
      items: [inContracts, nda],
      scopes: [{ integrationId: 'ifinder', id: 'contracts', name: 'Contracts', action: 'search' }]
    });
    expect(within(dialog).queryByRole('group')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Searched in Contracts')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Found in Contracts')).toHaveLength(2);
  });

  test('sources without a named scope show no label', () => {
    const dialog = openPanel({ queries: [], items: [contract, minutes] });
    expect(within(dialog).queryByText(/Found in/)).not.toBeInTheDocument();
    // A project document's scope is its project, not a place the user picked.
    expect(scopeLabelOf({ provider: 'project', ref: { id: 'itm_1', scope: 'prj_1' } })).toBe('');
  });

  test('the view helpers group by scope id and label the answer scopes', () => {
    const t = (key, fallback, options) => fallback.replace('{{scope}}', options.scope);
    expect(sourceScopesOf([inContracts, inHr, nda, langdock])).toEqual([
      { id: 'contracts', label: 'Contracts', count: 2 },
      { id: 'hr', label: 'HR policies', count: 1 }
    ]);
    expect(answerScopeLabel(t, allProfiles, 'de')).toBe('Asked Alle meine Suchprofile');
    expect(answerScopeLabel(t, { integrationId: 'ifinder', id: 'hr' }, 'en')).toBe(
      'Searched in hr'
    );
  });

  test('a reopened chat shows the same labels', () => {
    const message = transformStoredMessage({
      id: 'm3',
      role: 'assistant',
      content: scopedAnswer,
      sources: scoped
    });
    expect(message.sources.scopes).toEqual([allProfiles]);
    expect(message.sources.items.map(item => item.scopeName)).toEqual([
      'Contracts',
      'HR policies',
      'Contracts'
    ]);
  });
});

describe('a reopened chat', () => {
  test('restores the sources of a stored answer; the badge is never inferred from them', () => {
    const message = transformStoredMessage({
      id: 'm1',
      role: 'assistant',
      content: answer,
      sources
    });
    expect(message.sources.queries).toEqual(['what is langdock']);
    expect(message.sources.items.map(item => item.id)).toEqual(sources.items.map(i => i.id));
    // The badge is the stored activity's: the server named the answer's sources.
    expect(message.answerSource).toBeUndefined();
    expect(resolveCitations(message.content, message.sources).cited).toHaveLength(3);
  });

  test('an answer without sources gets none; fields of the old contract are not read', () => {
    const message = transformStoredMessage({
      id: 'm2',
      role: 'assistant',
      content: 'x',
      citations: { references: [], resultItems: [{ document_id: 'd' }] },
      webSearch: { queries: ['q'], sources: [{ url: 'https://a.example/' }] }
    });
    expect(message.sources).toBeUndefined();
    expect(message.citations).toBeUndefined();
    expect(message.webSearch).toBeUndefined();
  });
});

describe('model picker web search marker', () => {
  const app = extra => ({
    id: 'web',
    websearch: { enabled: true, useNativeSearch: true },
    websearchAvailability: { native: ['google', 'openai-responses', 'anthropic'], script: false },
    ...extra
  });

  test('works natively on providers that run search, else through tool calling', () => {
    expect(modelSupportsWebSearch(app(), { provider: 'anthropic' })).toBe(true);
    expect(
      modelSupportsWebSearch(app(), { provider: 'anthropic', nativeWebSearch: { enabled: false } })
    ).toBe(false);
    expect(modelSupportsWebSearch(app(), { provider: 'mistral', supportsTools: 'auto' })).toBe(
      false
    );
    expect(
      modelSupportsWebSearch(app({ websearchAvailability: { native: [], script: true } }), {
        provider: 'mistral',
        supportsTools: 'auto'
      })
    ).toBe(true);
    expect(modelSupportsWebSearch({ id: 'plain' }, { provider: 'openai' })).toBeNull();
  });

  test('marks each model in the list', () => {
    render(
      <ModelSelector
        app={app()}
        models={[
          { id: 'claude', name: 'Claude', provider: 'anthropic', supportsTools: 'auto' },
          { id: 'local', name: 'Local', provider: 'openai', supportsTools: 'auto' }
        ]}
        selectedModel="claude"
        onModelChange={() => {}}
        currentLanguage="en"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Claude/ }));
    expect(screen.getByText('Web search works with this model')).toBeInTheDocument();
    expect(
      screen.getByText('Web search does not work with this model in this app')
    ).toBeInTheDocument();
  });
});

describe('where each source comes from (#3668)', () => {
  const web = { ...langdock, origin: { kind: 'web' } };
  const webTwo = { ...yc, origin: { kind: 'web' } };
  const projectDoc = {
    id: 'project:p1:i1',
    provider: 'project',
    kind: 'document',
    title: 'Project brief',
    site: 'Project Alpha',
    ref: { id: 'i1', scope: 'p1' },
    origin: { kind: 'project' },
    private: true
  };
  const ifinderDoc = {
    id: 'ifinder:d1',
    provider: 'ifinder',
    kind: 'document',
    title: 'Contract A',
    ref: { id: 'd1', scope: 'contracts' },
    scopeName: 'Contracts',
    origin: { kind: 'ifinder' },
    private: true
  };
  const jira = {
    id: 'jira:ACME-1',
    provider: 'jira',
    kind: 'item',
    title: 'Login fails',
    site: 'ACME-1',
    origin: { kind: 'integration', label: 'Jira' },
    private: true
  };
  const documentsSource = {
    id: 'source_handbook:1',
    provider: 'source_handbook',
    kind: 'document',
    title: 'Handbook',
    origin: { kind: 'documents' },
    private: true
  };
  const noOrigin = { ...docs, id: 'url:old.example', title: 'Old page', origin: undefined };

  const open = items => {
    render(
      <AnswerSources
        messageKey="msg-origin"
        sources={{ queries: [], items }}
        citations={resolveCitations('', { queries: [], items })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /sources.resultsCount/ }));
    return screen.getByRole('dialog', { name: 'Sources' });
  };
  const card = (dialog, title) => within(dialog).getByText(title).closest('li');

  test('every card starts its meta line with the origin noun, as text', () => {
    const dialog = open([web, projectDoc, ifinderDoc, jira, documentsSource]);
    expect(
      within(card(dialog, web.title)).getByText('chatMessage.answerBasis.kind.web')
    ).toBeVisible();
    expect(
      within(card(dialog, 'Project brief')).getByText('chatMessage.answerBasis.kind.project')
    ).toBeVisible();
    // The project name is the site, after the noun.
    expect(within(card(dialog, 'Project brief')).getByText('Project Alpha')).toBeVisible();
    expect(
      within(card(dialog, 'Contract A')).getByText('chatMessage.answerBasis.kind.ifinder')
    ).toBeVisible();
    // A connected system is named by its own label, once even when the site repeats it.
    expect(within(card(dialog, 'Login fails')).getByText('Jira')).toBeVisible();
    expect(
      within(card(dialog, 'Handbook')).getByText('toolActivity.originDocuments')
    ).toBeVisible();
  });

  test('a source without an origin is unchanged: nothing is guessed from its provider', () => {
    const dialog = open([noOrigin]);
    const oldCard = card(dialog, 'Old page');
    expect(oldCard.textContent).not.toContain('chatMessage.answerBasis.kind');
    expect(within(oldCard).getByText('docs.langdock.com')).toBeVisible();
  });

  test('the meta line wraps and keeps readable grey on a highlighted card', () => {
    const dialog = open([web]);
    const meta = card(dialog, web.title).querySelector('.flex-wrap');
    expect(meta).toHaveClass('flex-wrap', 'text-gray-600');
    expect(meta.className).not.toContain('text-gray-500');
    expect(card(dialog, web.title).querySelector('.truncate')).toBeNull();
  });

  const hrDoc = {
    ...ifinderDoc,
    id: 'ifinder:d2',
    title: 'Policy B',
    ref: { id: 'd2', scope: 'hr' },
    scopeName: 'HR policies'
  };
  const originFilter = dialog => within(dialog).getByRole('group', { name: 'Filter by origin' });

  test('two or more origins get filter pills with their card counts; one origin gets none', () => {
    const dialog = open([web, webTwo, projectDoc, ifinderDoc]);
    const pills = within(originFilter(dialog)).getAllByRole('button');
    expect(pills.map(pill => pill.textContent)).toEqual([
      'All4',
      'chatMessage.answerBasis.kind.web2',
      'chatMessage.answerBasis.kind.project1',
      'chatMessage.answerBasis.kind.ifinder1'
    ]);
    expect(pills.map(pill => pill.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
      'false'
    ]);
    // The header no longer carries a plain-text copy of the same counts.
    expect(within(dialog).queryByRole('list', { name: 'sources.originSummary' })).toBeNull();
  });

  test('one origin gets no filter: the cards say it already', () => {
    const dialog = open([web, webTwo]);
    expect(within(dialog).queryByRole('group', { name: 'Filter by origin' })).toBeNull();
  });

  test('a pill narrows every list to that origin, and All brings the rest back', () => {
    const dialog = open([web, webTwo, projectDoc, ifinderDoc]);
    const filter = originFilter(dialog);
    fireEvent.click(within(filter).getByRole('button', { name: /answerBasis.kind.project/ }));
    expect(
      within(filter).getByRole('button', { name: /answerBasis.kind.project/ })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByText('Project brief')).toBeVisible();
    expect(within(dialog).queryByText(web.title)).toBeNull();
    expect(within(dialog).queryByText('Contract A')).toBeNull();
    // The other origins stay reachable in the same row.
    expect(within(filter).getAllByRole('button')).toHaveLength(4);

    fireEvent.click(within(filter).getByRole('button', { name: /All/ }));
    expect(within(dialog).getByText(web.title)).toBeVisible();
    expect(within(dialog).getByText('Contract A')).toBeVisible();
  });

  test('a source without an origin shows under All only: nothing is guessed from its provider', () => {
    const dialog = open([web, projectDoc, noOrigin]);
    expect(within(dialog).getByText('Old page')).toBeVisible();
    fireEvent.click(
      within(originFilter(dialog)).getByRole('button', { name: /answerBasis.kind.web/ })
    );
    expect(within(dialog).queryByText('Old page')).toBeNull();
  });

  test('the search-profile pills appear under the iFinder pill, not beside the origins', () => {
    const dialog = open([web, ifinderDoc, hrDoc]);
    // All origins: one row. The profiles are a second level.
    expect(
      within(dialog).queryByRole('group', { name: 'Filter by where the sources were found' })
    ).toBeNull();
    fireEvent.click(
      within(originFilter(dialog)).getByRole('button', { name: /answerBasis.kind.ifinder/ })
    );
    const profiles = within(dialog).getByRole('group', {
      name: 'Filter by where the sources were found'
    });
    expect(within(profiles).getByRole('button', { name: /Contracts/ })).toBeVisible();
    // The origin row stays, so there is a way back to the web.
    expect(within(originFilter(dialog)).getAllByRole('button')).toHaveLength(3);
    fireEvent.click(within(profiles).getByRole('button', { name: /HR policies/ }));
    expect(within(dialog).getByText('Policy B')).toBeVisible();
    expect(within(dialog).queryByText('Contract A')).toBeNull();
  });

  test('an answer of one origin with several profiles keeps the profile pills as before', () => {
    const dialog = open([ifinderDoc, hrDoc]);
    expect(within(dialog).queryByRole('group', { name: 'Filter by origin' })).toBeNull();
    expect(
      within(dialog).getByRole('group', { name: 'Filter by where the sources were found' })
    ).toBeVisible();
  });

  test('connected systems count by their own label, sources without origin are not counted', () => {
    const summary = originSummaryOf(key => key, [jira, { ...jira, id: 'jira:2' }, web, noOrigin]);
    expect(summary.map(entry => [entry.noun, entry.count])).toEqual([
      ['Jira', 2],
      ['chatMessage.answerBasis.kind.web', 1]
    ]);
    expect(originNounOf(key => key, undefined)).toBe('');
    expect(originNounOf(key => key, { kind: 'integration' })).toBe(
      'chatMessage.answerBasis.kind.integration'
    );
  });

  test('a search profile is a "slice of the index" (squares-2x2), never the Project folder', () => {
    const dialog = open([
      ifinderDoc,
      {
        ...ifinderDoc,
        id: 'ifinder:d2',
        title: 'Contract B',
        ref: { id: 'd2', scope: 'hr' },
        scopeName: 'HR'
      }
    ]);
    const names = within(dialog)
      .getAllByTestId('icon')
      .map(icon => icon.dataset.name);
    expect(names).toContain('squares-2x2');
    expect(names).not.toContain('folder');
  });

  test('the scope filter pills have a visible border and a 24 px target', () => {
    const dialog = open([
      ifinderDoc,
      {
        ...ifinderDoc,
        id: 'ifinder:d2',
        title: 'Contract B',
        ref: { id: 'd2', scope: 'hr' },
        scopeName: 'HR'
      }
    ]);
    const pill = within(dialog).getByRole('button', { name: /HR/, pressed: false });
    expect(pill).toHaveClass('min-h-6', 'border-gray-500');
  });
});

describe('formal German in the sources messages', () => {
  const de = require('../../../shared/i18n/de.json');
  test('the two attach messages address the reader as Sie', () => {
    expect(de.sources.documentNoAccess).toContain('Sie haben keinen Zugriff');
    expect(de.sources.documentUnavailable).toContain('steht Ihnen nicht zur Verfügung');
    expect(de.sources.documentNoAccess + de.sources.documentUnavailable).not.toMatch(
      /\b(Du|dir)\b/
    );
  });
});

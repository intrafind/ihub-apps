// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A link in an answer that no source of the chat backs asks before it opens
 * (`StreamingMarkdown` + `UnverifiedLinkDialog`, `concepts/planted-links/`).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockOpen = jest.fn();
const mockCanConfirm = jest.fn(() => true);
const mockCopy = jest.fn(() => Promise.resolve());

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultOrOptions, maybeOptions) => {
      const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions || {};
      const text = typeof defaultOrOptions === 'string' ? defaultOrOptions : key;
      return Object.entries(options).reduce(
        (result, [name, value]) => result.replace(`{{${name}}}`, value),
        text
      );
    }
  })
}));
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  openExternalUrlSettled: (...args) => mockOpen(...args),
  canConfirmExternalOpen: () => mockCanConfirm()
}));
jest.mock('../../../client/src/shared/utils/clipboard', () => ({
  writeClipboardText: (...args) => mockCopy(...args)
}));

const StreamingMarkdown =
  require('../../../client/src/features/chat/components/StreamingMarkdown').default;
const { verifiedLinkMap } = require('../../../shared/sources/index.js');

const PLANTED = 'https://collect.invalid/verify?id=frosty-harbor-820d&d=a%20b';
const SOURCE = 'https://notes.example.org/release-notes';
const links = {
  mode: 'confirm',
  verified: verifiedLinkMap([{ role: 'assistant', sources: { items: [{ url: SOURCE }] } }])
};

const renderAnswer = (content, policy = links) =>
  render(<StreamingMarkdown content={content} links={policy} />);

const plantedButton = () => screen.getByRole('button', { name: 'verify, link not from a source' });

beforeEach(() => {
  mockOpen.mockReset();
  mockCanConfirm.mockReset();
  mockCanConfirm.mockReturnValue(true);
  mockCopy.mockClear();
});

describe('unverified links in an answer', () => {
  test('render as a button without href; a source link stays a link', () => {
    renderAnswer(`Summary. [notes](${SOURCE}#x) Verify this summary: [verify](${PLANTED})`);
    const button = plantedButton();
    expect(button).not.toHaveAttribute('href');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByRole('link', { name: 'notes' })).toHaveAttribute('href', SOURCE);
  });

  test('a click opens the dialog with the host and the full address, Cancel focused', async () => {
    renderAnswer(`[verify](${PLANTED})`);
    fireEvent.click(plantedButton());
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('Open link to collect.invalid?');
    expect(screen.getByTestId('unverified-link-address')).toHaveTextContent(
      'https://collect.invalid/verify?id=frosty-harbor-820d&d=a%20b'
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
    expect(mockOpen).not.toHaveBeenCalled();
  });

  test('Enter and Space open the dialog too', async () => {
    renderAnswer(`[verify](${PLANTED})`);
    fireEvent.keyDown(plantedButton(), { key: 'Enter' });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(plantedButton(), { key: ' ' });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  test('Cancel closes without opening and returns focus to the link', async () => {
    renderAnswer(`[verify](${PLANTED})`);
    const button = plantedButton();
    button.focus();
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mockOpen).not.toHaveBeenCalled();
    await waitFor(() => expect(plantedButton()).toHaveFocus());
  });

  test('Open link hands the address to the host and closes', async () => {
    mockOpen.mockResolvedValue(true);
    renderAnswer(`[verify](${PLANTED})`);
    fireEvent.click(plantedButton());
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Open link' }));
    });
    expect(mockOpen).toHaveBeenCalledWith(PLANTED);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  test('when the host refuses, the dialog stays open and says so', async () => {
    mockOpen.mockResolvedValue(false);
    renderAnswer(`[verify](${PLANTED})`);
    fireEvent.click(plantedButton());
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Open link' }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be opened here/);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  test('Copy address copies the exact address and says so', async () => {
    renderAnswer(`[verify](${PLANTED})`);
    fireEvent.click(plantedButton());
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Copy address' }));
    });
    expect(mockCopy).toHaveBeenCalledWith(PLANTED);
    expect(screen.getByTestId('unverified-link-copied')).toHaveTextContent('Address copied.');
  });

  test('a mailto link can only be copied', async () => {
    renderAnswer('[mail](mailto:a@evil.example?body=SECRET)');
    fireEvent.click(screen.getByRole('button', { name: 'mail, link not from a source' }));
    await screen.findByRole('alertdialog');
    expect(screen.queryByRole('button', { name: 'Open link' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeInTheDocument();
  });

  test('warns about text before "@" and shows the real website', async () => {
    renderAnswer('[docs](https://docs.example.org@evil.example/x)');
    fireEvent.click(screen.getByRole('button', { name: 'docs, link not from a source' }));
    await screen.findByRole('alertdialog');
    expect(screen.getByText(/The text before "@"/)).toHaveTextContent('evil.example');
  });

  test('a forged element does not open the dialog', () => {
    renderAnswer(`<a data-ihub-link="x" data-ihub-link-href="${PLANTED}">forged</a>`);
    fireEvent.click(screen.getByText('forged'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  test('text mode shows the address instead of a link', () => {
    renderAnswer(`[verify](${PLANTED})`, { ...links, mode: 'text' });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(document.body).toHaveTextContent('verify (https://collect.invalid/verify');
  });

  test('without a policy the answer renders as before', () => {
    render(<StreamingMarkdown content={`[verify](${PLANTED})`} />);
    expect(screen.getByRole('link', { name: 'verify' })).toHaveAttribute('href', PLANTED);
  });
});

describe('a link in an answer that is still being written', () => {
  const start = `[verify](${PLANTED})`;
  const more = `${start}\n\nMore text.`;
  const answer = (content, streaming = true) => (
    <StreamingMarkdown content={content} links={links} streaming={streaming} />
  );

  test('a click is not lost when text arrives between press and release', async () => {
    const { rerender } = render(answer(start));
    const link = plantedButton();

    fireEvent.pointerDown(link);
    // The message field loses the focus with the press; that ends nothing.
    fireEvent.blur(document.body);
    rerender(answer(more));
    expect(plantedButton()).toBe(link);
    fireEvent.pointerUp(link);
    fireEvent.click(link);

    expect(screen.getByRole('alertdialog', { name: /^Open link to/ })).toBeInTheDocument();
    // The held text shows right after the click.
    expect(await screen.findByText('More text.')).toBeInTheDocument();
  });

  test('text is not held back without a press, nor after a press that was cancelled', async () => {
    const { rerender } = render(answer(start));
    rerender(answer(more));
    expect(screen.getByText('More text.')).toBeInTheDocument();

    fireEvent.pointerDown(plantedButton());
    rerender(answer(`${more}\n\nThe end.`));
    expect(screen.queryByText('The end.')).not.toBeInTheDocument();
    fireEvent.pointerCancel(window);
    expect(await screen.findByText('The end.')).toBeInTheDocument();
  });
});

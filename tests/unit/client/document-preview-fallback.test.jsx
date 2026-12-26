// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A document whose PDF preview cannot be made: the preview shows its text and
 * says why, or, without a text, the reason and only the actions that work. The
 * same in the preview dialog and in the workspace pane.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
const mockFetch = jest.fn();
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  fetchIntegrationFileContent: (...args) => mockFetch(...args),
  fetchIntegrationFileMetadata: () => Promise.resolve({})
}));
jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => ({
  __esModule: true,
  default: () => <div data-testid="pdf-viewer" />
}));

const DocumentPreviewModal =
  require('../../../client/src/features/documentPreview/components/DocumentPreviewModal').default;
const SourceDetail =
  require('../../../client/src/features/workspace/components/SourceDetail').default;
const {
  previewFailureOf
} = require('../../../client/src/features/documentPreview/utils/previewFailure');

const SOURCE = {
  id: 'ifinder:doc-1',
  provider: 'ifinder',
  title: 'Lease',
  ref: { id: 'doc-1' },
  url: 'https://intranet.example.com/lease',
  passages: []
};
const failure = status => Object.assign(new Error('raw message'), { response: { status } });
const answers = ({ pdf, text }) =>
  mockFetch.mockImplementation(({ format }) => {
    const answer = format === 'pdf' ? pdf : text;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ data: answer });
  });
const button = name => screen.queryByRole('button', { name });

beforeEach(() => mockFetch.mockReset());

describe.each([
  [
    'the preview dialog',
    source => <DocumentPreviewModal source={source} title="Lease" onClose={jest.fn()} />
  ],
  ['the workspace pane', source => <SourceDetail source={source} chrome={{}} />]
])('Given a document without a PDF preview in %s', (_name, view) => {
  const show = async (source = SOURCE) => {
    render(view(source));
    await act(async () => {});
  };

  test('when the conversion failed, then its text is shown with the reason, and a retry shows the PDF', async () => {
    answers({ pdf: failure(500), text: 'Notice is three months.' });
    await show();
    expect(screen.getByTestId('text-passage-viewer')).toHaveTextContent('Notice is three months.');
    expect(screen.getByTestId('preview-text-instead')).toHaveTextContent(
      'The preview could not be created. You see the extracted text instead.'
    );
    expect(screen.queryByText(/the original is not kept/)).not.toBeInTheDocument();

    answers({ pdf: new ArrayBuffer(8), text: '' });
    fireEvent.click(button('Try again'));
    await act(async () => {});
    expect(await screen.findByTestId('pdf-viewer')).toBeInTheDocument();
    expect(screen.queryByTestId('preview-text-instead')).not.toBeInTheDocument();
  });

  test('when the PDF arrives empty, then the text is shown', async () => {
    answers({ pdf: new ArrayBuffer(0), text: 'Only text.' });
    await show();
    expect(screen.getByTestId('text-passage-viewer')).toHaveTextContent('Only text.');
  });

  test('when it is too large and has no text, then the reason is shown without "Try again"', async () => {
    answers({ pdf: failure(413), text: '  ' });
    await show();
    const card = screen.getByTestId('preview-unavailable');
    expect(card).toHaveTextContent('The document is too large for a preview.');
    expect(card).not.toHaveTextContent('raw message');
    expect(button('Try again')).not.toBeInTheDocument();
    expect(card).toContainElement(button('Open original'));
  });

  test('when it is gone, then no text is asked for and no download is offered', async () => {
    answers({ pdf: failure(404), text: 'never' });
    await show({ ...SOURCE, url: undefined });
    const card = screen.getByTestId('preview-unavailable');
    expect(card).toHaveTextContent('The document was not found.');
    expect(card.querySelectorAll('button')).toHaveLength(0);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

test.each([
  [undefined, 'temporary'],
  [403, 'noAccess'],
  [413, 'tooLarge'],
  [415, 'unsupported'],
  [429, 'temporary'],
  [504, 'temporary'],
  [500, 'failed']
])('A content request answered with %s failed for the reason "%s"', (status, reason) => {
  expect(previewFailureOf(status ? failure(status) : new Error('timeout'))).toBe(reason);
});

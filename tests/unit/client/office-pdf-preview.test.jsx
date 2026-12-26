// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';

jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => ({
  __esModule: true,
  default: function MockPdfPassageViewer({ data, onStateChange }) {
    const { useEffect } = require('react');
    // An empty buffer stands for a PDF that pdf.js is still reading.
    const reading = data.byteLength === 0;
    useEffect(() => {
      onStateChange?.(
        reading ? { loading: true } : { loading: false, error: 'Invalid PDF structure' }
      );
    }, [onStateChange, reading]);
    return <p>{reading ? 'viewer' : 'Invalid PDF structure'}</p>;
  }
}));

const OfficePdfPreview =
  require('../../../client/src/features/chat/components/OfficePdfPreview').default;

describe('OfficePdfPreview', () => {
  test('says that it loads until pdf.js has read the PDF', async () => {
    const getPdf = async () => ({ arrayBuffer: async () => new ArrayBuffer(0) });
    render(<OfficePdfPreview fileId="a" getPdf={getPdf} />);
    expect(await screen.findByText('viewer')).toBeInTheDocument();
    expect(screen.getByText('Creating the PDF preview…')).toBeInTheDocument();
  });

  test('says so itself when pdf.js cannot open the PDF and the caller has nothing else', async () => {
    const getPdf = async () => ({ arrayBuffer: async () => new ArrayBuffer(4) });
    render(<OfficePdfPreview fileId="a" getPdf={getPdf} />);
    expect(await screen.findByText(/The PDF preview could not be created/)).toBeInTheDocument();
    expect(screen.queryByText('Invalid PDF structure')).not.toBeInTheDocument();
  });

  test('stays silent when the conversion fails after the user has left the file', async () => {
    const onFailed = jest.fn();
    let reject;
    let signal;
    const getPdf = (id, options) => {
      signal = options.signal;
      return new Promise((_, no) => (reject = no));
    };
    const { unmount } = render(<OfficePdfPreview fileId="a" getPdf={getPdf} onFailed={onFailed} />);
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => reject(new Error('502')));
    expect(onFailed).not.toHaveBeenCalled();
  });
});

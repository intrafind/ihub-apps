// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';

jest.mock('../../../client/src/features/documentPreview/components/PdfPassageViewer', () => ({
  __esModule: true,
  default: function MockPdfPassageViewer({ onStateChange }) {
    const { useEffect } = require('react');
    useEffect(() => {
      onStateChange?.({ loading: false, error: 'Invalid PDF structure' });
    }, [onStateChange]);
    return <p>Invalid PDF structure</p>;
  }
}));

const OfficePdfPreview =
  require('../../../client/src/features/chat/components/OfficePdfPreview').default;

describe('OfficePdfPreview', () => {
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

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

// pdf.js loads only when a file is shown as PDF.
const PdfPassageViewer = lazy(() => import('../../documentPreview/components/PdfPassageViewer'));

const NO_PASSAGES = [];

/**
 * A Word file or presentation as the PDF the server made of it, drawn with
 * pdf.js, so it also works where the browser shows no PDF in a frame (phones,
 * the Outlook task pane).
 *
 * @param {Object} props
 * @param {string} props.fileId
 * @param {(id: string, options: { signal: AbortSignal }) => Promise<Blob>} props.getPdf - Asks the
 *   server for the PDF. The signal aborts when the user leaves the file.
 * @param {() => void} [props.onFailed] - There is no PDF, or pdf.js cannot open it: the caller
 *   shows something else. Without it, the preview says so itself. Must not be called after the
 *   preview is gone, so a slow answer for a file the user has left stays silent.
 * @param {boolean} [props.fill] - Take the size of the parent, without a frame.
 */
export default function OfficePdfPreview({ fileId, getPdf, onFailed, fill = false }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [state, setState] = useState({ status: 'loading' });
  // pdf.js still reads the PDF the server sent.
  const [drawing, setDrawing] = useState(true);
  const failedText = t(
    'chatArtifacts.pdfPreviewFailed',
    'The PDF preview could not be created. Download the file to open it.'
  );

  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onFailedRef.current = onFailed;
  }, [onFailed]);
  const fail = useCallback(() => {
    if (onFailedRef.current) onFailedRef.current();
    else setState({ status: 'error' });
  }, []);
  // The server checks only that the bytes start like a PDF; pdf.js may still refuse them.
  const handleViewerState = useCallback(
    ({ loading, error }) => {
      setDrawing(loading);
      if (error) fail();
    },
    [fail]
  );

  useEffect(() => {
    const left = new AbortController();
    setState({ status: 'loading' });
    setDrawing(true);
    getPdf(fileId, { signal: left.signal })
      .then(blob => blob.arrayBuffer())
      .then(data => {
        if (!left.signal.aborted) setState({ status: 'ready', data });
      })
      .catch(() => {
        if (!left.signal.aborted) fail();
      });
    return () => left.abort();
  }, [fileId, getPdf, fail]);

  useEffect(() => {
    if (state.status === 'error') announce(failedText);
  }, [state.status, failedText, announce]);

  const padding = fill ? 'p-4' : '';
  const loadingText = (
    <p className={`text-sm text-fg-muted ${padding}`}>
      {t('chatArtifacts.pdfPreviewLoading', 'Creating the PDF preview…')}
    </p>
  );
  if (state.status === 'loading') return loadingText;
  if (state.status === 'error') {
    return <p className={`text-sm text-danger ${padding}`}>{failedText}</p>;
  }
  return (
    <div
      data-testid="office-pdf-preview"
      className={`flex w-full flex-col ${
        fill ? 'min-h-0 flex-1' : 'h-[65vh] overflow-hidden rounded-md border border-line'
      }`}
    >
      {drawing && loadingText}
      <Suspense fallback={null}>
        <PdfPassageViewer
          data={state.data}
          passages={NO_PASSAGES}
          fitWidth
          onStateChange={handleViewerState}
        />
      </Suspense>
    </div>
  );
}

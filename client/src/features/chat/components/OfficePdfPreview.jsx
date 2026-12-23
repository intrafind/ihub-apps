// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, lazy, useEffect, useState } from 'react';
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
 * @param {(id: string) => Promise<Blob>} props.getPdf - Asks the server for the PDF.
 * @param {boolean} [props.fill] - Take the size of the parent, without a frame.
 */
export default function OfficePdfPreview({ fileId, getPdf, fill = false }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [state, setState] = useState({ status: 'loading' });
  const failedText = t(
    'chatArtifacts.pdfPreviewFailed',
    'The PDF preview could not be created. Download the file to open it.'
  );

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    getPdf(fileId)
      .then(blob => blob.arrayBuffer())
      .then(data => {
        if (active) setState({ status: 'ready', data });
      })
      .catch(() => {
        if (active) setState({ status: 'error' });
      });
    return () => {
      active = false;
    };
  }, [fileId, getPdf]);

  useEffect(() => {
    if (state.status === 'error') announce(failedText);
  }, [state.status, failedText, announce]);

  const padding = fill ? 'p-4' : '';
  const loading = (
    <p className={`text-sm text-gray-500 dark:text-gray-400 ${padding}`}>
      {t('chatArtifacts.pdfPreviewLoading', 'Creating the PDF preview…')}
    </p>
  );
  if (state.status === 'loading') return loading;
  if (state.status === 'error') {
    return <p className={`text-sm text-red-700 dark:text-red-400 ${padding}`}>{failedText}</p>;
  }
  return (
    <div
      data-testid="office-pdf-preview"
      className={`flex w-full flex-col ${
        fill
          ? 'min-h-0 flex-1'
          : 'h-[65vh] overflow-hidden rounded-md border border-gray-200 dark:border-gray-700'
      }`}
    >
      <Suspense fallback={loading}>
        <PdfPassageViewer data={state.data} passages={NO_PASSAGES} fitWidth />
      </Suspense>
    </div>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { fetchIntegrationFileContent } from '../../../api/endpoints/integrationFiles';
import { isOriginalDiscarded, previewFormatFor } from '../utils/textPreview';
import { previewFailureOf } from '../utils/previewFailure';

const isCancelled = error => error?.name === 'AbortError' || error?.code === 'ERR_CANCELED';

/** The content of a source in one format; rejects for a PDF without any bytes. */
async function load(source, format, signal) {
  const response = await fetchIntegrationFileContent({
    integration: source.provider,
    ref: source.ref,
    format,
    responseType: format === 'text' ? 'text' : 'arraybuffer',
    signal
  });
  if (format === 'text') return String(response.data ?? '');
  // The other system can fail after it has sent its headers: a PDF of no bytes.
  if (response.data?.byteLength === 0) {
    throw Object.assign(new Error('Empty document'), { response: { status: 500 } });
  }
  return response.data;
}

/** What to show of a source: its PDF, else its text, else why there is neither. */
async function loadPreview(source, signal) {
  if (previewFormatFor(source) === 'text') {
    return { mode: 'text', data: await load(source, 'text', signal) };
  }
  let pdfError;
  try {
    return { mode: 'pdf', data: await load(source, 'pdf', signal) };
  } catch (error) {
    if (isCancelled(error)) throw error;
    pdfError = error;
  }
  // Only the text is kept: showing it is the preview, not a fallback.
  if (isOriginalDiscarded(pdfError)) {
    return { mode: 'text', data: await load(source, 'text', signal) };
  }
  // A document that is gone has no text either.
  if (previewFailureOf(pdfError) === 'notFound') throw pdfError;
  let text = '';
  try {
    text = await load(source, 'text', signal);
  } catch (error) {
    if (isCancelled(error)) throw error;
  }
  if (!text.trim()) throw pdfError;
  return { mode: 'text', data: text, pdfFailure: previewFailureOf(pdfError) };
}

/**
 * Loads what the preview shows of a source: the PDF rendition; the extracted
 * text when that is all the provider keeps, or when the PDF could not be made;
 * otherwise the reason there is nothing to show. The text is requested with
 * the user's own permissions, like the PDF, so the fallback shows nothing the
 * user may not read.
 *
 * @param {Object} source - `shared/sources/source.js`
 * @param {{enabled?: boolean}} [options] - `false`: load nothing (a source without a document)
 * @returns {{mode: 'pdf'|'text', data: ArrayBuffer|string|null, pdfFailure: string|null,
 *   failure: string|null, retry: () => void}} `data` is null while loading; `pdfFailure` is why
 *   the text stands in for the PDF; `failure` is why nothing can be shown
 *   (`utils/previewFailure.js`).
 */
export default function usePreviewContent(source, { enabled = true } = {}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState(null);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    const settle = result => {
      if (!controller.signal.aborted) setState({ source, attempt, ...result });
    };
    loadPreview(source, controller.signal).then(settle, error => {
      if (!isCancelled(error)) settle({ failure: previewFailureOf(error) });
    });
    return () => controller.abort();
  }, [source, enabled, attempt]);

  const retry = useCallback(() => setAttempt(value => value + 1), []);
  // The result of another source, or of the attempt before a retry, is not shown.
  const current = state?.source === source && state?.attempt === attempt ? state : null;
  return {
    mode: current?.mode || previewFormatFor(source),
    data: current?.data ?? null,
    pdfFailure: current?.pdfFailure || null,
    failure: current?.failure || null,
    retry
  };
}

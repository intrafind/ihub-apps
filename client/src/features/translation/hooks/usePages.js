// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { fetchTranslationPages } from '../../../api/endpoints/documentTranslations';
import { loadPdfjs } from '../../upload/utils/fileProcessing';

/** Several edits in a row are one new set of pages. */
const COLLECT_EDITS_MS = 1500;

async function openPages({ id, side, fetchPages }, signal) {
  const [data, pdfjs] = await Promise.all([fetchPages(id, side, { signal }), loadPdfjs()]);
  const document = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const { width, height } = (await document.getPage(1)).getViewport({ scale: 1 });
  return { document, ratio: height / width };
}

/**
 * The pages of one side of a translation, as a PDF opened in the browser.
 * After an edit the old pages stay until the new ones are there.
 *
 * @param {Object} params
 * @param {string} params.id - The translation.
 * @param {'original'|'translation'} params.side
 * @param {number} params.revision - Another number means other texts.
 * @param {boolean} params.isEnabled - Whether pages can be made here.
 * @param {() => void} [params.onUpdated] - New pages took the place of old ones.
 * @param {(id: string, side: string, options: { signal: AbortSignal }) => Promise<ArrayBuffer>}
 *   [params.fetchPages] - Where the pages come from; a function that stays the same.
 * @returns {{ document: Object|null, ratio: number, isOld: boolean, hasFailed: boolean,
 *   retry: () => void }}
 */
export function usePages({
  id,
  side,
  revision,
  isEnabled,
  onUpdated,
  fetchPages = fetchTranslationPages
}) {
  const [pages, setPages] = useState({ document: null, ratio: 9 / 16, revision: null });
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(null);
  const wanted = `${revision}/${attempt}`;
  const hasPagesRef = useRef(false);
  const onUpdatedRef = useRef(onUpdated);
  useEffect(() => {
    onUpdatedRef.current = onUpdated;
  });

  useEffect(() => {
    if (!isEnabled) return undefined;
    const abort = new AbortController();
    const load = async () => {
      try {
        const opened = await openPages({ id, side, fetchPages }, abort.signal);
        if (abort.signal.aborted) {
          opened.document.loadingTask.destroy();
          return;
        }
        if (hasPagesRef.current) onUpdatedRef.current?.();
        hasPagesRef.current = true;
        setPages({ ...opened, revision });
      } catch {
        if (!abort.signal.aborted) setFailed(wanted);
      }
    };
    const timer = setTimeout(load, hasPagesRef.current ? COLLECT_EDITS_MS : 0);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [id, side, revision, wanted, isEnabled, fetchPages]);

  // Frees a PDF when a newer one took its place, and the last one at the end.
  const { document } = pages;
  useEffect(() => () => void document?.loadingTask.destroy(), [document]);

  return {
    document,
    ratio: pages.ratio,
    isOld: Boolean(document) && pages.revision !== revision,
    hasFailed: failed === wanted,
    retry: () => setAttempt(count => count + 1)
  };
}

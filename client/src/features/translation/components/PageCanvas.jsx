// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';

/** Browsers refuse larger canvases, some of them silently. */
const LARGEST_SIDE_PX = 4096;

async function drawPage(document, number, width, canvas, signal) {
  const page = await document.getPage(number);
  if (signal.aborted) return;
  const size = page.getViewport({ scale: 1 });
  const sharpness = Math.min(
    window.devicePixelRatio || 1,
    LARGEST_SIDE_PX / width,
    LARGEST_SIDE_PX / ((width * size.height) / size.width)
  );
  const viewport = page.getViewport({ scale: (width / size.width) * sharpness });
  // Drawn beside the page, so the old picture stays until the new one is complete.
  const next = window.document.createElement('canvas');
  next.width = Math.floor(viewport.width);
  next.height = Math.floor(viewport.height);
  const task = page.render({ canvas: next, viewport });
  signal.addEventListener('abort', () => task.cancel(), { once: true });
  await task.promise;
  if (signal.aborted) return;
  canvas.width = next.width;
  canvas.height = next.height;
  canvas.getContext('2d').drawImage(next, 0, 0);
}

/**
 * One page of a PDF as a picture. It is drawn when it comes into view.
 *
 * @param {Object} props
 * @param {Object|null} props.document - Of pdf.js; without one the place stays empty.
 * @param {number} props.page - From 1.
 * @param {number} props.width - In CSS pixels.
 * @param {number} props.ratio - Height by width.
 * @param {string} [props.label] - Its name; without one it is decoration.
 */
function PageCanvas({ document, page, width, ratio, label }) {
  const canvasRef = useRef(null);
  const [isNear, setIsNear] = useState(false);

  useEffect(() => {
    if (isNear) return undefined;
    const observer = new IntersectionObserver(
      entries => entries.some(({ isIntersecting }) => isIntersecting) && setIsNear(true),
      { rootMargin: '200px' }
    );
    observer.observe(canvasRef.current);
    return () => observer.disconnect();
  }, [isNear]);

  useEffect(() => {
    if (!document || !isNear || width < 1) return undefined;
    const abort = new AbortController();
    // A page that cannot be drawn stays empty: the texts beside it are complete.
    drawPage(document, page, width, canvasRef.current, abort.signal).catch(() => {});
    return () => abort.abort();
  }, [document, page, width, isNear]);

  return (
    <canvas
      ref={canvasRef}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      className="block"
      style={{ width, height: width * ratio, backgroundColor: '#fff' }}
    />
  );
}

export default PageCanvas;

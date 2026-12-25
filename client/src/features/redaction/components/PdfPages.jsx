// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchRedactionPageImage } from '../api';

/** The smallest box a drag makes, as a share of the page's width and height. */
const MIN_BOX = 0.005;

const clamp = value => Math.min(1, Math.max(0, value));

/** Where a pointer is on an element, as shares of its width and height. */
function pointIn(element, event) {
  const rect = element.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / (rect.width || 1)),
    y: clamp((event.clientY - rect.top) / (rect.height || 1))
  };
}

const boxOf = (from, to) => [
  Math.min(from.x, to.x),
  Math.min(from.y, to.y),
  Math.max(from.x, to.x),
  Math.max(from.y, to.y)
];

const styleOf = ([x0, y0, x1, y1]) => ({
  left: `${x0 * 100}%`,
  top: `${y0 * 100}%`,
  width: `${(x1 - x0) * 100}%`,
  height: `${(y1 - y0) * 100}%`
});

/** The picture of one page, loaded once the page comes near the screen. */
function PageImage({ jobId, page, alt }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  const holderRef = useRef(null);

  useEffect(() => {
    let stopped = false;
    let objectUrl = null;
    const load = () => {
      fetchRedactionPageImage(jobId, page)
        .then(blob => {
          if (stopped) return;
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        })
        .catch(() => !stopped && setFailed(true));
    };
    let observer = null;
    if (typeof IntersectionObserver === 'function' && holderRef.current) {
      observer = new IntersectionObserver(
        entries => {
          if (entries.some(entry => entry.isIntersecting)) {
            observer.disconnect();
            load();
          }
        },
        { rootMargin: '600px' }
      );
      observer.observe(holderRef.current);
    } else {
      load();
    }
    return () => {
      stopped = true;
      observer?.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [jobId, page]);

  return (
    <div ref={holderRef} className="absolute inset-0">
      {url ? (
        <img src={url} alt={alt} className="w-full h-full select-none" draggable={false} />
      ) : (
        <div
          className={`w-full h-full ${failed ? 'bg-danger-subtle' : 'bg-surface-muted animate-pulse'}`}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

/** Whether the device has a touch screen, where a swipe must scroll. */
const hasTouch = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(any-pointer: coarse)').matches);

/**
 * The pages of a PDF in the review: each page's picture with what will be
 * redacted marked on it. A click on a mark unticks it or ticks it again; a
 * drag across a page with the mouse or a pen adds a box. On a touch screen a
 * swipe scrolls, and a finger draws only after "Draw boxes" is switched on.
 * The findings list next to it does the same from the keyboard.
 */
export default function PdfPages({
  job,
  findings,
  isActive,
  focused,
  saving,
  onToggle,
  onDrawArea
}) {
  const { t } = useTranslation();
  const [drawing, setDrawing] = useState(null);
  const [touchDraws, setTouchDraws] = useState(false);
  const [touchScreen] = useState(hasTouch);
  const pages = job.pages || [];

  const titleOf = finding => {
    const kind = t(`redaction.kinds.${finding.kind}`);
    return finding.text ? `${kind}: ${finding.text}` : kind;
  };

  const marksOf = pageNumber =>
    findings.flatMap(finding =>
      (finding.boxes || [])
        .filter(place => place.page === pageNumber)
        .map((place, index) => ({ finding, box: place.box, key: `${finding.id}-${index}` }))
    );

  const start = (pageNumber, event) => {
    if (saving || event.button !== 0) return;
    if (event.pointerType === 'touch' && !touchDraws) return;
    event.preventDefault();
    const from = pointIn(event.currentTarget, event);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrawing({ page: pageNumber, from, to: from });
  };
  const move = (pageNumber, event) => {
    if (drawing?.page !== pageNumber) return;
    const to = pointIn(event.currentTarget, event);
    setDrawing(current => (current ? { ...current, to } : current));
  };
  const end = (pageNumber, event) => {
    if (drawing?.page !== pageNumber) return;
    const box = boxOf(drawing.from, pointIn(event.currentTarget, event));
    setDrawing(null);
    if (box[2] - box[0] >= MIN_BOX && box[3] - box[1] >= MIN_BOX) {
      onDrawArea(pageNumber, box);
    }
  };

  return (
    <div className="space-y-4" data-testid="redaction-pages">
      {touchScreen && (
        <div className="sticky top-0 z-10 flex justify-end">
          <button
            type="button"
            aria-pressed={touchDraws}
            onClick={() => setTouchDraws(on => !on)}
            className={`px-3 py-1.5 text-sm rounded-md border shadow-sm ${
              touchDraws
                ? 'bg-primary text-white border-primary'
                : 'bg-button-secondary text-button-secondary-fg border-button-secondary-border'
            }`}
            data-testid="redaction-touch-draw"
          >
            {t(touchDraws ? 'redaction.touchDrawOn' : 'redaction.touchDrawOff')}
          </button>
        </div>
      )}
      {pages.map((page, index) => {
        const pageNumber = index + 1;
        const label = t('redaction.pageOf', { n: pageNumber, count: pages.length });
        return (
          <figure key={pageNumber} className="m-0" data-page={pageNumber}>
            <figcaption className="mb-1 text-xs text-fg-muted">{label}</figcaption>
            {/* Drawing is an extra for the mouse: the list and the form are the keyboard way. */}
            <div
              className={`relative w-full border border-line bg-white shadow-sm cursor-crosshair ${
                touchDraws ? 'touch-none' : 'touch-pan-y'
              }`}
              style={{ aspectRatio: `${page.width} / ${page.height}` }}
              onPointerDown={event => start(pageNumber, event)}
              onPointerMove={event => move(pageNumber, event)}
              onPointerUp={event => end(pageNumber, event)}
              onPointerCancel={() => setDrawing(null)}
              data-testid={`redaction-page-${pageNumber}`}
            >
              <PageImage jobId={job.id} page={pageNumber} alt={label} />
              {marksOf(pageNumber).map(({ finding, box, key }) => {
                const active = isActive(finding);
                return (
                  <button
                    key={key}
                    type="button"
                    tabIndex={-1}
                    disabled={saving}
                    data-finding={finding.id}
                    title={titleOf(finding)}
                    aria-label={t(active ? 'redaction.untickMark' : 'redaction.tickMark', {
                      text: finding.text || t('redaction.area')
                    })}
                    onPointerDown={event => event.stopPropagation()}
                    onClick={() => onToggle(finding)}
                    className={`absolute ${
                      active
                        ? 'bg-black/80 hover:bg-black/60'
                        : 'bg-transparent border-2 border-dashed border-danger'
                    } ${focused === finding.id ? 'ring-2 ring-focus ring-offset-1' : ''}`}
                    style={styleOf(box)}
                  />
                );
              })}
              {drawing?.page === pageNumber && (
                <div
                  className="absolute bg-black/40 border border-black pointer-events-none"
                  style={styleOf(boxOf(drawing.from, drawing.to))}
                />
              )}
            </div>
          </figure>
        );
      })}
    </div>
  );
}

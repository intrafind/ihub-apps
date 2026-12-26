// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../shared/components/Icon';
import { useAnnounce } from '../../shared/announce/AnnouncerProvider';
import { useFocusTrap } from '../../shared/hooks/useFocusTrap';
import SlideView from './SlideView';
import { SHOW_CSS, showParts } from './slideShow';

/**
 * iHub Slides: a presentation iHub made, looked through and presented in the
 * browser from its slide plan. The preview lists the slides with their speaker
 * notes; "Present" shows one slide at a time on the whole screen, stepped
 * with the arrow keys, the space bar or a click, and left with Escape. A web deck may also show
 * the parts of a slide one after another and move between slides (`slideShow.js`).
 *
 * @param {Object} props
 * @param {Object} props.deck - From `readDeck`.
 * @param {boolean} [props.fill] - The viewer gives the whole pane, not a framed panel.
 */
export default function SlideDeck({ deck, fill = false }) {
  const { t } = useTranslation();
  const [presenting, setPresenting] = useState(null);
  const [notes, setNotes] = useState(false);
  const count = deck.slides.length;
  const hasNotes = deck.slides.some(s => typeof s.notes === 'string' && s.notes.trim());

  return (
    <div
      className={`flex min-h-0 flex-col ${fill ? 'h-full flex-1' : 'max-h-[65vh]'}`}
      data-testid="slide-deck"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className="text-sm text-fg-secondary">
          {t('slides.count', '{{count}} slides', { count })}
        </span>
        <span className="flex-1" />
        {hasNotes && (
          <label className="inline-flex items-center gap-2 text-sm text-fg-secondary">
            <input
              type="checkbox"
              className="rounded border-line-control"
              checked={notes}
              onChange={event => setNotes(event.target.checked)}
            />
            {t('slides.showNotes', 'Speaker notes')}
          </label>
        )}
        <button
          type="button"
          onClick={() => setPresenting(0)}
          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-on-primary hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon name="play" size="sm" />
          {t('slides.present', 'Present')}
        </button>
      </div>
      <ol className="min-h-0 flex-1 space-y-4 overflow-auto bg-subtle p-4">
        {deck.slides.map((slide, index) => (
          // eslint-disable-next-line @eslint-react/no-array-index-key -- slides have no ids; their place is their identity
          <li key={index} className="mx-auto max-w-4xl">
            <button
              type="button"
              onClick={() => setPresenting(index)}
              className="block w-full overflow-hidden rounded-md text-left shadow-sm ring-1 ring-line hover:ring-2 hover:ring-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              aria-label={t('slides.presentFrom', 'Present from slide {{number}}: {{title}}', {
                number: index + 1,
                title: slide.title || ''
              })}
            >
              <SlideView slide={slide} deck={deck} number={index + 1} />
            </button>
            {notes && typeof slide.notes === 'string' && slide.notes.trim() && (
              <p className="mt-2 whitespace-pre-line text-sm text-fg-secondary">{slide.notes}</p>
            )}
          </li>
        ))}
      </ol>
      {presenting !== null && (
        <Presenter
          deck={deck}
          start={presenting}
          showNotes={notes}
          onClose={() => setPresenting(null)}
        />
      )}
    </div>
  );
}

const NEXT = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'];
const PREVIOUS = ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'];

/** One slide at a time over the whole screen. */
function Presenter({ deck, start, showNotes, onClose }) {
  const { t } = useTranslation();
  // The slide, how many of its parts are shown (all with `Infinity`), and the way it came in.
  const [{ index, step, back }, setPlace] = useState({ index: start, step: 0, back: false });
  // Whether the slide still has parts to show.
  const [more, setMore] = useState(false);
  const [notes, setNotes] = useState(showNotes);
  const rootRef = useRef(null);
  const slideButtonRef = useRef(null);
  const last = deck.slides.length - 1;
  // Tab stays inside the presentation; closing it returns focus to the button that opened it.
  useFocusTrap(rootRef, { isActive: true, initialFocusRef: rootRef });
  const announce = useAnnounce();
  const announced = t('slides.presenting', 'Presentation, slide {{number}} of {{count}}', {
    number: index + 1,
    count: last + 1
  });
  // A screen reader hears where the presentation is after each step.
  useEffect(() => {
    announce(announced);
  }, [announce, announced]);
  const slide = deck.slides[index];
  const stepwise = slide.reveal === true;
  // The parts of the slide are found in what was drawn: only the slide view knows them.
  useLayoutEffect(() => {
    const parts = stepwise ? showParts(slideButtonRef.current, step) : 0;
    setMore(step < parts);
  }, [index, step, stepwise]);
  const jump = useCallback(to => setPlace({ index: to, step: 0, back: false }), []);
  const next = () => {
    if (more) setPlace(place => ({ ...place, step: place.step + 1 }));
    else if (index < last) jump(index + 1);
  };
  const previous = () => {
    const parts = stepwise ? showParts(slideButtonRef.current, step) : 0;
    const shown = Math.min(step, parts);
    if (shown > 0) setPlace(place => ({ ...place, step: shown - 1 }));
    // A slide gone back to is complete, as it was when it was left.
    else if (index > 0) setPlace({ index: index - 1, step: Infinity, back: true });
  };

  const close = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    onClose();
  }, [onClose]);

  useEffect(() => {
    const element = rootRef.current;
    // The whole screen where the browser allows it; the overlay covers the window anyway.
    element?.requestFullscreen?.().catch(() => {});
    const onFullscreen = () => {
      if (!document.fullscreenElement) onClose();
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, [onClose]);

  // The keys work wherever focus is while the presentation covers the page.
  const keyHandlerRef = useRef(null);
  useEffect(() => {
    const onKey = event => keyHandlerRef.current?.(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const onKey = event => {
    // Enter and Space on a toolbar button press that button, not "next slide".
    const onOtherButton =
      event.target instanceof Element &&
      event.target.closest('button') &&
      event.target !== slideButtonRef.current;
    if ((event.key === 'Enter' || event.key === ' ') && onOtherButton) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (NEXT.includes(event.key)) {
      event.preventDefault();
      next();
    } else if (PREVIOUS.includes(event.key)) {
      event.preventDefault();
      previous();
    } else if (event.key === 'Home') {
      jump(0);
    } else if (event.key === 'End') {
      jump(last);
    } else if (event.key === 'n' || event.key === 'N') {
      setNotes(value => !value);
    }
  };
  useEffect(() => {
    keyHandlerRef.current = onKey;
  });

  const ratio = deck.size?.ratio || (deck.aspectRatio === '4:3' ? 4 / 3 : 16 / 9);
  const note = notes && typeof slide.notes === 'string' ? slide.notes.trim() : '';

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('slides.presenting', 'Presentation, slide {{number}} of {{count}}', {
        number: index + 1,
        count: last + 1
      })}
      tabIndex={-1}
      className="fixed inset-0 z-[100] flex flex-col bg-black text-white outline-none"
      data-testid="slide-presenter"
    >
      <style>{SHOW_CSS}</style>
      <div className="flex min-h-0 flex-1 items-center justify-center p-2">
        <button
          ref={slideButtonRef}
          type="button"
          onClick={next}
          className="block cursor-pointer overflow-hidden focus:outline-none"
          style={{ width: `min(100%, calc((100vh - ${note ? '9rem' : '4rem'}) * ${ratio}))` }}
          aria-label={t('slides.next', 'Next slide')}
        >
          <div
            key={index}
            data-slide-in={deck.transition || undefined}
            data-slide-back={back ? '' : undefined}
          >
            <SlideView slide={slide} deck={deck} number={index + 1} />
          </div>
        </button>
      </div>
      {note && (
        <p className="mx-auto max-h-20 max-w-4xl overflow-auto whitespace-pre-line px-4 text-sm text-white/85">
          {note}
        </p>
      )}
      <div className="flex items-center justify-center gap-3 py-2 text-sm text-white/75">
        <button
          type="button"
          onClick={previous}
          disabled={index === 0 && step === 0}
          className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-40"
          aria-label={t('slides.previous', 'Previous slide')}
        >
          <Icon name="chevron-left" size="sm" />
        </button>
        <span>
          {index + 1} / {last + 1}
        </span>
        <button
          type="button"
          onClick={next}
          disabled={index === last && !more}
          className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-40"
          aria-label={t('slides.next', 'Next slide')}
        >
          <Icon name="chevron-right" size="sm" />
        </button>
        <button type="button" onClick={close} className="ml-4 rounded px-2 py-1 hover:bg-white/10">
          {t('slides.endShow', 'End (Esc)')}
        </button>
      </div>
    </div>,
    document.body
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { splitByPassages } from '../utils/textPreview';
import {
  DOCUMENT_TEXT_REGION_FOCUS_CLASS,
  assignRef,
  documentTextRegionProps
} from '../utils/documentTextRegion';

/**
 * The text sibling of `PdfPassageViewer` (#1036, spec 2 §5.1): a document
 * kept as text only, with the cited passages highlighted. It reports its
 * state the same way (`onStateChange`) and is driven through the same
 * control (`controlRef.current.nextMatch()` / `previousMatch()`), so the
 * preview's toolbar works for both.
 *
 * The scrolling text is a named region in the Tab order (`role="region"`,
 * "Document text"), so it can be scrolled with the keyboard and Enter /
 * Shift+Enter step through the highlights while it has focus; `regionRef`
 * hands it to the preview, which focuses it when the document has loaded.
 *
 * @param {Object} props
 * @param {string} props.text
 * @param {string[]} props.passages - Passage texts to highlight.
 * @param {{current: Object|null}} props.controlRef
 * @param {(state: {loading: boolean, numPages: number, totalMatches: number,
 *   currentMatch: number}) => void} props.onStateChange
 * @param {((node: HTMLElement|null) => void)|{current: HTMLElement|null}} [props.regionRef] -
 *   Receives the scrolling text region.
 * @returns {JSX.Element}
 */
function TextPassageViewer({ text, passages, controlRef, onStateChange, regionRef }) {
  const { t } = useTranslation();
  const containerRef = useRef(null);
  const setContainer = useCallback(
    node => {
      containerRef.current = node;
      assignRef(regionRef, node);
    },
    [regionRef]
  );
  const { segments, matches } = useMemo(() => splitByPassages(text, passages), [text, passages]);
  const [current, setCurrent] = useState(matches > 0 ? 0 : -1);

  // A new passage selection starts at its first highlight.
  const [shownFor, setShownFor] = useState(segments);
  if (shownFor !== segments) {
    setShownFor(segments);
    setCurrent(matches > 0 ? 0 : -1);
  }

  // Bumped by next/previous so a step scrolls even when it lands on the same
  // highlight (a single match).
  const [stepCount, setStepCount] = useState(0);

  useEffect(() => {
    onStateChange?.({ loading: false, numPages: 0, totalMatches: matches, currentMatch: current });
  }, [current, matches, onStateChange]);

  // Scroll on every new passage selection too: switching from one passage
  // chip to another keeps `current` at 0 and `matches` at 1.
  useEffect(() => {
    if (current < 0) return;
    const mark = containerRef.current?.querySelector(`[data-match="${current}"]`);
    mark?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [current, segments, stepCount]);

  useEffect(() => {
    if (!controlRef) return undefined;
    const step = delta => {
      setCurrent(index => (matches > 0 ? (index + delta + matches) % matches : -1));
      setStepCount(count => count + 1);
    };
    controlRef.current = {
      nextMatch: () => step(1),
      previousMatch: () => step(-1)
    };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, matches]);

  return (
    <div
      ref={setContainer}
      {...documentTextRegionProps(t)}
      className={`flex-1 min-h-0 overflow-y-auto bg-gray-50 dark:bg-gray-900 p-4 sm:p-8 ${DOCUMENT_TEXT_REGION_FOCUS_CLASS}`}
    >
      <pre
        className="max-w-4xl mx-auto whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-gray-800 dark:text-gray-200 bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6"
        data-testid="text-passage-viewer"
      >
        {segments.map(segment =>
          segment.match === null ? (
            <span key={segment.at}>{segment.text}</span>
          ) : (
            <mark
              key={segment.at}
              data-match={segment.match}
              className={`rounded-sm px-0.5 ${
                segment.match === current
                  ? 'bg-amber-300 dark:bg-amber-500/70 text-gray-900'
                  : 'bg-amber-100 dark:bg-amber-700/40 text-inherit'
              }`}
            >
              {segment.text}
            </mark>
          )
        )}
      </pre>
    </div>
  );
}

export default TextPassageViewer;

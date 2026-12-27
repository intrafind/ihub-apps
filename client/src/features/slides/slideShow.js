// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What moves while a web deck is presented: the parts of a slide that appear one after another
 * (`reveal`) and the change from one slide to the next (`transition`). Used by the presenter of
 * iHub Slides and by the web page a deck is downloaded as (`webPageOfDeck.jsx`), so both present
 * a deck the same way.
 */

/**
 * The motion. A reader who asks the system for less motion gets the steps without it. Parts are
 * hidden, not removed: the slide keeps its layout, and a screen reader is not told of them early.
 */
export const SHOW_CSS = `
[data-reveal], [data-reveal-with] { transition: opacity 0.35s ease, visibility 0.35s; }
[data-part-hidden] { opacity: 0 !important; visibility: hidden; }
@keyframes ihub-slide-fade { from { opacity: 0; } }
@keyframes ihub-slide-next { from { opacity: 0; transform: translateX(8%); } }
@keyframes ihub-slide-back { from { opacity: 0; transform: translateX(-8%); } }
[data-slide-in="fade"] { animation: ihub-slide-fade 0.4s ease; }
[data-slide-in="slide"] { animation: ihub-slide-next 0.4s ease; }
[data-slide-in="slide"][data-slide-back] { animation-name: ihub-slide-back; }
@media (prefers-reduced-motion: reduce) {
  [data-reveal], [data-reveal-with] { transition: none; }
  [data-slide-in] { animation: none !important; }
}
`;

/**
 * Show the first `step` parts of a drawn slide and hide the others.
 *
 * Self-contained: its source is written into the downloaded web page, so it uses nothing from
 * this module.
 *
 * @param {Element|null} root - Holds the slide.
 * @param {number} step
 * @returns {number} How many parts the slide has.
 */
export function showParts(root, step) {
  let count = 0;
  let arrows = [];
  if (!root) return count;
  root.querySelectorAll('[data-reveal], [data-reveal-with]').forEach(element => {
    // A part inside another one appears with it.
    if (element.parentElement.closest('[data-reveal]')) return;
    let place = count;
    if (element.hasAttribute('data-reveal')) {
      count += 1;
      arrows = [];
    } else if (element.getAttribute('data-reveal-with') === 'previous') place = count - 1;
    else arrows.push(element);
    element.toggleAttribute('data-part-hidden', place >= step);
  });
  // An arrow no part comes after belongs to the part before it.
  arrows.forEach(arrow => arrow.toggleAttribute('data-part-hidden', count - 1 >= step));
  return count;
}

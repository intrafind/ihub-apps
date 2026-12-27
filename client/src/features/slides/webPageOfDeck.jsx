// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import SlideView from './SlideView';
import { readDeck } from './readDeck';
import { SHOW_CSS, showParts } from './slideShow';

/**
 * A web deck as one web page: every slide, its speaker notes and a small presenter in a single
 * `.html` file that works offline in any browser, without iHub.
 *
 * The slides are drawn once out of sight, at the width of a screen, and their markup is written
 * into the page; charts then have the sizes they have in iHub. Nothing the model wrote becomes
 * markup: React escaped it when it drew the slides.
 */

/** The width the slides are drawn at, in pixels. */
const DRAW_WIDTH = 1280;

/** The Tailwind classes the slides are drawn with, as the page's own style sheet. */
export const SLIDE_CLASSES = Object.freeze({
  absolute: 'position:absolute',
  block: 'display:block',
  'border-collapse': 'border-collapse:collapse',
  flex: 'display:flex',
  'flex-1': 'flex:1 1 0%',
  'flex-auto': 'flex:1 1 auto',
  'flex-col': 'flex-direction:column',
  'flex-wrap': 'flex-wrap:wrap',
  'gap-[0.4em]': 'gap:0.4em',
  'gap-[0.5em]': 'gap:0.5em',
  grid: 'display:grid',
  'grid-cols-2': 'grid-template-columns:repeat(2,minmax(0,1fr))',
  'grid-rows-2': 'grid-template-rows:repeat(2,minmax(0,1fr))',
  'h-full': 'height:100%',
  'inline-flex': 'display:inline-flex',
  'inset-0': 'inset:0',
  invisible: 'visibility:hidden',
  'items-baseline': 'align-items:baseline',
  'items-center': 'align-items:center',
  'items-stretch': 'align-items:stretch',
  'justify-between': 'justify-content:space-between',
  'justify-center': 'justify-content:center',
  'justify-end': 'justify-content:flex-end',
  'left-0': 'left:0',
  'min-h-0': 'min-height:0',
  'min-w-0': 'min-width:0',
  'mt-auto': 'margin-top:auto',
  'object-contain': 'object-fit:contain',
  'object-fill': 'object-fit:fill',
  'overflow-hidden': 'overflow:hidden',
  'overflow-visible': 'overflow:visible',
  'pointer-events-none': 'pointer-events:none',
  relative: 'position:relative',
  'right-0': 'right:0',
  'rounded-[0.3em]': 'border-radius:0.3em',
  'rounded-full': 'border-radius:9999px',
  'self-center': 'align-self:center',
  'self-start': 'align-self:flex-start',
  'shrink-0': 'flex-shrink:0',
  'space-y-[0.35em]': '',
  'top-0': 'top:0',
  'w-full': 'width:100%'
});

/** The width of a printed page, in inches: that of a widescreen slide in PowerPoint. */
const PRINT_WIDTH = 13.333;

/** The page's style sheet, for slides of one ratio (width / height). */
const pageCss = ratio => `
*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }
html { font-family: system-ui, sans-serif; line-height: 1.5; background: #111; color: #fff; }
h2 { font-size: inherit; font-weight: inherit; }
ol { list-style: none; }
img, svg { display: block; vertical-align: middle; }
table { text-indent: 0; border-color: inherit; }
.space-y-\\[0\\.35em\\] > * + * { margin-top: 0.35em; }
${Object.entries(SLIDE_CLASSES)
  .filter(([, css]) => css)
  .map(([name, css]) => `.${name.replace(/[^a-zA-Z0-9_-]/g, '\\$&')}{${css}}`)
  .join('\n')}
body { min-height: 100vh; }
#deck { height: calc(100vh - 3rem); display: flex; align-items: center; justify-content: center; cursor: pointer; }
.page { display: none; width: min(100vw, calc((100vh - 3rem) * var(--ratio))); overflow: hidden; }
.page[data-on] { display: block; }
#bar { height: 3rem; display: flex; align-items: center; justify-content: center; gap: 1rem; color: #ccc; font-size: 0.875rem; }
#bar button { background: none; color: inherit; font: inherit; padding: 0.25rem 0.75rem; cursor: pointer; border-radius: 0.25rem; }
#bar button:hover { background: #333; }
#bar button:focus-visible { outline: 2px solid #fff; }
#notes { position: fixed; inset: auto 0 3rem 0; max-height: 30vh; overflow: auto; white-space: pre-line; background: rgba(0,0,0,0.85); padding: 1rem 10vw; font-size: 0.95rem; }
#notes:empty { display: none; }
${SHOW_CSS}
/* After the rules above, so that a page printed in the middle of a slide shows all of it. */
@media print {
  @page { size: ${PRINT_WIDTH}in ${(PRINT_WIDTH / ratio).toFixed(3)}in; margin: 0; }
  #bar, #notes { display: none; }
  #deck { display: block; height: auto; }
  /* Cut at the page's height: a rounded pixel more would start another page. */
  .page { display: block; width: 100%; max-height: 100vh; break-after: page; }
  .page:last-child { break-after: auto; }
  [data-part-hidden] { opacity: 1 !important; visibility: visible !important; }
}
`;

/** Gives the slides the pictures that `sharePictures` took out of them. */
const PICTURES = `
pictures.forEach(function (picture, index) {
  document.documentElement.style.setProperty('--picture-' + index, 'url("' + picture + '")');
});
Array.prototype.forEach.call(document.querySelectorAll('img[data-picture]'), function (img) {
  img.src = pictures[Number(img.getAttribute('data-picture'))];
});
`;

/** The page's presenter: plain JavaScript, written into the page as it stands. */
const PRESENTER = `
var pages = Array.prototype.slice.call(document.querySelectorAll('.page'));
var bar = document.getElementById('place'), notes = document.getElementById('notes');
var index = Math.min(pages.length, Math.max(1, Number(location.hash.slice(1)) || 1)) - 1;
var step = 0, withNotes = false;
function parts(shown) {
  return pages[index].hasAttribute('data-stepwise') ? showParts(pages[index], shown) : 0;
}
function place(to, shown, back) {
  pages[index].removeAttribute('data-on');
  index = to;
  var frame = pages[index].firstElementChild;
  frame.toggleAttribute('data-slide-back', back);
  pages[index].setAttribute('data-on', '');
  step = Math.min(shown, parts(shown));
  bar.textContent = (index + 1) + ' / ' + pages.length;
  history.replaceState(null, '', '#' + (index + 1));
  showNotes();
}
function showNotes() {
  notes.textContent = withNotes ? pages[index].getAttribute('data-notes') || '' : '';
}
function next() {
  if (step < parts(step)) { step += 1; parts(step); }
  else if (index < pages.length - 1) place(index + 1, 0, false);
}
function previous() {
  if (step > 0) { step -= 1; parts(step); }
  else if (index > 0) place(index - 1, Infinity, true);
}
document.getElementById('deck').addEventListener('click', next);
document.getElementById('next').addEventListener('click', next);
document.getElementById('previous').addEventListener('click', previous);
document.addEventListener('keydown', function (event) {
  var key = event.key;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if ((key === 'Enter' || key === ' ') && event.target.closest('button')) return;
  if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].indexOf(key) !== -1) { event.preventDefault(); next(); }
  else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].indexOf(key) !== -1) { event.preventDefault(); previous(); }
  else if (key === 'Home') place(0, 0, false);
  else if (key === 'End') place(pages.length - 1, 0, false);
  else if (key === 'n' || key === 'N') { withNotes = !withNotes; showNotes(); }
  else if ((key === 'f' || key === 'F') && document.documentElement.requestFullscreen) {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  }
});
place(index, 0, false);
`;

const escapeHtml = text =>
  String(text ?? '').replace(
    /[&<>"']/g,
    ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );

/** The words of the page's own buttons, in the language of the deck. */
const WORDS = {
  en: {
    next: 'Next slide',
    previous: 'Previous slide',
    keys: 'Arrow keys, N: notes, F: full screen'
  },
  de: {
    next: 'Nächste Folie',
    previous: 'Vorherige Folie',
    keys: 'Pfeiltasten, N: Notizen, F: Vollbild'
  }
};

/** Wait until the browser has laid out what was drawn and the charts have taken their size. */
const laidOut = () => new Promise(resolve => setTimeout(resolve, 60));

/**
 * Take the pictures out of drawn slides, so that the page holds each one once: a template's
 * background and logo are on every slide, and written there they would make a long deck huge.
 *
 * @param {Element[]} slides - Changed in place.
 * @returns {string[]} The pictures as `data:` addresses, in the order the slides refer to them.
 */
function sharePictures(slides) {
  const pictures = [];
  const placeOf = picture => {
    if (!pictures.includes(picture)) pictures.push(picture);
    return pictures.indexOf(picture);
  };
  for (const slide of slides) {
    for (const img of slide.querySelectorAll('img[src^="data:"]')) {
      img.setAttribute('data-picture', placeOf(img.getAttribute('src')));
      img.removeAttribute('src');
    }
    for (const element of slide.querySelectorAll('[style*="data:"]')) {
      const picture = /^url\("(data:[^"]+)"\)$/.exec(element.style.backgroundImage)?.[1];
      if (picture) element.style.backgroundImage = `var(--picture-${placeOf(picture)})`;
    }
  }
  return pictures;
}

/** The markup of every slide of a deck, drawn out of sight, and the pictures it refers to. */
async function drawSlides(deck) {
  const stage = document.createElement('div');
  stage.setAttribute('aria-hidden', 'true');
  stage.style.cssText = `position:fixed;left:-${DRAW_WIDTH * 4}px;top:0;width:${DRAW_WIDTH}px;pointer-events:none`;
  document.body.appendChild(stage);
  const root = createRoot(stage);
  try {
    // Nobody sees this stage: the slides must be drawn before their size is read.
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync
    flushSync(() =>
      root.render(
        deck.slides.map((slide, index) => (
          // eslint-disable-next-line @eslint-react/no-array-index-key -- slides have no ids; their place is their identity
          <div key={index}>
            <SlideView slide={slide} deck={deck} number={index + 1} />
          </div>
        ))
      )
    );
    await laidOut();
    const slides = Array.from(stage.children, child => child.cloneNode(true));
    const pictures = sharePictures(slides);
    return { slides: slides.map(slide => slide.innerHTML), pictures };
  } finally {
    root.unmount();
    stage.remove();
  }
}

/**
 * The web page of a deck.
 *
 * @param {Object} deck - From `readDeck`.
 * @returns {Promise<string>}
 */
export async function pageOfDeck(deck) {
  const { slides, pictures } = await drawSlides(deck);
  const words =
    WORDS[
      String(deck.language || '')
        .slice(0, 2)
        .toLowerCase()
    ] || WORDS.en;
  const ratio = deck.size?.ratio || (deck.aspectRatio === '4:3' ? 4 / 3 : 16 / 9);
  const pages = slides.map((markup, index) => {
    const { reveal, notes } = deck.slides[index];
    const note = typeof notes === 'string' ? notes.trim() : '';
    return `<section class="page"${reveal ? ' data-stepwise' : ''}${note ? ` data-notes="${escapeHtml(note)}"` : ''}><div data-slide-in="${escapeHtml(deck.transition || 'none')}">${markup}</div></section>`;
  });
  return `<!DOCTYPE html>
<html lang="${escapeHtml(deck.language || 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(deck.title || deck.slides[0]?.title)}</title>
<style>${pageCss(ratio)}</style>
</head>
<body style="--ratio:${ratio}">
<main id="deck">
${pages.join('\n')}
</main>
<div id="notes"></div>
<div id="bar">
<button id="previous" type="button" aria-label="${words.previous}">‹</button>
<span id="place" aria-live="polite"></span>
<button id="next" type="button" aria-label="${words.next}">›</button>
<span>${words.keys}</span>
</div>
<script>
var pictures = ${JSON.stringify(pictures).replace(/</g, '\\u003c')};
${PICTURES}
var showParts = ${showParts.toString()};
${PRESENTER}
</script>
</body>
</html>
`;
}

/**
 * A stored web deck as the web page it is downloaded as.
 *
 * @param {Blob} blob - The `.slides` file.
 * @returns {Promise<Blob>}
 * @throws {Error} when the file is not a deck iHub can draw.
 */
export async function webPageOfDeck(blob) {
  const deck = await readDeck(blob);
  if (!deck) throw new Error('The file is not a web deck');
  return new Blob([await pageOfDeck(deck)], { type: 'text/html' });
}

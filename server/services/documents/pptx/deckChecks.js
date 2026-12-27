// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Checks of a whole deck, after its slides are read: what a reader would
 * notice at once but no single slide shows. Each finding is a warning for the
 * model, with the slide numbers, so it can fix them with `edit_pptx`.
 *
 * - Text left from a draft or a template ("Lorem ipsum", "[Insert …]", "TODO").
 * - The same title on several slides.
 * - A run of slides that are only bullet text.
 * - Slides that leave most of their page empty.
 */

/**
 * Text that marks unfinished content: filler text, a bracketed prompt (not a
 * Markdown link), a template field. Case does not matter here.
 */
const FILLER =
  /\b(lorem ipsum|dolor sit amet)\b|\[(insert|add|your|placeholder|todo|tbd|platzhalter|hier)\b[^\]]{0,60}\](?!\()|<(insert|placeholder)[^>]{0,40}>|\{\{[^}]{1,40}\}\}/i;

/** The work markers, in capitals only: "todo" is an ordinary Spanish and Portuguese word. */
const MARKERS = /\b(TODO|TBD|FIXME|XXX)\b/;

/**
 * The unfinished part of a text, or null.
 * @param {string} text
 * @returns {string|null}
 */
export function placeholderIn(text) {
  return (FILLER.exec(text) || MARKERS.exec(text))?.[0] ?? null;
}

/** How many slides of only bullet text in a row are reported. */
export const MONOTONY_RUN = 4;

/** Every string of a slide's content, for the text checks. */
function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => stringsOf(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      // Picture data is no text.
      if (key === 'dataUri' || key === 'image' || key === 'pixels') continue;
      stringsOf(item, out);
    }
  }
  return out;
}

/** Whether a slide is only text: no cards, steps, callouts, figures, diagrams or shapes. */
function onlyText(slide) {
  if (slide.kind !== 'content' && slide.kind !== 'twoColumn') return false;
  const blocks = [slide, slide.left, slide.right].filter(Boolean);
  if (!blocks.some(block => block.text)) return false;
  return !blocks.some(
    block =>
      block.rows ||
      block.metrics ||
      block.table ||
      block.chart ||
      block.image ||
      block.cards ||
      block.steps ||
      block.callout ||
      block.split ||
      block.shapes ||
      block.diagram
  );
}

/** Decks shorter than this are drafts or tests of one slide: empty pages are not reported. */
const MIN_DECK = 4;
/** A slide of text, a callout, steps or a timeline with fewer characters leaves its page half empty. */
const THIN_TEXT = 260;
const FILLING = ['rows', 'cards', 'metrics', 'table', 'chart', 'image', 'shapes', 'left', 'right'];

/** Whether a content slide has so little on it that most of the page stays empty. */
function mostlyEmpty(slide) {
  if (slide.kind !== 'content' || FILLING.some(key => slide[key])) return false;
  if (slide.diagram && slide.diagram.kind !== 'timeline') return false;
  if (!slide.text && !slide.steps && !slide.callout && !slide.diagram) return false;
  const { title: _title, slots: _slots, notes: _notes, kind: _kind, ...content } = slide;
  return stringsOf(content).join('').length < THIN_TEXT;
}

const list = numbers =>
  numbers.length > 2 && numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1)
    ? `${numbers[0]}–${numbers[numbers.length - 1]}`
    : numbers.join(', ');

/**
 * The warnings for a deck.
 *
 * @param {Array<Object>} slides - Sanitized slides (`sanitizeSlides`).
 * @returns {string[]}
 */
export function deckWarnings(slides) {
  const warnings = [];

  const unfinished = [];
  slides.forEach((slide, index) => {
    const { notes: _notes, layoutName: _layoutName, ...content } = slide;
    const hit = stringsOf(content).map(placeholderIn).find(Boolean);
    if (hit) unfinished.push({ n: index + 1, text: hit });
  });
  if (unfinished.length) {
    warnings.push(
      `Slide${unfinished.length > 1 ? 's' : ''} ${unfinished.map(u => `${u.n} ("${u.text.slice(0, 30)}")`).join(', ')}: text that looks unfinished. Replace it with the real content, or leave it out.`
    );
  }

  const byTitle = new Map();
  slides.forEach((slide, index) => {
    if (slide.kind === 'section' || slide.kind === 'title' || !slide.title) return;
    const key = slide.title.trim().toLowerCase();
    byTitle.set(key, [...(byTitle.get(key) || []), index + 1]);
  });
  for (const numbers of byTitle.values()) {
    if (numbers.length > 1) {
      warnings.push(
        `Slides ${list(numbers)} have the same title. Give each slide a title that states its own point (or mark continued slides, e.g. "(2/2)").`
      );
    }
  }

  let run = [];
  const flush = () => {
    if (run.length >= MONOTONY_RUN) {
      warnings.push(
        `Slides ${list(run)} are all bullet text. Turn some of them into cards, steps, a callout, metrics, a chart or a diagram (matrix, timeline, funnel) so the deck has a visual rhythm.`
      );
    }
    run = [];
  };
  slides.forEach((slide, index) => {
    if (onlyText(slide)) run.push(index + 1);
    else flush();
  });
  flush();
  // Spread out, bullet slides still make a deck of bullets.
  const bodies = slides.filter(slide => slide.kind === 'content' || slide.kind === 'twoColumn');
  const plain = slides.map((slide, index) => (onlyText(slide) ? index + 1 : 0)).filter(Boolean);
  if (
    bodies.length >= 5 &&
    plain.length >= 3 &&
    plain.length * 5 > bodies.length * 2 &&
    !warnings.some(w => w.includes('all bullet text'))
  ) {
    warnings.push(
      `Slides ${list(plain)} are only bullet text: that is most of the deck. Give at least two of them a visual form (cards, steps, metrics, a callout beside the text, a chart, a table or a diagram).`
    );
  }

  const thin = slides.map((slide, index) => (mostlyEmpty(slide) ? index + 1 : 0)).filter(Boolean);
  if (slides.length >= MIN_DECK && thin.length) {
    const one = thin.length === 1;
    warnings.push(
      `Slide${one ? '' : 's'} ${list(thin)} ${one ? 'leaves' : 'leave'} most of the page empty. Add what proves the point below it with "rows" or "cards" (what it means, who does it, the numbers), or join ${one ? 'it' : 'them'} with another slide.`
    );
  }

  return warnings;
}

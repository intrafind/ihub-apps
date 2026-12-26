// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The slide plan behind a presentation iHub made, read from the file itself.
 *
 * `create_pptx` embeds its own arguments in the file it writes (the Custom XML
 * part `customXml/ihubSource.xml`, see `server/services/documents/editableSource.js`),
 * and the file's theme holds the template's colours and fonts. iHub Slides
 * shows the same plan as HTML from these two, so a deck can be looked through
 * and presented in the browser; the PowerPoint file stays what is downloaded.
 */

import { DEFAULT_THEME, hexColor, parseTheme, themePartOf } from '../../../../shared/slideTheme.js';
import { readTemplateLook } from '../../../../shared/templateLook.js';
import { deckSizeOf, isWebSlides, webDeckOf } from '../../../../shared/webSlides.js';

export { DEFAULT_THEME, hexColor, parseTheme };

const MAX_SLIDES = 60;
const SOURCE_PART = 'customXml/ihubSource.xml';
const DECK_TOOL = 'create_pptx';

/** The arguments embedded in a source part, or null. */
export function parseSource(xml) {
  const payload = /<source\b[^>]*>([A-Za-z0-9+/=\s]*)<\/source>/.exec(xml || '')?.[1];
  if (!payload) return null;
  try {
    const binary = atob(payload.replace(/\s+/g, ''));
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const source = JSON.parse(new TextDecoder().decode(bytes));
    return source && typeof source === 'object' ? source : null;
  } catch {
    return null;
  }
}

/** A slide list given as an array or as JSON text (the tool takes both). */
export function slidesOf(value) {
  let slides = value;
  if (typeof slides === 'string') {
    try {
      slides = JSON.parse(slides);
    } catch {
      return [];
    }
  }
  if (slides && !Array.isArray(slides) && Array.isArray(slides.slides)) slides = slides.slides;
  return Array.isArray(slides) ? slides.filter(s => s && typeof s === 'object') : [];
}

/**
 * The deck of a source, with the theme it is shown in.
 *
 * @param {Object|null} source - `{tool, args}` as embedded by the server.
 * @param {{colors: Object, fonts: Object}} theme
 * @returns {Object|null} `{title, language, footer, slideNumbers, aspectRatio, slides, theme}`, or
 *   null when the file holds no slide plan (made elsewhere, or by a script).
 */
export function deckOf(source, theme = DEFAULT_THEME) {
  if (!source || source.tool !== DECK_TOOL || !source.args) return null;
  const args = source.args;
  const slides = slidesOf(args.slides);
  if (!slides.length) return null;
  const colors = { ...theme.colors };
  // Without a company template the deck is drawn in the colour the model chose.
  const primary = hexColor(args.primaryColor);
  if (primary && !args.template && !args.templateFileId) colors.accent1 = primary;
  return {
    title: typeof args.title === 'string' ? args.title : '',
    language: typeof args.language === 'string' ? args.language : undefined,
    footer: typeof args.footer === 'string' ? args.footer : '',
    slideNumbers: args.slideNumbers !== false,
    aspectRatio: args.aspectRatio === '4:3' ? '4:3' : '16:9',
    slides,
    theme: { colors, fonts: { ...theme.fonts } }
  };
}

/**
 * Read the deck behind a file: a web deck (`create_web_slides`) or a PowerPoint file.
 *
 * @param {Blob|ArrayBuffer} file
 * @returns {Promise<Object|null>} See `deckOf` and `webDeckOf`.
 */
export async function readDeck(file) {
  const bytes = new Uint8Array(file instanceof Blob ? await file.arrayBuffer() : file);
  if (isWebSlides(bytes)) return webDeckOf(new TextDecoder().decode(bytes));
  return readPowerPoint(bytes);
}

async function readPowerPoint(file) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(file);
  const source = parseSource(await zip.file(SOURCE_PART)?.async('string'));
  if (!source) return null;
  const themePart = themePartOf(Object.keys(zip.files));
  const theme = parseTheme(themePart ? await zip.file(themePart).async('string') : null);
  const deck = deckOf(source, theme);
  if (!deck) return null;
  // The template's look: drawn when it can be read, else the slides keep iHub's own layout.
  try {
    const parts = {
      text: async part => (await zip.file(part)?.async('string')) ?? null,
      base64: async part => (await zip.file(part)?.async('base64')) ?? null
    };
    // The PowerPoint builder keeps at most this many slides (`DECK_LIMITS.maxSlides`).
    const count = Math.min(deck.slides.length, MAX_SLIDES);
    const look = await readTemplateLook(parts, count, deck.theme.colors);
    if (look) {
      deck.look = look;
      // The file's slide size wins over the plan's `aspectRatio`, which a template overrides.
      deck.size = deckSizeOf(look);
    }
  } catch {
    // A template iHub cannot read is shown without its look.
  }
  return deck;
}

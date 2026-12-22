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

import { readTemplateLook } from './readTemplateLook';

const MAX_SLIDES = 60;
const SOURCE_PART = 'customXml/ihubSource.xml';
const DECK_TOOL = 'create_pptx';

/** Colours of a theme when the file has none: iHub's own base template. */
export const DEFAULT_THEME = Object.freeze({
  colors: {
    dk1: '#1F2937',
    lt1: '#FFFFFF',
    dk2: '#1E3A5F',
    lt2: '#F3F4F6',
    accent1: '#0F766E',
    accent2: '#2563EB',
    accent3: '#D97706',
    accent4: '#7C3AED',
    accent5: '#DB2777',
    accent6: '#059669'
  },
  fonts: { heading: 'Calibri', body: 'Calibri' }
});

const COLOR_NAMES = Object.keys(DEFAULT_THEME.colors);
const HEX = /^#?([0-9a-f]{6})$/i;

/** `#RRGGBB` of a hex text, or null. */
export function hexColor(value) {
  const match = HEX.exec(String(value ?? '').trim());
  return match ? `#${match[1].toUpperCase()}` : null;
}

/**
 * The colours and fonts of a theme part (`ppt/theme/theme1.xml`).
 *
 * @param {string|null|undefined} xml
 * @returns {{colors: Object<string,string>, fonts: {heading: string, body: string}}}
 */
export function parseTheme(xml) {
  const colors = { ...DEFAULT_THEME.colors };
  const fonts = { ...DEFAULT_THEME.fonts };
  if (!xml) return { colors, fonts };
  for (const name of COLOR_NAMES) {
    const element = new RegExp(`<a:${name}>([\\s\\S]*?)</a:${name}>`).exec(xml)?.[1] || '';
    const value =
      /<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(element)?.[1] ||
      /<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/.exec(element)?.[1];
    if (value) colors[name] = `#${value.toUpperCase()}`;
  }
  const heading = /<a:majorFont>\s*<a:latin\b[^>]*\btypeface="([^"]+)"/.exec(xml)?.[1];
  const body = /<a:minorFont>\s*<a:latin\b[^>]*\btypeface="([^"]+)"/.exec(xml)?.[1];
  if (heading && !heading.startsWith('+')) fonts.heading = heading;
  if (body && !body.startsWith('+')) fonts.body = body;
  return { colors, fonts };
}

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
 * Read the deck behind a PowerPoint file.
 *
 * @param {Blob|ArrayBuffer} file
 * @returns {Promise<Object|null>} See `deckOf`.
 */
export async function readDeck(file) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(file instanceof Blob ? await file.arrayBuffer() : file);
  const source = parseSource(await zip.file(SOURCE_PART)?.async('string'));
  if (!source) return null;
  const themePart = Object.keys(zip.files)
    .filter(name => /^ppt\/theme\/theme\d+\.xml$/.test(name))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]))[0];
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
      deck.size = { widthPt: look.size.cx / 12700, ratio: look.size.cx / look.size.cy };
    }
  } catch {
    // A template iHub cannot read is shown without its look.
  }
  return deck;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A web deck: a presentation that lives in the browser, with no PowerPoint file behind it.
 *
 * `create_web_slides` stores it as one JSON file (`.slides`): the slide plan the model wrote,
 * and the look of the slide template it was laid out on (colours, fonts, background, graphics
 * and boxes of each slide). iHub Slides draws it from these, so the deck needs nothing else to
 * be shown. The server writes the file and the browser reads it, hence shared.
 */

import { DEFAULT_THEME, hexColor } from './slideTheme.js';

/** Media type of a web deck. */
export const WEB_SLIDES_MEDIA_TYPE = 'application/vnd.ihub.slides+json';

/** Extension of a web deck, without the dot. */
export const WEB_SLIDES_EXTENSION = 'slides';

/** The tool that makes web decks: the `tool` of their stored source. */
export const WEB_SLIDES_TOOL = 'create_web_slides';

/** How one slide follows another while presenting. */
export const SLIDE_TRANSITIONS = Object.freeze(['fade', 'slide', 'none']);

/** Revision of the file format. */
const FORMAT_VERSION = 1;

const EMU_PER_POINT = 12700;
const PICTURE = /^data:image\//;
const INLINE_PICTURE = /^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/;
/** What a CSS value could load something with, also written with an escape. */
const LOADS = /\\|(url|image|image-set|src|cross-fade)\s*\(/i;

/** The width in points and the ratio of the slides of a look. */
export function deckSizeOf(look) {
  return { widthPt: look.size.cx / EMU_PER_POINT, ratio: look.size.cx / look.size.cy };
}

/** A copy of a JSON value with `change` applied to every value in it, inner values first. */
function mapValues(value, change) {
  if (Array.isArray(value)) return value.map(item => mapValues(item, change));
  if (value && typeof value === 'object') {
    const replaced = change(value);
    if (replaced !== value) return replaced;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapValues(item, change)])
    );
  }
  return change(value);
}

/**
 * A look as it is stored: each layout and each picture once. The slides of a deck share a few
 * layouts, and a template's logo is on all of them.
 *
 * @param {{size: Object, slides: Array<Object|null>}|null} look - From `readTemplateLook`.
 * @returns {Object|null}
 */
export function packLook(look) {
  if (!look) return null;
  const images = [];
  const layouts = [];
  const known = new Map();
  const picture = value => {
    if (typeof value !== 'string' || !PICTURE.test(value)) return value;
    const at = images.indexOf(value);
    return { image: at === -1 ? images.push(value) - 1 : at };
  };
  const slides = look.slides.map(slide => {
    if (!slide) return null;
    const { header, ...layout } = slide;
    const packed = mapValues(layout, picture);
    const key = JSON.stringify(packed);
    if (!known.has(key)) known.set(key, layouts.push(packed) - 1);
    return { layout: known.get(key), ...(header ? { header } : {}) };
  });
  return { size: look.size, slides, layouts, images };
}

/**
 * A layout without anything the browser would load from elsewhere. A web deck need not come from
 * iHub (an MCP App can save one), and whoever opens it, or the web page made from it, must not
 * tell another server so. Pictures are inline or left out, and only `text` is free text.
 */
function selfContained(value, key) {
  if (typeof value === 'string') {
    if (key === 'text') return value;
    if (key === 'src' || key === 'image') return INLINE_PICTURE.test(value) ? value : '';
    return LOADS.test(value) ? '' : value;
  }
  if (Array.isArray(value)) return value.map(item => selfContained(item, key));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, selfContained(item, name)])
  );
}

/** The theme with its colours as `#RRGGBB`; a colour that is none is the default's. */
function safeTheme({ colors, fonts }) {
  const font = name => (typeof fonts[name] === 'string' ? fonts[name] : DEFAULT_THEME.fonts[name]);
  return {
    colors: Object.fromEntries(
      Object.entries(DEFAULT_THEME.colors).map(([name, fallback]) => [
        name,
        hexColor(colors[name]) || fallback
      ])
    ),
    fonts: { heading: font('heading'), body: font('body') }
  };
}

/** The look `packLook` stored, safe to draw. */
export function unpackLook(packed) {
  if (!packed?.size?.cx || !packed.size.cy || !Array.isArray(packed.slides)) return null;
  const images = Array.isArray(packed.images) ? packed.images : [];
  const picture = value => {
    if (!value || typeof value !== 'object' || !Number.isInteger(value.image)) return value;
    const stored = images[value.image];
    return typeof stored === 'string' && PICTURE.test(stored) ? stored : '';
  };
  const layouts = (Array.isArray(packed.layouts) ? packed.layouts : []).map(layout =>
    selfContained(mapValues(layout, picture))
  );
  return {
    size: packed.size,
    slides: packed.slides.map(slide =>
      slide && layouts[slide.layout]
        ? { ...layouts[slide.layout], header: selfContained(slide.header) || null }
        : null
    )
  };
}

/**
 * The text of a web deck file.
 *
 * @param {Object} deck
 * @param {Object} deck.args - The arguments of `create_web_slides`, `slides` as a list.
 * @param {{colors: Object, fonts: Object}} deck.theme
 * @param {Object|null} deck.look - From `packLook`.
 * @param {string|null} [deck.template] - The document template the deck was laid out on.
 * @returns {string}
 */
export function webSlidesText({ args, theme, look, template = null }) {
  return JSON.stringify({
    version: FORMAT_VERSION,
    tool: WEB_SLIDES_TOOL,
    args,
    ...(template ? { template } : {}),
    theme,
    look
  });
}

/**
 * Whether a file is a web deck and not a PowerPoint file: JSON, not a ZIP archive.
 *
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function isWebSlides(bytes) {
  return bytes?.[0] === 0x7b;
}

/**
 * The stored source of a web deck.
 *
 * @param {string} text
 * @returns {{version: number, tool: string, args: Object, template?: string, theme: Object, look: Object|null}|null}
 *   Null for anything that is not a web deck.
 */
export function parseWebSlides(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  const slides = file?.args?.slides;
  if (file?.tool !== WEB_SLIDES_TOOL || !Array.isArray(slides) || !slides.length) return null;
  if (!file.theme?.colors || !file.theme?.fonts) return null;
  return file;
}

/**
 * The deck iHub Slides draws.
 *
 * @param {string} text - The file.
 * @returns {Object|null} As `deckOf` of a PowerPoint file, plus `transition`; `reveal` is on
 *   each slide whose parts appear one by one.
 */
export function webDeckOf(text) {
  const file = parseWebSlides(text);
  if (!file) return null;
  const { args } = file;
  const look = unpackLook(file.look);
  const slides = args.slides
    .filter(slide => slide && typeof slide === 'object')
    .map(slide => ({ ...slide, reveal: (slide.reveal ?? args.reveal) === true }));
  if (!slides.length) return null;
  return {
    web: true,
    title: typeof args.title === 'string' ? args.title : '',
    language: typeof args.language === 'string' ? args.language : undefined,
    footer: typeof args.footer === 'string' ? args.footer : '',
    slideNumbers: args.slideNumbers !== false,
    aspectRatio: args.aspectRatio === '4:3' ? '4:3' : '16:9',
    transition: SLIDE_TRANSITIONS.includes(args.transition)
      ? args.transition
      : SLIDE_TRANSITIONS[0],
    // The builder lays out at most as many slides as the look has.
    slides: look ? slides.slice(0, look.slides.length) : slides,
    theme: safeTheme(file.theme),
    ...(look ? { look, size: deckSizeOf(look) } : {})
  };
}

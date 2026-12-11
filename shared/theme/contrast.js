// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Colour contrast helpers (WCAG 2.x) for the theme editor.
 *
 * Pure functions, no DOM: the admin Style Editor uses them to warn when a
 * configured theme colour gives unreadable text, and tests use them to check
 * the derived primary ramp. They understand the colour formats an admin types
 * into **Theme & styles**: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
 * `rgb()/rgba()` and `hsl()/hsla()` (comma or space syntax). Named colours,
 * `oklch()` and `color-mix()` are not parsed: the parser returns `null`, and
 * callers skip the check.
 *
 * `mixOklab()` reproduces CSS `color-mix(in oklab, a p%, b)` closely enough
 * to estimate the colours the token layer derives from the primary colour
 * (see `shared/theme/primaryRamp.js`).
 *
 * @module shared/theme/contrast
 */

/** WCAG 2.x AA minimum for normal-size text. */
export const MIN_TEXT_CONTRAST = 4.5;

/**
 * @typedef {Object} RgbColor
 * @property {number} r - Red, 0–255
 * @property {number} g - Green, 0–255
 * @property {number} b - Blue, 0–255
 * @property {number} a - Alpha, 0–1
 */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Parses one numeric channel of `rgb()`: a number 0–255 or a percentage.
 * @param {string} token
 * @returns {number} channel 0–255, or NaN
 */
function parseRgbChannel(token) {
  if (token.endsWith('%')) return clamp((Number.parseFloat(token) / 100) * 255, 0, 255);
  return clamp(Number.parseFloat(token), 0, 255);
}

/**
 * Parses an alpha value: a number 0–1 or a percentage.
 * @param {string|undefined} token
 * @returns {number} alpha 0–1 (1 when absent), or NaN
 */
function parseAlpha(token) {
  if (token === undefined) return 1;
  if (token.endsWith('%')) return clamp(Number.parseFloat(token) / 100, 0, 1);
  return clamp(Number.parseFloat(token), 0, 1);
}

/**
 * Splits the arguments of a functional colour notation, accepting both the
 * legacy comma syntax (`rgb(1, 2, 3, .5)`) and the modern space syntax
 * (`rgb(1 2 3 / .5)`).
 * @param {string} args - The text between the parentheses
 * @returns {string[]} the channel tokens, alpha last when present
 */
function splitFunctionArgs(args) {
  return args
    .replace('/', ' ')
    .split(/[\s,]+/)
    .map(part => part.trim())
    .filter(Boolean);
}

/**
 * Converts HSL to sRGB (CSS Color 4 algorithm).
 * @param {number} hue - Degrees
 * @param {number} saturation - 0–1
 * @param {number} lightness - 0–1
 * @returns {{r:number,g:number,b:number}} channels 0–255
 */
function hslToRgb(hue, saturation, lightness) {
  const h = ((hue % 360) + 360) % 360;
  const f = n => {
    const k = (n + h / 30) % 12;
    const a = saturation * Math.min(lightness, 1 - lightness);
    return lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255 };
}

/**
 * Parses a CSS colour string.
 *
 * @param {string} input - A colour such as `#4f46e5`, `rgb(79 70 229)` or `hsl(243 75% 59%)`
 * @returns {RgbColor|null} the colour, or null when the format is not supported
 * @example
 * parseColor('#fff'); // { r: 255, g: 255, b: 255, a: 1 }
 */
export function parseColor(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();

  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4) digits = [...digits].map(d => d + d).join('');
    const channel = i => Number.parseInt(digits.slice(i, i + 2), 16);
    return {
      r: channel(0),
      g: channel(2),
      b: channel(4),
      a: digits.length === 8 ? channel(6) / 255 : 1
    };
  }

  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(value);
  if (!fn) return null;
  const parts = splitFunctionArgs(fn[2]);
  if (parts.length !== 3 && parts.length !== 4) return null;

  let color;
  if (fn[1].startsWith('rgb')) {
    color = {
      r: parseRgbChannel(parts[0]),
      g: parseRgbChannel(parts[1]),
      b: parseRgbChannel(parts[2])
    };
  } else {
    const hue = Number.parseFloat(parts[0].replace(/deg$/, ''));
    const saturation = clamp(Number.parseFloat(parts[1]) / 100, 0, 1);
    const lightness = clamp(Number.parseFloat(parts[2]) / 100, 0, 1);
    color = hslToRgb(hue, saturation, lightness);
  }
  color.a = parseAlpha(parts[3]);

  if ([color.r, color.g, color.b, color.a].some(Number.isNaN)) return null;
  return color;
}

/** sRGB channel (0–255) to linear light (0–1). */
const toLinear = channel => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** Linear light (0–1) to an sRGB channel (0–255). */
const fromLinear = linear => {
  const c = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
  return clamp(c * 255, 0, 255);
};

/**
 * Normalises a colour argument to an opaque RGB colour.
 * @param {string|RgbColor} color
 * @returns {RgbColor|null}
 */
function toRgb(color) {
  if (typeof color === 'string') return parseColor(color);
  if (color && typeof color === 'object' && 'r' in color) return { a: 1, ...color };
  return null;
}

/**
 * Composites a translucent colour over an opaque background.
 * @param {RgbColor} foreground
 * @param {RgbColor} background - Treated as opaque
 * @returns {RgbColor} the opaque result
 */
export function flattenOver(foreground, background) {
  const a = foreground.a ?? 1;
  if (a >= 1) return { ...foreground, a: 1 };
  return {
    r: foreground.r * a + background.r * (1 - a),
    g: foreground.g * a + background.g * (1 - a),
    b: foreground.b * a + background.b * (1 - a),
    a: 1
  };
}

/**
 * WCAG 2.x relative luminance.
 * @param {string|RgbColor} color
 * @returns {number|null} luminance 0–1, or null when the colour cannot be parsed
 */
export function relativeLuminance(color) {
  const rgb = toRgb(color);
  if (!rgb) return null;
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

/**
 * WCAG 2.x contrast ratio between a text colour and its background. A
 * translucent text colour is composited over the background first; a
 * translucent background is treated as opaque.
 *
 * @param {string|RgbColor} foreground
 * @param {string|RgbColor} background
 * @returns {number|null} ratio 1–21, or null when a colour cannot be parsed
 * @example
 * contrastRatio('#ffffff', '#4f46e5'); // ≈ 6.29
 */
export function contrastRatio(foreground, background) {
  const bg = toRgb(background);
  const fgRaw = toRgb(foreground);
  if (!bg || !fgRaw) return null;
  const fg = flattenOver(fgRaw, { ...bg, a: 1 });
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const [light, dark] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * sRGB to OKLab.
 * @param {RgbColor} rgb
 * @returns {[number, number, number]} L, a, b
 */
function rgbToOklab({ r, g, b }) {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

/**
 * OKLab to sRGB (clamped to the sRGB gamut).
 * @param {[number, number, number]} lab
 * @returns {RgbColor}
 */
function oklabToRgb([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a: 1
  };
}

/**
 * Estimates CSS `color-mix(in oklab, first weight%, second)` for opaque colours.
 *
 * @param {string|RgbColor} first
 * @param {string|RgbColor} second
 * @param {number} weight - Share of `first`, 0–1 (0.6 for `first 60%`)
 * @returns {RgbColor|null} the mix, or null when a colour cannot be parsed
 * @example
 * // The dark-mode text colour derived from a red primary:
 * toHex(mixOklab('#e30613', '#ffffff', 0.6));
 */
export function mixOklab(first, second, weight) {
  const a = toRgb(first);
  const b = toRgb(second);
  if (!a || !b) return null;
  const w = clamp(weight, 0, 1);
  const labA = rgbToOklab(a);
  const labB = rgbToOklab(b);
  return oklabToRgb(labA.map((v, i) => v * w + labB[i] * (1 - w)));
}

/**
 * Formats an RGB colour as `#rrggbb` (alpha dropped).
 * @param {RgbColor|null} rgb
 * @returns {string|null}
 */
export function toHex(rgb) {
  if (!rgb) return null;
  const channel = v =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

/**
 * The CSS named colours (CSS Color 4), plus `transparent` and `currentcolor`.
 * Used only to recognise a safe colour, not to parse one.
 */
const NAMED_COLORS = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue ' +
    'blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk ' +
    'crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki ' +
    'darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
    'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue ' +
    'dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite ' +
    'gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
    'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen ' +
    'lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen ' +
    'magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen ' +
    'mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream ' +
    'mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
    'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum ' +
    'powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown ' +
    'seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen ' +
    'steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow ' +
    'yellowgreen transparent currentcolor'
  ).split(' ')
);

/** Colour functions a safe colour may use; their arguments hold no nested function. */
const SAFE_COLOR_FUNCTION = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)$/;

/** Words allowed inside the arguments of a colour function (units and `none`). */
const SAFE_COLOR_WORDS = new Set(['deg', 'rad', 'grad', 'turn', 'none', 'e']);

/**
 * Whether a value is a plain CSS colour that is safe to write into a custom
 * property: a hex colour, a named colour, or one colour function (`rgb()`,
 * `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`, with their `a`
 * forms) whose arguments are numbers, units, commas, slashes and spaces.
 *
 * This is a structural check that runs anywhere (server and browser): nothing
 * else (no `var()`, `url()`, nested function, `;`, braces or backslash) can
 * pass. `rgb()` and `hsl()` must also parse ({@link parseColor}). The browser
 * additionally checks `CSS.supports('color', value)` where it can.
 *
 * @param {unknown} value
 * @returns {boolean}
 * @example
 * isSafeCssColor('hsla(130, 48%, 35%, 1)'); // true
 * isSafeCssColor('red;background:url(x)');  // false
 */
export function isSafeCssColor(value) {
  if (typeof value !== 'string') return false;
  const color = value.trim().toLowerCase();
  if (color === '' || color.length > 128) return false;
  if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(color)) return true;
  if (NAMED_COLORS.has(color)) return true;
  const fn = SAFE_COLOR_FUNCTION.exec(color);
  if (!fn) return false;
  if (!/^[-+0-9.,%\s/a-z]*$/.test(fn[2])) return false;
  const words = fn[2].match(/[a-z]+/g) || [];
  if (!words.every(word => SAFE_COLOR_WORDS.has(word))) return false;
  if (/^(rgb|hsl)/.test(fn[1])) return parseColor(color) !== null;
  return fn[2].trim() !== '';
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Colour contrast helpers (WCAG 2.x) for the theme editor.
 *
 * Pure functions, no DOM: the admin Style Editor uses them to warn when a
 * configured theme colour gives unreadable text, and tests use them to check
 * the derived primary ramp. They understand the colour formats an admin types
 * into **Theme & styles**: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
 * `rgb()/rgba()`, `hsl()/hsla()` (comma or space syntax), `hwb()`, `lab()`,
 * `lch()`, `oklab()`, `oklch()` (space syntax, CSS Color 4) and the named
 * colours. A colour outside the sRGB gamut is clipped to it per channel, so
 * the estimate of a very saturated `oklch()` can differ slightly from what a
 * wide-gamut screen shows. `color()` and `color-mix()` are not parsed: the
 * parser returns `null`, and callers skip the check.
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
 * A CSS `<number>`: `12`, `-1.5`, `100.0`, `.5`, `1e3`. A decimal point needs a
 * digit after it: CSS reads `100.` as `100` and a stray `.`, so the colour
 * would not render.
 */
const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?`;
const NUMBER_RE = new RegExp(`^${NUMBER}$`);
const PERCENT_RE = new RegExp(`^${NUMBER}%$`);
const HUE_RE = new RegExp(`^(${NUMBER})(deg|rad|grad|turn)?$`);

/** Degrees per hue unit (CSS Values 4); a unitless hue is in degrees. */
const HUE_UNIT_DEGREES = { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 };

/**
 * Parses one channel of `rgb()`: a number 0–255 or a percentage, nothing else
 * (`1px` is refused). `none` (modern syntax only) counts as 0.
 * @param {string} token
 * @param {boolean} modern - Space syntax, where `none` is allowed
 * @returns {number} channel 0–255, or NaN
 */
function parseRgbChannel(token, modern) {
  if (modern && token === 'none') return 0;
  if (PERCENT_RE.test(token)) return clamp((Number.parseFloat(token) / 100) * 255, 0, 255);
  if (NUMBER_RE.test(token)) return clamp(Number.parseFloat(token), 0, 255);
  return Number.NaN;
}

/**
 * Parses an alpha value: a number 0–1 or a percentage.
 * @param {string|undefined} token
 * @param {boolean} modern - Space syntax, where `none` is allowed
 * @returns {number} alpha 0–1 (1 when absent), or NaN
 */
function parseAlpha(token, modern) {
  if (token === undefined) return 1;
  if (modern && token === 'none') return 0;
  if (PERCENT_RE.test(token)) return clamp(Number.parseFloat(token) / 100, 0, 1);
  if (NUMBER_RE.test(token)) return clamp(Number.parseFloat(token), 0, 1);
  return Number.NaN;
}

/**
 * Parses a hue: a number (degrees) or an angle in `deg`, `rad`, `grad` or `turn`.
 * @param {string} token
 * @param {boolean} modern - Space syntax, where `none` is allowed
 * @returns {number} degrees, or NaN
 */
function parseHue(token, modern) {
  if (modern && token === 'none') return 0;
  const match = HUE_RE.exec(token);
  if (!match) return Number.NaN;
  return Number.parseFloat(match[1]) * HUE_UNIT_DEGREES[match[2] || 'deg'];
}

/**
 * Parses the saturation or lightness of `hsl()`, 0–1. The legacy comma syntax
 * needs a percentage; the space syntax also takes a plain number (0–100).
 * @param {string} token
 * @param {boolean} modern - Space syntax
 * @returns {number} 0–1, or NaN
 */
function parseHslPercentage(token, modern) {
  if (modern && token === 'none') return 0;
  if (PERCENT_RE.test(token) || (modern && NUMBER_RE.test(token))) {
    return clamp(Number.parseFloat(token) / 100, 0, 1);
  }
  return Number.NaN;
}

/**
 * Splits the arguments of a functional colour notation: the legacy comma
 * syntax (`rgb(1, 2, 3, .5)`) or the modern space syntax (`rgb(1 2 3 / .5)`),
 * never a mix of both.
 * @param {string} args - The text between the parentheses
 * @returns {{parts: string[], modern: boolean}|null} the channel tokens, alpha
 *   fourth when present; null when the arguments are malformed
 */
function splitFunctionArgs(args) {
  const text = args.trim();
  if (text.includes(',')) {
    if (text.includes('/')) return null;
    const parts = text.split(',').map(part => part.trim());
    if (parts.some(part => !part || /\s/.test(part))) return null;
    return parts.length === 3 || parts.length === 4 ? { parts, modern: false } : null;
  }
  // At most one `/`: channels, then an optional alpha.
  const pieces = text.split('/');
  if (pieces.length > 2) return null;
  const parts = pieces[0].trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 3) return null;
  if (pieces.length === 2) {
    const alphaToken = pieces[1].trim();
    if (!alphaToken || /\s/.test(alphaToken)) return null;
    parts.push(alphaToken);
  }
  return { parts, modern: true };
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
 * Converts HWB to sRGB (CSS Color 4): the pure hue, scaled down by whiteness
 * and blackness. When they add up to 100 % or more, the colour is the grey
 * `whiteness / (whiteness + blackness)`.
 * @param {number} hue - Degrees
 * @param {number} whiteness - 0 or more (1 is 100 %)
 * @param {number} blackness - 0 or more (1 is 100 %)
 * @returns {{r:number,g:number,b:number}} channels 0–255
 */
function hwbToRgb(hue, whiteness, blackness) {
  if (whiteness + blackness >= 1) {
    const grey = (whiteness / (whiteness + blackness)) * 255;
    return { r: grey, g: grey, b: grey };
  }
  const pure = hslToRgb(hue, 1, 0.5);
  const scale = channel => channel * (1 - whiteness - blackness) + whiteness * 255;
  return { r: scale(pure.r), g: scale(pure.g), b: scale(pure.b) };
}

/** CIE constants of CSS Color 4: ε = 216/24389, κ = 24389/27. */
const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

/** The D50 white point (XYZ) that CSS `lab()` and `lch()` are relative to. */
const D50_WHITE = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

/** Bradford chromatic adaptation from D50 to D65 (CSS Color 4, sample code). */
const D50_TO_D65 = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124]
];

/** XYZ (D65) to linear-light sRGB (CSS Color 4, sample code). */
const XYZ_D65_TO_LINEAR_SRGB = [
  [12831 / 3959, -329 / 214, -1974 / 3959],
  [-851781 / 878810, 1648619 / 878810, 36519 / 878810],
  [705 / 12673, -2585 / 12673, 705 / 667]
];

/** 3×3 matrix times a vector. */
const multiply = (matrix, [x, y, z]) => matrix.map(row => row[0] * x + row[1] * y + row[2] * z);

/**
 * Converts CIE Lab (D50, as CSS `lab()`) to sRGB: Lab → XYZ D50 → Bradford
 * to XYZ D65 → linear sRGB → gamma. Out-of-gamut channels are clipped.
 * @param {number} L - Lightness 0–100
 * @param {number} a
 * @param {number} b
 * @returns {{r:number,g:number,b:number}} channels 0–255
 */
function labToRgb(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const xyzD50 = [
    fx ** 3 > LAB_EPSILON ? fx ** 3 : (116 * fx - 16) / LAB_KAPPA,
    L > LAB_KAPPA * LAB_EPSILON ? fy ** 3 : L / LAB_KAPPA,
    fz ** 3 > LAB_EPSILON ? fz ** 3 : (116 * fz - 16) / LAB_KAPPA
  ].map((value, i) => value * D50_WHITE[i]);
  const [lr, lg, lb] = multiply(XYZ_D65_TO_LINEAR_SRGB, multiply(D50_TO_D65, xyzD50));
  return { r: fromLinear(lr), g: fromLinear(lg), b: fromLinear(lb) };
}

/**
 * Polar (lightness, chroma, hue) to rectangular (lightness, a, b), for
 * `lch()` → `lab()` and `oklch()` → `oklab()`. A negative chroma counts as 0.
 * @param {number} lightness
 * @param {number} chroma
 * @param {number} hue - Degrees
 * @returns {[number, number, number]}
 */
function polarToRectangular(lightness, chroma, hue) {
  const c = Math.max(0, chroma);
  const radians = (hue * Math.PI) / 180;
  return [lightness, c * Math.cos(radians), c * Math.sin(radians)];
}

/**
 * Parses a channel of `lab()`, `lch()`, `oklab()`, `oklch()` or `hwb()`: a
 * number, a percentage (scaled so that 100 % is `percentScale`) or `none` (0).
 * @param {string} token
 * @param {number} percentScale - The value of 100 %
 * @returns {number} the value, or NaN
 */
function parseScalar(token, percentScale) {
  if (token === 'none') return 0;
  if (PERCENT_RE.test(token)) return (Number.parseFloat(token) / 100) * percentScale;
  if (NUMBER_RE.test(token)) return Number.parseFloat(token);
  return Number.NaN;
}

/**
 * The colour functions of CSS Color 4 that only have the space syntax, with
 * how to read their three channels and convert them to sRGB. Percentages
 * follow the spec's reference ranges: `lab()` L 100 % = 100, a/b 100 % = 125;
 * `lch()` C 100 % = 150; `oklab()`/`oklch()` L 100 % = 1, a/b/C 100 % = 0.4;
 * `hwb()` whiteness/blackness are percentages or numbers 0–100.
 */
const SPACE_SYNTAX_PARSERS = Object.freeze({
  lab: ([l, a, b]) => {
    const L = clamp(parseScalar(l, 100), 0, 100);
    return labToRgb(L, parseScalar(a, 125), parseScalar(b, 125));
  },
  lch: ([l, c, h]) => {
    const L = clamp(parseScalar(l, 100), 0, 100);
    return labToRgb(...polarToRectangular(L, parseScalar(c, 150), parseHue(h, true)));
  },
  oklab: ([l, a, b]) => {
    const L = clamp(parseScalar(l, 1), 0, 1);
    return oklabToRgb([L, parseScalar(a, 0.4), parseScalar(b, 0.4)]);
  },
  oklch: ([l, c, h]) => {
    const L = clamp(parseScalar(l, 1), 0, 1);
    return oklabToRgb(polarToRectangular(L, parseScalar(c, 0.4), parseHue(h, true)));
  },
  // Only negatives are clamped: above 100 %, the ratio of whiteness to
  // blackness still sets the grey (`hwbToRgb` normalises their sum).
  hwb: ([h, w, b]) =>
    hwbToRgb(
      parseHue(h, true),
      Math.max(0, parseScalar(w, 100) / 100),
      Math.max(0, parseScalar(b, 100) / 100)
    )
});

/**
 * The parser of a colour function, chosen by a fixed list: a name from the input
 * is compared, never used to look a method up.
 * @param {string} name - The function name
 * @returns {((channels: string[]) => RgbColor)|null}
 */
function spaceSyntaxParser(name) {
  switch (name) {
    case 'lab':
      return SPACE_SYNTAX_PARSERS.lab;
    case 'lch':
      return SPACE_SYNTAX_PARSERS.lch;
    case 'oklab':
      return SPACE_SYNTAX_PARSERS.oklab;
    case 'oklch':
      return SPACE_SYNTAX_PARSERS.oklch;
    case 'hwb':
      return SPACE_SYNTAX_PARSERS.hwb;
    default:
      return null;
  }
}

/**
 * Parses `lab()`, `lch()`, `oklab()`, `oklch()` or `hwb()` (space syntax only,
 * optional `/ alpha`). Channels out of their range are clamped as the spec
 * says; the result is clipped to sRGB.
 * @param {string} name - The function name
 * @param {string} args - The text between the parentheses
 * @returns {RgbColor|null}
 */
function parseSpaceSyntaxColor(name, args) {
  const parse = spaceSyntaxParser(name);
  if (!parse || args.includes(',')) return null;
  const split = splitFunctionArgs(args);
  if (!split) return null;
  const { parts } = split;
  // Parse first: a malformed channel is NaN, and NaN must not reach the maths.
  const channels = parts.slice(0, 3);
  const hueIndex = name === 'hwb' ? 0 : name.endsWith('lch') ? 2 : -1;
  const valid = channels.every((token, i) =>
    i === hueIndex ? !Number.isNaN(parseHue(token, true)) : !Number.isNaN(parseScalar(token, 1))
  );
  if (!valid) return null;
  const color = parse(channels);
  color.a = parseAlpha(parts[3], true);
  if ([color.r, color.g, color.b, color.a].some(Number.isNaN)) return null;
  return color;
}

/**
 * Parses a CSS colour string.
 *
 * @param {string} input - A colour such as `#4f46e5`, `rgb(79 70 229)`, `hsl(243 75% 59%)`
 *   or `oklch(51% 0.23 277)`
 * @returns {RgbColor|null} the colour, or null when the format is not supported
 * @example
 * parseColor('#fff'); // { r: 255, g: 255, b: 255, a: 1 }
 * toHex(parseColor('oklch(62.8% 0.2577 29.23)')); // '#ff0000'
 */
export function parseColor(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();
  if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (Object.hasOwn(NAMED_COLOR_HEX, value)) return parseColor(NAMED_COLOR_HEX[value]);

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

  const spaceSyntax = /^(oklab|oklch|lab|lch|hwb)\(([^)]*)\)$/.exec(value);
  if (spaceSyntax) return parseSpaceSyntaxColor(spaceSyntax[1], spaceSyntax[2]);

  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(value);
  if (!fn) return null;
  const args = splitFunctionArgs(fn[2]);
  if (!args) return null;
  const { parts, modern } = args;

  let color;
  if (fn[1].startsWith('rgb')) {
    // The legacy syntax takes three numbers or three percentages, not a mix.
    const channels = parts.slice(0, 3);
    if (!modern && new Set(channels.map(token => token.endsWith('%'))).size > 1) return null;
    color = {
      r: parseRgbChannel(parts[0], modern),
      g: parseRgbChannel(parts[1], modern),
      b: parseRgbChannel(parts[2], modern)
    };
  } else {
    const hue = parseHue(parts[0], modern);
    const saturation = parseHslPercentage(parts[1], modern);
    const lightness = parseHslPercentage(parts[2], modern);
    if ([hue, saturation, lightness].some(Number.isNaN)) return null;
    color = hslToRgb(hue, saturation, lightness);
  }
  color.a = parseAlpha(parts[3], modern);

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
 * Estimates CSS `color-mix(in oklab, first weight%, second)`. Like the
 * browser (CSS Color 5, premultiplied alpha), a translucent colour adds less
 * of its hue, and the mix keeps the weighted alpha.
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
  const alphaA = a.a ?? 1;
  const alphaB = b.a ?? 1;
  const alpha = alphaA * w + alphaB * (1 - w);
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const labA = rgbToOklab(a);
  const labB = rgbToOklab(b);
  const mixed = oklabToRgb(
    labA.map((v, i) => (v * alphaA * w + labB[i] * alphaB * (1 - w)) / alpha)
  );
  return { ...mixed, a: alpha };
}

/**
 * Formats an RGB colour as `#rrggbb`, or `#rrggbbaa` when it is translucent.
 * @param {RgbColor|null} rgb
 * @returns {string|null}
 */
export function toHex(rgb) {
  if (!rgb) return null;
  const channel = v =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0');
  const alpha = rgb.a ?? 1;
  const suffix = alpha < 1 ? channel(alpha * 255) : '';
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}${suffix}`;
}

/**
 * The 148 CSS named colours (CSS Color 4) as hex, so the contrast checks
 * understand a value such as `white` or `rebeccapurple`.
 */
export const NAMED_COLOR_HEX = Object.freeze({
  aliceblue: '#f0f8ff',
  antiquewhite: '#faebd7',
  aqua: '#00ffff',
  aquamarine: '#7fffd4',
  azure: '#f0ffff',
  beige: '#f5f5dc',
  bisque: '#ffe4c4',
  black: '#000000',
  blanchedalmond: '#ffebcd',
  blue: '#0000ff',
  blueviolet: '#8a2be2',
  brown: '#a52a2a',
  burlywood: '#deb887',
  cadetblue: '#5f9ea0',
  chartreuse: '#7fff00',
  chocolate: '#d2691e',
  coral: '#ff7f50',
  cornflowerblue: '#6495ed',
  cornsilk: '#fff8dc',
  crimson: '#dc143c',
  cyan: '#00ffff',
  darkblue: '#00008b',
  darkcyan: '#008b8b',
  darkgoldenrod: '#b8860b',
  darkgray: '#a9a9a9',
  darkgreen: '#006400',
  darkgrey: '#a9a9a9',
  darkkhaki: '#bdb76b',
  darkmagenta: '#8b008b',
  darkolivegreen: '#556b2f',
  darkorange: '#ff8c00',
  darkorchid: '#9932cc',
  darkred: '#8b0000',
  darksalmon: '#e9967a',
  darkseagreen: '#8fbc8f',
  darkslateblue: '#483d8b',
  darkslategray: '#2f4f4f',
  darkslategrey: '#2f4f4f',
  darkturquoise: '#00ced1',
  darkviolet: '#9400d3',
  deeppink: '#ff1493',
  deepskyblue: '#00bfff',
  dimgray: '#696969',
  dimgrey: '#696969',
  dodgerblue: '#1e90ff',
  firebrick: '#b22222',
  floralwhite: '#fffaf0',
  forestgreen: '#228b22',
  fuchsia: '#ff00ff',
  gainsboro: '#dcdcdc',
  ghostwhite: '#f8f8ff',
  gold: '#ffd700',
  goldenrod: '#daa520',
  gray: '#808080',
  green: '#008000',
  greenyellow: '#adff2f',
  grey: '#808080',
  honeydew: '#f0fff0',
  hotpink: '#ff69b4',
  indianred: '#cd5c5c',
  indigo: '#4b0082',
  ivory: '#fffff0',
  khaki: '#f0e68c',
  lavender: '#e6e6fa',
  lavenderblush: '#fff0f5',
  lawngreen: '#7cfc00',
  lemonchiffon: '#fffacd',
  lightblue: '#add8e6',
  lightcoral: '#f08080',
  lightcyan: '#e0ffff',
  lightgoldenrodyellow: '#fafad2',
  lightgray: '#d3d3d3',
  lightgreen: '#90ee90',
  lightgrey: '#d3d3d3',
  lightpink: '#ffb6c1',
  lightsalmon: '#ffa07a',
  lightseagreen: '#20b2aa',
  lightskyblue: '#87cefa',
  lightslategray: '#778899',
  lightslategrey: '#778899',
  lightsteelblue: '#b0c4de',
  lightyellow: '#ffffe0',
  lime: '#00ff00',
  limegreen: '#32cd32',
  linen: '#faf0e6',
  magenta: '#ff00ff',
  maroon: '#800000',
  mediumaquamarine: '#66cdaa',
  mediumblue: '#0000cd',
  mediumorchid: '#ba55d3',
  mediumpurple: '#9370db',
  mediumseagreen: '#3cb371',
  mediumslateblue: '#7b68ee',
  mediumspringgreen: '#00fa9a',
  mediumturquoise: '#48d1cc',
  mediumvioletred: '#c71585',
  midnightblue: '#191970',
  mintcream: '#f5fffa',
  mistyrose: '#ffe4e1',
  moccasin: '#ffe4b5',
  navajowhite: '#ffdead',
  navy: '#000080',
  oldlace: '#fdf5e6',
  olive: '#808000',
  olivedrab: '#6b8e23',
  orange: '#ffa500',
  orangered: '#ff4500',
  orchid: '#da70d6',
  palegoldenrod: '#eee8aa',
  palegreen: '#98fb98',
  paleturquoise: '#afeeee',
  palevioletred: '#db7093',
  papayawhip: '#ffefd5',
  peachpuff: '#ffdab9',
  peru: '#cd853f',
  pink: '#ffc0cb',
  plum: '#dda0dd',
  powderblue: '#b0e0e6',
  purple: '#800080',
  rebeccapurple: '#663399',
  red: '#ff0000',
  rosybrown: '#bc8f8f',
  royalblue: '#4169e1',
  saddlebrown: '#8b4513',
  salmon: '#fa8072',
  sandybrown: '#f4a460',
  seagreen: '#2e8b57',
  seashell: '#fff5ee',
  sienna: '#a0522d',
  silver: '#c0c0c0',
  skyblue: '#87ceeb',
  slateblue: '#6a5acd',
  slategray: '#708090',
  slategrey: '#708090',
  snow: '#fffafa',
  springgreen: '#00ff7f',
  steelblue: '#4682b4',
  tan: '#d2b48c',
  teal: '#008080',
  thistle: '#d8bfd8',
  tomato: '#ff6347',
  turquoise: '#40e0d0',
  violet: '#ee82ee',
  wheat: '#f5deb3',
  white: '#ffffff',
  whitesmoke: '#f5f5f5',
  yellow: '#ffff00',
  yellowgreen: '#9acd32'
});

/** Keywords that are colours without a fixed value: valid, but not checked. */
const KEYWORD_COLORS = new Set(['transparent', 'currentcolor']);

/** Channels of `oklch()` & co.: a number or percentage, a hue (number or angle), or `none`. */
const SCALAR = String.raw`(?:none|${NUMBER}%?)`;
const ANGLE = String.raw`(?:none|${NUMBER}(?:deg|rad|grad|turn)?)`;
const ALPHA = String.raw`(?:\s*\/\s*${SCALAR})?`;
const SPACE_COLOR_FUNCTIONS = [
  ['oklab|lab', [SCALAR, SCALAR, SCALAR]],
  ['oklch|lch', [SCALAR, SCALAR, ANGLE]],
  ['hwb', [ANGLE, SCALAR, SCALAR]],
  [
    String.raw`color\(\s*(?:srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz|xyz-d50|xyz-d65)`,
    [SCALAR, SCALAR, SCALAR],
    true
  ]
].map(
  ([names, [first, second, third], hasSpace]) =>
    new RegExp(
      String.raw`^(?:${names})${hasSpace ? String.raw`\s+` : String.raw`\(\s*`}${first}\s+${second}\s+${third}${ALPHA}\s*\)$`
    )
);

/**
 * Whether a value is a plain CSS colour that is safe to put into a custom
 * property: hex (3, 4, 6 or 8 digits), `rgb()/rgba()`, `hsl()/hsla()` (comma
 * or space syntax), `oklch()`, `oklab()`, `lab()`, `lch()`, `hwb()`, `color()` in a
 * predefined colour space (such as `color(display-p3 1 0 0)`) or a named
 * colour. `var()`, `color-mix()` and anything else are rejected, so a typo such
 * as `e30613` (no `#`) never reaches the page, where it would make every
 * colour derived from it invalid.
 *
 * @param {unknown} value
 * @returns {boolean}
 * @example
 * isSafeCssColor('#e30613'); // true
 * isSafeCssColor('e30613'); // false
 */
export function isSafeCssColor(value) {
  if (typeof value !== 'string') return false;
  const color = value.trim().toLowerCase();
  if (!color || color.length > 100) return false;
  if (Object.hasOwn(NAMED_COLOR_HEX, color) || KEYWORD_COLORS.has(color)) return true;
  if (parseColor(color)) return true;
  return SPACE_COLOR_FUNCTIONS.some(pattern => pattern.test(color));
}

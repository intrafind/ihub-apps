// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The colours of a generated slide, taken from the theme of its template. The
 * PowerPoint builder on the server and iHub Slides in the browser both use
 * this, so a box has the same fill in the file and on the screen.
 *
 * A box names a **tone**, never a colour value:
 *
 * - `light`: a neutral tint; `dark`: the theme's dark colour; `accent`: the
 *   template's highlight colour, filled.
 * - A colour name (`red`, `green`, `blue`, …) or a theme role (`accent3`): a
 *   pale tint of that theme colour with a rule and a label in the colour
 *   itself. Only colours of the theme are used: a name the theme does not have
 *   takes the theme colour closest to it. With `-solid` (`blue-solid`) the box
 *   is filled with the colour, as with `accent`.
 *
 * All hex values are without `#`, in capitals.
 */

export const TONES = Object.freeze(['light', 'dark', 'accent']);

const ACCENT_ROLES = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
const LIGHT_FALLBACK = 'F2F2F2';
const DARK_FALLBACK = '262626';
const TEXT_FALLBACK = '262626';
/** Accents less saturated than this are greys: they do not make a good highlight colour. */
const NEUTRAL_SATURATION = 0.25;
/** How much of a theme colour is in the pale fill of a box in that colour. */
const TINT_SHARE = 0.11;

/** Ends the name of a colour used as a fill, not as a tint. */
const SOLID = '-solid';

/** The hue (degrees) a colour name stands for. */
const NAMED_HUES = Object.freeze({
  red: 0,
  orange: 25,
  yellow: 50,
  green: 125,
  teal: 172,
  blue: 210,
  purple: 280,
  pink: 325
});
const HUE_ALIASES = { violet: 'purple', magenta: 'pink', cyan: 'teal', turquoise: 'teal' };
const COLOUR_NAMES = Object.keys(NAMED_HUES);
/** The colour names a tone may have. */
export const NAMED_COLOURS = Object.freeze(COLOUR_NAMES);

export function cleanHex(value) {
  const hex = String(value || '').replace('#', '');
  return /^[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : null;
}

const channelsOf = hex => [0, 2, 4].map(i => Number.parseInt(hex.slice(i, i + 2), 16));

/** Relative luminance of a hex colour (0 dark … 1 light). */
export function luminance(value) {
  const hex = cleanHex(value);
  if (!hex) return 0.3;
  const [r, g, b] = channelsOf(hex).map(channel => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two hex colours. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** Hue (degrees), saturation and lightness (0 … 1) of a hex colour. */
function hslOf(hex) {
  const [r, g, b] = channelsOf(hex).map(c => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l };
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: d / (1 - Math.abs(2 * l - 1)), l };
}

/**
 * Whether a theme colour is a real colour and not a grey, so it makes a good
 * highlight, primary or chart colour.
 *
 * @param {string} value - A hex colour, with or without `#`.
 * @returns {boolean}
 */
export function isColourfulAccent(value) {
  const hex = cleanHex(value);
  return Boolean(hex) && hslOf(hex).s >= NEUTRAL_SATURATION;
}

/** Mix a hex colour with another: `share` of the colour, the rest `base` (white). */
export function tint(hex, share, base = 'FFFFFF') {
  const other = channelsOf(base);
  return channelsOf(hex)
    .map((channel, i) =>
      Math.round(channel * share + other[i] * (1 - share))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')
    .toUpperCase();
}

const readableOn = (fill, preferred, fallback) =>
  preferred && contrast(preferred, fill) >= 4.5 ? preferred : fallback;

/** White, else the dark text colour, else black: whichever reads on a fill. */
const onColour = fill =>
  ['FFFFFF', TEXT_FALLBACK].find(text => contrast(text, fill) >= 4.5) || '000000';

/** A colour darkened step by step until it reads as text on a fill. */
function readableShade(hex, fill) {
  for (let share = 1; share >= 0.4; share -= 0.1) {
    const shade = tint(hex, share, '000000');
    if (contrast(shade, fill) >= 4.5) return shade;
  }
  return TEXT_FALLBACK;
}

const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/**
 * The colours of a theme by name (`{ red: 'accent2', green: 'accent3' }`): each
 * accent that is a real colour, under the name closest to its hue that no
 * accent before it has taken.
 *
 * @param {Object<string, string>} colors - The theme's colours by role.
 * @returns {Object<string, string>} Role by colour name.
 */
export function colourNames(colors = {}) {
  const names = {};
  for (const role of ACCENT_ROLES) {
    const hex = cleanHex(colors[role]);
    if (!hex || !isColourfulAccent(hex)) continue;
    const { h } = hslOf(hex);
    const name = COLOUR_NAMES.filter(candidate => !names[candidate])
      .map(candidate => ({ candidate, distance: hueDistance(h, NAMED_HUES[candidate]) }))
      .sort((a, b) => a.distance - b.distance)
      .find(({ distance }) => distance <= 45)?.candidate;
    if (name) names[name] = role;
  }
  return names;
}

/** A tone from the model in the form boxes keep it (`light`, `accent3`, `green`), or null. */
export function toneName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  if (name.endsWith(SOLID)) {
    const colour = toneName(name.slice(0, -SOLID.length));
    return colour && !TONES.includes(colour) ? `${colour}${SOLID}` : colour;
  }
  if (TONES.includes(name) || ACCENT_ROLES.includes(name)) return name;
  const colour = Object.hasOwn(HUE_ALIASES, name) ? HUE_ALIASES[name] : name;
  return COLOUR_NAMES.includes(colour) ? colour : null;
}

/**
 * The fills and text colours of the tones in a template.
 *
 * @param {Object<string, string>} [colors] - The theme's colours by role.
 * @returns {{ light: Object, dark: Object, accent: Object, hues: Object<string, Object>, names: Object<string, string>, rule: string, kicker: string, muted: string }}
 *   Each tone: `fill`, `text`, `label` and, for a box that has one, `rule`.
 *   `hues`: the tone of each colourful accent, by role.
 */
export function toneStyles(colors = {}) {
  const dk2 = cleanHex(colors.dk2) || cleanHex(colors.dk1) || DARK_FALLBACK;
  const lt2 = cleanHex(colors.lt2);
  const role = ACCENT_ROLES.find(name => isColourfulAccent(colors[name]));
  const highlight = (role && cleanHex(colors[role])) || cleanHex(colors.accent1) || '1E3A8A';
  // A light tone the eye can see on a white slide: the theme's own light colour
  // when it is a tint, else the dark colour faded almost to white.
  const lightFill =
    lt2 && luminance(lt2) > 0.75 && luminance(lt2) < 0.95
      ? lt2
      : luminance(dk2) < 0.5
        ? tint(dk2, 0.09)
        : LIGHT_FALLBACK;
  const lightText = readableOn(lightFill, dk2, TEXT_FALLBACK);
  // A mid grey fill (accent 1 at 777777) has neither white nor the dark text colour at 4.5:1,
  // but black.
  const darkFill = luminance(dk2) < 0.2 ? dk2 : DARK_FALLBACK;
  const hues = {};
  for (const name of ACCENT_ROLES) {
    const hex = cleanHex(colors[name]);
    if (!hex || !isColourfulAccent(hex)) continue;
    const fill = tint(hex, TINT_SHARE);
    hues[name] = {
      fill,
      text: readableOn(fill, dk2, TEXT_FALLBACK),
      label: readableShade(hex, fill),
      rule: hex
    };
  }
  return {
    light: {
      fill: lightFill,
      text: lightText,
      label: readableOn(lightFill, highlight, lightText),
      rule: highlight
    },
    dark: { fill: darkFill, text: onColour(darkFill), label: onColour(darkFill) },
    accent: { fill: highlight, text: onColour(highlight), label: onColour(highlight) },
    hues,
    names: colourNames(colors),
    rule: highlight,
    // A label on the slide itself (a kicker without a placeholder): the highlight, if readable on white.
    kicker: readableOn('FFFFFF', highlight, readableOn('FFFFFF', dk2, TEXT_FALLBACK)),
    muted: readableOn('FFFFFF', dk2, TEXT_FALLBACK)
  };
}

/**
 * The colours of one tone: `light`, `dark`, `accent`, a theme role or a colour name.
 *
 * @param {Object} styles - From {@link toneStyles}.
 * @param {string} tone
 * @returns {{ fill: string, text: string, label: string, rule?: string }} `light` for a tone
 *   the template cannot show.
 */
export function styleOf(styles, tone) {
  const name = toneName(tone);
  if (!name) return styles.light;
  if (name.endsWith(SOLID)) {
    const hue = styleOf(styles, name.slice(0, -SOLID.length));
    if (!hue.rule) return hue;
    // Darkened when white text would not read on it.
    const fill = contrast('FFFFFF', hue.rule) >= 3 ? hue.rule : hue.label;
    const text = contrast('FFFFFF', fill) >= 3 ? 'FFFFFF' : onColour(fill);
    return { fill, text, label: text };
  }
  if (TONES.includes(name)) return styles[name];
  if (ACCENT_ROLES.includes(name)) return styles.hues[name] || styles.light;
  if (styles.names[name]) return styles.hues[styles.names[name]];
  // The theme has no such colour: the one closest to it.
  const closest = Object.keys(styles.hues)
    .map(role => ({
      role,
      distance: hueDistance(hslOf(styles.hues[role].rule).h, NAMED_HUES[name])
    }))
    .sort((a, b) => a.distance - b.distance)[0];
  return closest ? styles.hues[closest.role] : styles.light;
}

/**
 * The tone a box of the plan names: in `tone`, or in `color` / `colour`, which models write too.
 *
 * @param {Object} item - A box, metric, step or chart.
 * @returns {string|null} See {@link toneName}.
 */
export const toneOfItem = item => toneName(item?.tone ?? item?.color ?? item?.colour);

/**
 * A colour name on the free canvas: `green` is the colour itself, `green-light` (or
 * `light-green`) its pale tint, `green-solid` the fill of a box in it.
 *
 * @param {unknown} value
 * @returns {{ hue: string, pale: boolean }|null} Null for any other value, tones included.
 */
export function canvasColour(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  const pale = name.startsWith('light-') || name.endsWith('-light');
  const hue = toneName(pale ? name.replace(/^light-|-light$/, '') : name);
  return hue && !TONES.includes(hue) ? { hue, pale } : null;
}

/**
 * What a colour of the canvas is drawn in.
 *
 * @param {Object} styles - From {@link toneStyles}.
 * @param {{ hue: string, pale: boolean }} colour - From {@link canvasColour}.
 * @returns {{ fill: string, text?: string }} `text`: the text colour on it, where the tone has one.
 */
export function canvasPaint(styles, { hue, pale }) {
  const style = styleOf(styles, hue);
  // A solid tone has no rule: its fill is the colour.
  return pale || !style.rule ? { fill: style.fill, text: style.text } : { fill: style.rule };
}

/**
 * The colour of a heading above a part of a slide. It stands on the slide, not in a box, so a
 * filled tone (`dark`, `blue-solid`) must not give it the text colour of its fill.
 *
 * @param {Object} styles - From {@link toneStyles}.
 * @param {string|null} [tone]
 * @returns {string}
 */
export function headingColour(styles, tone) {
  const name = toneName(tone)?.replace(SOLID, '');
  return name && !TONES.includes(name) ? styleOf(styles, name).label : styles.muted;
}

/** Whether a box of the slide has a colour of its own (`green`), not only light, dark or accent. */
function usesColours(value) {
  if (Array.isArray(value)) return value.some(usesColours);
  if (!value || typeof value !== 'object') return false;
  const tone = toneOfItem(value);
  if (tone && !TONES.includes(tone)) return true;
  // Shapes of the canvas have colours, but are no boxes.
  return Object.entries(value).some(
    ([key, entry]) => key !== 'shapes' && typeof entry === 'object' && usesColours(entry)
  );
}

/**
 * The tones of one slide. Where boxes have colours, the light ones are the neutral among them:
 * their rule and label are grey, so the highlight colour does not mark boxes that mean nothing
 * special.
 *
 * @param {Object} slide - A slide of the plan.
 * @param {Object} styles - From {@link toneStyles}.
 * @returns {Object}
 */
export function slideStyles(slide, styles) {
  if (!usesColours(slide)) return styles;
  const { light, dark } = styles;
  return { ...styles, light: { ...light, rule: dark.fill, label: light.text } };
}

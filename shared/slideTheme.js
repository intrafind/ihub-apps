// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The colours and fonts of a PowerPoint theme, as iHub Slides draws with them. Shared by the
 * browser (a PowerPoint file it shows) and the server (`create_web_slides`).
 */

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

/**
 * The theme part a file's slides use first: the one with the lowest number.
 *
 * @param {string[]} names - The names of the file's parts.
 * @returns {string|undefined}
 */
export function themePartOf(names) {
  const number = name => Number(/(\d+)\.xml$/.exec(name)[1]);
  return names
    .filter(name => /^ppt\/theme\/theme\d+\.xml$/.test(name))
    .sort((a, b) => number(a) - number(b))[0];
}

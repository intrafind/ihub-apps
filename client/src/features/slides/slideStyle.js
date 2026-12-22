// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Colours, sizes and text of iHub Slides: the deck's theme turned into the
 * values an HTML slide is drawn with, and the Markdown of the slide plan as
 * plain data (no HTML is ever built from the model's text).
 */

import { hexColor } from './readDeck';

/** Relative luminance of `#RRGGBB` (WCAG). */
export function luminance(hex) {
  const value = hexColor(hex);
  if (!value) return 1;
  const channel = i => {
    const c = parseInt(value.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** Contrast ratio of two colours. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** White or the theme's dark text, whichever reads better on a fill. */
export function textOn(fill, colors) {
  if (!hexColor(fill)) return colors.dk1;
  return contrast('#FFFFFF', fill) >= contrast(colors.dk1, fill) ? '#FFFFFF' : colors.dk1;
}

/** The fill, text and rule colour of a tone (`light`, `dark`, `accent`). */
export function toneStyle(tone, colors) {
  if (tone === 'dark') return { fill: colors.dk2, text: textOn(colors.dk2, colors) };
  if (tone === 'accent') return { fill: colors.accent1, text: textOn(colors.accent1, colors) };
  return { fill: colors.lt2, text: colors.dk1 };
}

const THEME_COLOR = /^(accent[1-6]|dk[12]|lt[12])$/;
const TONES = ['light', 'dark', 'accent'];

/**
 * A colour of the slide plan (a tone, a theme colour, `none`, `#RRGGBB`) as
 * `{fill, text}`; null when none is given or it is not a colour.
 */
export function paint(value, colors) {
  if (value === undefined || value === null || value === '') return null;
  const name = String(value).trim();
  const lower = name.toLowerCase();
  if (lower === 'none') return { fill: 'transparent', text: colors.dk1, none: true };
  if (TONES.includes(lower)) return toneStyle(lower, colors);
  if (lower === 'muted') return { fill: colors.lt2, text: colors.dk1 };
  if (THEME_COLOR.test(name)) return { fill: colors[name], text: textOn(colors[name], colors) };
  const hex = hexColor(name);
  return hex ? { fill: hex, text: textOn(hex, colors) } : null;
}

/** The series colours of charts and diagrams. */
export function seriesColors(colors) {
  return ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map(c => colors[c]);
}

/** A size in points as CSS: the slide's width is `--slide-pt` points. */
export const pt = n => `calc(var(--pt) * ${n})`;

/** Points across a slide of an aspect ratio (13.333 in or 10 in wide). */
export const slideWidthPt = aspectRatio => (aspectRatio === '4:3' ? 720 : 960);

/** Only pictures the slide plan carries inline, as the PowerPoint builder accepts them. */
export function safeImage(value) {
  const data = typeof value === 'string' ? value : value?.data;
  return typeof data === 'string' &&
    /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(data)
    ? data
    : null;
}

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/;

/**
 * Inline Markdown as runs: `[{text, bold, italic}]`.
 *
 * @param {string} text
 */
export function inlineRuns(text) {
  const runs = [];
  for (const part of String(text ?? '').split(INLINE)) {
    if (!part) continue;
    if (/^(\*\*|__).+\1$/.test(part)) runs.push({ text: part.slice(2, -2), bold: true });
    else if (/^[*_].+[*_]$/.test(part) && part.length > 2)
      runs.push({ text: part.slice(1, -1), italic: true });
    else runs.push({ text: part });
  }
  return runs;
}

/**
 * The paragraphs of a Markdown text: `[{kind: 'p'|'bullet'|'number', level, n, text}]`.
 * A line is a paragraph; `- `, `* ` or `• ` make a bullet, `1. ` a step, two
 * spaces of indent a level.
 *
 * @param {string} text
 */
export function paragraphs(text) {
  const out = [];
  if (typeof text !== 'string') return out;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) continue;
    const indent = /^\s*/.exec(raw)[0].replace(/\t/g, '  ').length;
    const level = Math.min(4, Math.floor(indent / 2));
    const line = raw.trim().replace(/^#{1,6}\s+/, '');
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const number = /^(\d{1,3})[.)]\s+(.*)$/.exec(line);
    if (bullet) out.push({ kind: 'bullet', level, text: bullet[1] });
    else if (number) out.push({ kind: 'number', level, n: Number(number[1]), text: number[2] });
    else out.push({ kind: 'p', level: 0, text: line });
  }
  return out;
}

/** A Heroicons outline name (`rocket-launch`) as its React export (`RocketLaunchIcon`). */
export function iconExportName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name.trim())) return null;
  return `${name
    .trim()
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')}Icon`;
}

/** The first text of a value: a string as is, an object's `text`, `title` or `label`. */
export const textOf = value =>
  typeof value === 'string'
    ? value
    : typeof value?.text === 'string'
      ? value.text
      : typeof value?.title === 'string'
        ? value.title
        : '';

/** A list field of the plan: an array, or a single object as a list of one. */
export function listOf(value) {
  if (Array.isArray(value)) return value.filter(v => v !== null && v !== undefined);
  if (value && typeof value === 'object') return [value];
  return [];
}

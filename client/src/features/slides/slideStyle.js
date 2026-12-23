// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Colours, sizes and text of iHub Slides: the deck's theme turned into the
 * values an HTML slide is drawn with, and the Markdown of the slide plan as
 * plain data (no HTML is ever built from the model's text).
 */

import {
  canvasColour,
  canvasPaint,
  cleanHex,
  contrast,
  headingColour,
  isColourfulAccent,
  slideStyles,
  styleOf,
  toneName,
  toneStyles
} from '../../../../shared/slideTones.js';
import { hexColor } from './readDeck';

/** White or the theme's dark text, whichever reads better on a fill. */
export function textOn(fill, colors) {
  if (!hexColor(fill)) return colors.dk1;
  return contrast('#FFFFFF', fill) >= contrast(colors.dk1, fill) ? '#FFFFFF' : colors.dk1;
}

const css = hex => (hex ? `#${hex}` : undefined);

/** The template's tones (see `shared/slideTones.js`, which the PowerPoint builder uses too). */
export const stylesOf = colors => colors.styles || toneStyles(colors);

/** The tones of one slide of a deck. */
export const stylesFor = (slide, colors) => slideStyles(slide, toneStyles(colors));

/**
 * The colours of a tone: `fill` and `text`, `label` for labels, icons and numbers, and `rule`
 * for the line at the edge of a pale box.
 */
export function toneStyle(tone, colors) {
  const { fill, text, label, rule } = styleOf(stylesOf(colors), tone);
  return { fill: css(fill), text: css(text), label: css(label || text), rule: css(rule) };
}

/** The colour of a heading above a part of a slide. */
export const headingToneOf = (tone, colors) => css(headingColour(stylesOf(colors), tone));

/** The colour of a kicker: the highlight, or the dark text colour where that would not read. */
export const kickerOf = colors => css(stylesOf(colors).kicker);

/** The colour that stands out: the first theme accent that is no grey. */
export const highlightOf = colors => css(stylesOf(colors).rule);

const NAMED_FILLS = { white: '#FFFFFF', black: '#000000' };
const THEME_COLOR = /^(accent[1-6]|dk[12]|lt[12])$/;

/**
 * A colour of the slide plan (a tone, a colour name, a theme colour, `none`, `#RRGGBB`) as
 * `{fill, text}`, as the PowerPoint builder resolves it; null when none is given or it is not a colour.
 */
export function paint(value, colors) {
  if (value === undefined || value === null || value === '') return null;
  const name = String(value).trim();
  const lower = name.toLowerCase();
  const named = NAMED_FILLS[lower];
  if (named) return { fill: named, text: textOn(named, colors) };
  if (lower === 'text') return { fill: colors.dk1, text: textOn(colors.dk1, colors) };
  if (lower === 'none' || lower === 'transparent')
    return { fill: 'transparent', text: colors.dk1, none: true };
  if (lower === 'muted') {
    const muted = css(stylesOf(colors).muted);
    return { fill: muted, text: textOn(muted, colors) };
  }
  if (THEME_COLOR.test(lower)) return { fill: colors[lower], text: textOn(colors[lower], colors) };
  const colour = canvasColour(lower);
  if (colour) {
    const { fill, text } = canvasPaint(stylesOf(colors), colour);
    return { fill: css(fill), text: css(text) || textOn(css(fill), colors) };
  }
  if (toneName(lower)) return toneStyle(lower, colors);
  const hex = hexColor(name);
  return hex ? { fill: hex, text: textOn(hex, colors) } : null;
}

/** The series colours of charts and diagrams: the highlight colour first, greys last. */
export function seriesColors(colors) {
  const main = highlightOf(colors);
  const others = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']
    .map(name => colors[name])
    .filter(hex => cleanHex(hex) !== cleanHex(main));
  return [main, ...others.filter(isColourfulAccent), ...others.filter(c => !isColourfulAccent(c))];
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

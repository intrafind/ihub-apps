// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The colours of generated slides, which the PowerPoint builder and the
 * browser view share, and when a chart labels its bars.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  colourNames,
  contrast,
  slideStyles,
  styleOf,
  toneName,
  toneStyles
} from '../../shared/slideTones.js';
import { showsValues } from '../../shared/slideCharts.js';

/** A theme whose first accent is a grey, as many company masters have it. */
const THEME = {
  dk2: '1E2A4A',
  lt2: 'EEF0F4',
  accent1: '7F7F7F',
  accent2: 'C8102E',
  accent3: '2E8B57',
  accent4: 'F2B705'
};

describe('the tones of a slide', () => {
  const styles = toneStyles(THEME);

  it('take the first real colour of the theme as the highlight, not a grey accent 1', () => {
    assert.equal(styles.accent.fill, 'C8102E');
    assert.equal(styles.light.rule, 'C8102E');
  });

  it('name the colours of the theme, and only those', () => {
    assert.deepEqual(colourNames(THEME), {
      red: 'accent2',
      green: 'accent3',
      yellow: 'accent4'
    });
    assert.equal(styleOf(styles, 'green').rule, '2E8B57');
    // No blue in this theme: a colour of the theme, never a new one.
    const rules = Object.values(styles.hues).map(hue => hue.rule);
    assert.ok(rules.includes(styleOf(styles, 'blue').rule));
  });

  it('read the names a model writes, and nothing else', () => {
    assert.equal(toneName(' Green '), 'green');
    assert.equal(toneName('violet'), 'purple');
    assert.equal(toneName('blue-solid'), 'blue-solid');
    assert.equal(toneName('dark-solid'), 'dark');
    assert.equal(toneName('constructor'), null);
    assert.equal(toneName('#ff0000'), null);
  });

  it('keep text and labels readable on every fill', () => {
    const names = ['light', 'dark', 'accent', 'red', 'green', 'yellow'];
    for (const name of names) {
      const { fill, text, label } = styleOf(styles, name);
      assert.ok(contrast(text, fill) >= 4.5, `text on ${name}`);
      assert.ok(contrast(label, fill) >= 4.5, `label on ${name}`);
    }
    for (const name of ['red-solid', 'green-solid', 'yellow-solid']) {
      const { fill, text } = styleOf(styles, name);
      assert.ok(contrast(text, fill) >= 3, `text on ${name}`);
    }
  });

  it('make the light boxes neutral next to coloured ones', () => {
    const plain = slideStyles({ cards: [{ title: 'A' }, { title: 'B', tone: 'dark' }] }, styles);
    assert.equal(plain.light.rule, 'C8102E');
    const coloured = slideStyles({ rows: [{ cards: [{ tone: 'green' }, {}] }] }, styles);
    assert.equal(coloured.light.rule, styles.dark.fill);
  });
});

describe('the values of a chart', () => {
  const chart = { categories: ['Q1', 'Q2'], series: [{ values: [1, 2] }] };

  it('are shown on a few bars, or as the chart says', () => {
    assert.equal(showsValues(chart), true);
    assert.equal(showsValues({ ...chart, showValues: false }), false);
    assert.equal(showsValues({ ...chart, type: 'line' }), false);
    assert.equal(showsValues({ ...chart, stacked: true }), false);
    assert.equal(showsValues({ ...chart, categories: Array(13).fill('x') }), false);
  });
});

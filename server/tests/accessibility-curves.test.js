// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Numbers at the curves of a chart, and what is said of a picture beside its values. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { namesAtCurves } from '../services/documents/accessibility/engine/curveNames.js';
import { wordsOf } from '../services/documents/accessibility/service/pictureAnswer.js';

const valueIn = text => Number(text.replace(/[^\d,-]/g, '').replace(',', '.'));
const RED = [200, 0, 0];
const BLUE = [0, 0, 200];
const NAMES = new Map([
  [String(RED), 'Town'],
  [String(BLUE), 'State']
]);
const YEARS = [2015, 2016, 2017, 2018, 2019];
/** 10 points for one. */
const heightOf = value => 100 + (value - 90) * 10;
const label = (text, x, y, more = {}) => ({
  text,
  size: 8,
  box: [x - 10, y, x + 10, y + 8],
  isNumber: /^\d/.test(text),
  ...more
});
const curve = (values, lineColor) => ({
  isLine: true,
  lineColor,
  course: values.map((value, at) => [100 + at * 50, heightOf(value)])
});
const town = [100, 103, 104, 107, 113];
const state = [100, 101.5, 103.5, 106, 111];
const shapes = [curve(town, RED), curve(state, BLUE)];
const axis = [90, 100, 110, 120].map(value => label(`${value}`, 70, heightOf(value) - 4));
const years = YEARS.map((year, at) => label(`${year}`, 100 + at * 50, 80));

describe('numbers at curves', () => {
  // Each stands closer to the other curve than to its own.
  const numbers = [
    label('107', 250, heightOf(106) - 9),
    label('113', 300, heightOf(111) - 4),
    label('111', 300, heightOf(111) - 16)
  ];
  const named = (own, scale) =>
    [...namesAtCurves(own, [], shapes, NAMES, scale, valueIn)].map(([{ text }, name]) => [
      text,
      name
    ]);

  it('belong to the curve that runs at their height on the axis, not to the closest one', () => {
    assert.deepEqual(named(numbers, axis), [
      ['107', 'Town'],
      ['113', 'Town'],
      ['111', 'State']
    ]);
  });

  it('give the scale together where there is no axis', () => {
    const all = town.map((value, at) => label(`${value},0`, 100 + at * 50, heightOf(value) - 12));
    assert.deepEqual(
      named(all.slice(1), []),
      town.slice(1).map(value => [`${value},0`, 'Town'])
    );
    assert.deepEqual(named(numbers.slice(0, 2), []), []);
  });

  it('belong to the curve of their color', () => {
    const colored = [
      label('107', 250, 300, { color: RED }),
      label('111', 300, 300, { color: BLUE })
    ];
    assert.deepEqual(named(colored, []), [
      ['107', 'Town'],
      ['111', 'State']
    ]);
  });
});

describe('what the file says of a picture', () => {
  const number = (text, more) => ({ text, isNumber: true, ...more });
  const name = text => ({ text, isNumber: false });

  it('puts a number at the curve the file ties it to', () => {
    const labels = ['113,2', '111,1', '104,3'].map((text, at) =>
      number(text, { series: ['Town', 'State', 'County'][at], isAtCurve: true })
    );
    const values = [
      ['State', '113,2'],
      ['Town', '111,1'],
      ['County', '104,3']
    ].map(([series, value]) => ({ series, category: '2015', value, from: 'label' }));
    const { alt, confidence } = wordsOf(
      { kind: 'chart', description: 'Line chart.', values, sure: true },
      { facts: { labels, legend: ['Town', 'State', 'County'] }, language: 'en' }
    );
    assert.match(alt, /Town: 2015 113,2/);
    assert.match(alt, /State: 2015 111,1/);
    assert.doesNotMatch(alt, /missing/);
    assert.ok(confidence < 0.7);
  });

  it('calls a value without a printed number so, and not unreadable', () => {
    const labels = ['12', '15', '19'].map(text => number(text));
    const values = ['12', '15', '19', ''].map((value, at) => ({
      series: '',
      category: `Group ${'ABCD'[at]}`,
      value,
      from: value ? 'label' : 'unreadable'
    }));
    const { alt } = wordsOf(
      { kind: 'chart', description: 'Bar chart.', values, sure: true },
      { facts: { labels }, language: 'en' }
    );
    assert.match(alt, /Group D without a readable number in the picture/);
  });

  it('adds the date, the source and the unit that stand in the picture', () => {
    const labels = [
      name('Share in %'),
      name('Results of December 2003'),
      name('Source: Town of Sampleton'),
      number('12'),
      number('15'),
      number('19')
    ];
    const answer = {
      kind: 'chart',
      description: 'Bar chart of the results.',
      values: ['12', '15', '19'].map((value, at) => ({
        series: '',
        category: 'ABC'[at],
        value,
        from: 'label'
      })),
      sure: true
    };
    const say = near => wordsOf(answer, { near, facts: { labels }, language: 'en' }).alt;
    assert.match(
      say(''),
      /Share in %.*The picture also says: “Results of December 2003”; “Source: Town of Sampleton”\./
    );
    assert.doesNotMatch(say('Source: Town of Sampleton'), /Source/);
  });

  it('says the numbers of a map whose place nobody knows', () => {
    const labels = [
      ...['+25 %', '-3 %', '+8 %', '-12 %'].map(text => number(text)),
      name('Market'),
      name('Harbor')
    ];
    const answer = { kind: 'content', description: 'Map of the traffic.', sure: true };
    const said = wordsOf(answer, { facts: { labels, isMap: true }, language: 'en' });
    assert.match(said.alt, /Numbers whose place is not certain: \+25 %; -3 %; \+8 %; -12 %/);
    assert.ok(said.confidence < 0.7);
  });
});

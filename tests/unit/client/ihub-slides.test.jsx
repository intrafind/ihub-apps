// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iHub Slides: the slide plan behind a PowerPoint file iHub made is read from
 * the file (its embedded source and its theme), drawn as HTML slides with the
 * model's text as text only, and presented one slide at a time.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import JSZip from 'jszip';

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
import {
  deckOf,
  parseSource,
  parseTheme,
  readDeck,
  slidesOf
} from '../../../client/src/features/slides/readDeck';
import {
  iconExportName,
  inlineRuns,
  paint,
  paragraphs,
  safeImage,
  toneStyle
} from '../../../client/src/features/slides/slideStyle';
import SlideChart, {
  chartColors,
  chartData,
  formatValue,
  valueAxis
} from '../../../client/src/features/slides/SlideChart';
import { contrast, headingColour, toneStyles } from '../../../shared/slideTones.js';
import SlideView, { slideKind } from '../../../client/src/features/slides/SlideView';
import SlideDeck from '../../../client/src/features/slides/SlideDeck';
import { previewTypeOf } from '../../../client/src/features/chat/utils/artifactFiles';

const THEME_XML = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Corp">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="112233"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
<a:accent1><a:srgbClr val="E30613"/></a:accent1></a:clrScheme>
<a:fontScheme name="Corp"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;

const ARGS = {
  title: 'Review',
  language: 'en-US',
  footer: 'ACME',
  slides: JSON.stringify([
    { layout: 'title', title: 'Q3 review', subtitle: 'October' },
    {
      title: 'Revenue up',
      text: '- **Two** new markets\n  - Austria\n1. First step',
      notes: 'Say hi'
    },
    { layout: 'Agenda', title: 'Plan', cards: [{ title: 'One', icon: 'rocket-launch' }] }
  ])
};

const sourceXml = source =>
  `<?xml version="1.0"?><source xmlns="urn:intrafind:ihub:document-source" version="1" encoding="base64-json">${Buffer.from(
    JSON.stringify(source),
    'utf8'
  ).toString('base64')}</source>`;

async function pptxWith(source) {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation/>');
  zip.file('ppt/theme/theme1.xml', THEME_XML);
  if (source) zip.file('customXml/ihubSource.xml', sourceXml(source));
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('reading the deck behind a PowerPoint file', () => {
  it('reads the slide plan and the theme of a deck iHub made', async () => {
    const deck = await readDeck(await pptxWith({ version: 1, tool: 'create_pptx', args: ARGS }));
    expect(deck.slides).toHaveLength(3);
    expect(deck.title).toBe('Review');
    expect(deck.footer).toBe('ACME');
    expect(deck.aspectRatio).toBe('16:9');
    expect(deck.theme.colors.accent1).toBe('#E30613');
    expect(deck.theme.colors.dk1).toBe('#000000');
    expect(deck.theme.fonts).toEqual({ heading: 'Georgia', body: 'Arial' });
  });

  it('has nothing for a file without a slide plan, or one a script made', async () => {
    expect(await readDeck(await pptxWith(null))).toBeNull();
    expect(
      await readDeck(await pptxWith({ tool: 'create_pptx_script', args: { script: 'x' } }))
    ).toBeNull();
  });

  it('takes the slides as an array or as JSON text, and ignores what is not a slide', () => {
    expect(slidesOf([{ title: 'a' }, null, 'x'])).toEqual([{ title: 'a' }]);
    expect(slidesOf('[{"title":"a"}]')).toEqual([{ title: 'a' }]);
    expect(slidesOf('not json')).toEqual([]);
    expect(parseSource('<source>!!</source>')).toBeNull();
  });

  it('draws a deck without a company template in the colour the model chose', () => {
    const deck = deckOf(
      { tool: 'create_pptx', args: { slides: [{ title: 'a' }], primaryColor: '0f766e' } },
      parseTheme(THEME_XML)
    );
    expect(deck.theme.colors.accent1).toBe('#0F766E');
    const templated = deckOf(
      {
        tool: 'create_pptx',
        args: { slides: [{ title: 'a' }], primaryColor: '#0f766e', template: 'corp' }
      },
      parseTheme(THEME_XML)
    );
    expect(templated.theme.colors.accent1).toBe('#E30613');
  });
});

describe('text and colours of a slide', () => {
  it('splits Markdown into paragraphs, bullets with levels and steps', () => {
    expect(paragraphs('Intro\n- a\n  - b\n2. c')).toEqual([
      { kind: 'p', level: 0, text: 'Intro' },
      { kind: 'bullet', level: 0, text: 'a' },
      { kind: 'bullet', level: 1, text: 'b' },
      { kind: 'number', level: 0, n: 2, text: 'c' }
    ]);
    expect(inlineRuns('a **b** _c_')).toEqual([
      { text: 'a ' },
      { text: 'b', bold: true },
      { text: ' ' },
      { text: 'c', italic: true }
    ]);
  });

  it('turns tones, theme colours and hex values into a fill with readable text', () => {
    const colors = parseTheme(THEME_XML).colors;
    expect(paint('accent', colors)).toMatchObject({ fill: '#E30613', text: '#FFFFFF' });
    expect(paint('lt2', colors).text).toBe('#000000');
    expect(paint('#ffff00', colors)).toEqual({ fill: '#FFFF00', text: '#000000' });
    expect(paint('none', colors).none).toBe(true);
    // A colour name takes the theme's colour closest to it: a pale fill with its rule for a box.
    expect(toneStyle('red', colors)).toMatchObject({ rule: '#E30613', text: '#112233' });
    expect(paint('no-colour', colors)).toBeNull();
    expect(toneStyle('dark', colors).fill).toBe('#112233');
  });

  it('draws a colour of the canvas as the PowerPoint file does', () => {
    const colors = { ...parseTheme(THEME_XML).colors };
    const styles = toneStyles(colors);
    expect(paint('red', colors).fill).toBe('#E30613');
    expect(paint('red-solid', colors).fill).toBe('#E30613');
    expect(paint('red-light', colors).fill).toBe(`#${styles.hues.accent1.fill}`);
    expect(paint('light-red', colors)).toEqual(paint('red-light', colors));
    expect(paint('muted', colors).fill).toBe(`#${styles.muted}`);
    expect(paint('white', colors).fill).toBe('#FFFFFF');
  });

  it('reads the colour of a chart in "color" too, and ignores an unknown one', () => {
    const colors = { ...parseTheme(THEME_XML).colors };
    const data = chartData({ categories: ['a', 'b'], series: [{ values: [1, 2] }] });
    const main = chart => chartColors(chart, data, colors).palette[0];
    expect(main({ color: 'dark' })).toBe('#112233');
    expect(main({ tone: 'sparkly' })).toBe(main({}));
    expect(chartColors({ highlight: 'b' }, { ...data, type: 'area' }, colors).byCategory).toBe(
      false
    );
  });

  it('keeps a heading readable on the slide, whatever the tone of its part', () => {
    const styles = toneStyles(parseTheme(THEME_XML).colors);
    for (const tone of ['light', 'dark', 'accent', 'red', 'red-solid', 'blue-solid', null]) {
      expect(contrast(headingColour(styles, tone), 'FFFFFF')).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('shows only inline pictures, and names icons as Heroicons exports', () => {
    expect(safeImage({ data: 'data:image/png;base64,AAAA' })).toBe('data:image/png;base64,AAAA');
    expect(safeImage('https://example.org/a.png')).toBeNull();
    expect(safeImage('data:image/svg+xml;base64,AAAA')).toBeNull();
    expect(iconExportName('rocket-launch')).toBe('RocketLaunchIcon');
    expect(iconExportName('../x')).toBeNull();
  });

  it('cleans chart data and formats values', () => {
    const data = chartData({
      type: 'pie',
      categories: ['A', 'B'],
      series: [{ values: ['1', 'x'] }]
    });
    expect(data).toMatchObject({ type: 'pie', series: [{ name: 'Series 1', values: [1, 0] }] });
    expect(chartData({ type: 'radar' }).type).toBe('column');
    expect(formatValue(0.125, '0.0%')).toBe('12.5 %');
    // As it is, like PowerPoint, unless the chart gives a number format.
    expect(formatValue(1.35)).toMatch(/^1[.,]35$/);
    expect(formatValue(1.35, '0.0')).toMatch(/^1[.,][34]$/);
    expect(formatValue(1.35, '#,##0')).toBe('1');
  });

  it('draws a template layout the model named as a content slide', () => {
    expect(slideKind({ layout: 'Agenda' })).toBe('content');
    expect(slideKind({ layout: 'Title' })).toBe('title');
    expect(slideKind({ left: { text: 'a' } })).toBe('two-column');
  });

  it('resolves the slide type the way the PowerPoint builder does', () => {
    expect(slideKind({ layout: 'cover' })).toBe('title');
    expect(slideKind({ layout: 'comparison' })).toBe('two-column');
    expect(slideKind({ layout: 'two_column' })).toBe('two-column');
    expect(slideKind({ layout: 'titleOnly' })).toBe('title-only');
    // A first slide with nothing but a title and subtitle is the title slide.
    expect(slideKind({ title: 'Q3', subtitle: 'October' }, 0)).toBe('title');
    // A later slide with nothing but its title is built as a section slide.
    expect(slideKind({ title: 'Q3', subtitle: 'October' }, 1)).toBe('section');
    expect(slideKind({ title: 'Q3', layout: 'content' }, 3)).toBe('section');
    expect(slideKind({ title: 'Q3', layout: 'Kapitel' }, 3)).toBe('content');
    expect(slideKind({ title: 'Q3', text: 'Hi' }, 0)).toBe('content');
    expect(slideKind({ title: 'Q3', timeline: [{ title: 'a' }] }, 0)).toBe('content');
  });

  it('stacks only the chart types PowerPoint stacks', () => {
    const chart = { categories: ['A'], series: [{ values: [1] }], stacked: true };
    expect(chartData({ ...chart, type: 'column' }).stacked).toBe(true);
    expect(chartData({ ...chart, type: 'area' }).stacked).toBe(true);
    expect(chartData({ ...chart, type: 'line' }).stacked).toBe(false);
    expect(chartData({ ...chart, type: 'column', stacked: 'yes' }).stacked).toBe(false);
  });

  it('runs the value axis below zero for negative values', () => {
    expect(valueAxis(0, 7)).toEqual({ low: 0, high: 8, ticks: [0, 2, 4, 6, 8] });
    const axis = valueAxis(-2, 4);
    expect(axis.low).toBeLessThan(0);
    expect(axis.ticks).toContain(0);
    expect(axis.high).toBeGreaterThanOrEqual(4);
    expect(valueAxis(0, 0)).toMatchObject({ low: 0, high: 1 });
  });

  it('draws a negative column below the zero line, with its value', () => {
    const colors = { dk1: '#000000', lt1: '#ffffff', lt2: '#eeeeee', accent1: '#e30613' };
    const { container } = render(
      <SlideChart
        chart={{
          type: 'column',
          categories: ['Q1', 'Q2', 'Q3'],
          series: [{ name: 'Growth', values: [4, -2, 3] }],
          showValues: true
        }}
        colors={colors}
      />
    );
    const bars = [...container.querySelectorAll('rect')];
    expect(bars).toHaveLength(3);
    const top = bar => Number(bar.getAttribute('y'));
    const height = bar => Number(bar.getAttribute('height'));
    expect(height(bars[1])).toBeGreaterThan(0);
    // The negative bar starts where the positive ones end: at the zero line.
    expect(top(bars[1])).toBeCloseTo(top(bars[0]) + height(bars[0]));
    expect(container.textContent).toContain('-2');
  });
});

describe('the slides in the viewer', () => {
  const deck = deckOf({ tool: 'create_pptx', args: ARGS }, parseTheme(THEME_XML));

  it('draws the rows of a slide, with a row that holds only a callout as a banner', () => {
    render(
      <SlideView
        slide={{
          title: 'The library opens',
          rows: [
            {
              cards: [
                { title: 'Reading room', text: 'Open until ten.', tone: 'green' },
                { title: 'Workshop', text: 'Tools to borrow.' }
              ]
            },
            { callout: { title: 'Decision', text: 'Approve in March.', tone: 'dark' } }
          ]
        }}
        deck={deck}
        number={2}
      />
    );
    for (const text of ['Reading room', 'Workshop', 'Decision', 'Approve in March.']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it('shows the model text as text, never as markup', () => {
    render(
      <SlideView
        slide={{ title: '<img src=x onerror=alert(1)>', text: '- <b>bold</b>' }}
        deck={deck}
        number={2}
      />
    );
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(screen.getByText('<b>bold</b>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('ACME')).toBeInTheDocument();
  });

  it('lists the slides with their notes and presents them with the keyboard', async () => {
    render(<SlideDeck deck={deck} />);
    expect(screen.getByText('Revenue up')).toBeInTheDocument();
    expect(screen.queryByText('Say hi')).toBeNull();
    fireEvent.click(screen.getByLabelText('Speaker notes'));
    expect(screen.getByText('Say hi')).toBeInTheDocument();

    const present = screen.getByRole('button', { name: 'Present' });
    present.focus();
    fireEvent.click(present);
    const presenter = screen.getByTestId('slide-presenter');
    expect(within(presenter).getByText('1 / 3')).toBeInTheDocument();
    fireEvent.keyDown(presenter, { key: 'ArrowRight' });
    fireEvent.keyDown(presenter, { key: ' ' });
    fireEvent.keyDown(presenter, { key: 'ArrowRight' });
    expect(within(presenter).getByText('3 / 3')).toBeInTheDocument();
    fireEvent.keyDown(presenter, { key: 'Home' });
    expect(within(presenter).getByText('1 / 3')).toBeInTheDocument();
    // Enter on a toolbar button presses that button: Previous goes back.
    fireEvent.keyDown(presenter, { key: 'End' });
    const previous = within(presenter).getByRole('button', { name: 'Previous slide' });
    fireEvent.keyDown(previous, { key: 'Enter' });
    expect(within(presenter).getByText('3 / 3')).toBeInTheDocument();
    fireEvent.click(previous);
    expect(within(presenter).getByText('2 / 3')).toBeInTheDocument();
    fireEvent.keyDown(presenter, { key: 'Escape' });
    expect(screen.queryByTestId('slide-presenter')).toBeNull();
    // Focus goes back to the button that opened the presentation.
    await waitFor(() => expect(present).toHaveFocus());
  });

  it('opens presentations in the viewer', () => {
    expect(
      previewTypeOf({
        name: 'deck.pptx',
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      })
    ).toBe('slides');
    expect(previewTypeOf({ name: 'deck.ppt', mimeType: 'application/vnd.ms-powerpoint' })).toBe(
      'none'
    );
  });
});

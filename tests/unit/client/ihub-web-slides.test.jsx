// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Web decks in iHub Slides: read from their `.slides` file, presented with parts that appear one
 * after another, and saved as a web page that presents itself.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
import { DEFAULT_THEME, readDeck } from '../../../client/src/features/slides/readDeck';
import SlideDeck from '../../../client/src/features/slides/SlideDeck';
import { SLIDE_CLASSES, pageOfDeck } from '../../../client/src/features/slides/webPageOfDeck';
import {
  artifactBadge,
  previewTypeOf,
  savedArtifactName
} from '../../../client/src/features/chat/utils/artifactFiles';
import { savedArtifactBlob } from '../../../client/src/features/chat/utils/artifactLibraryKit';
import { canUseArtifactInApp } from '../../../client/src/features/chat/utils/useInApp';
import { canCopyArtifactToProject } from '../../../client/src/features/projects/utils/projectImport';
import {
  WEB_SLIDES_MEDIA_TYPE,
  packLook,
  unpackLook,
  webDeckOf,
  webSlidesText
} from '../../../shared/webSlides.js';

const LOGO = 'data:image/png;base64,iVBORw0KGgo=';
const layout = {
  background: { image: LOGO },
  decorations: [{ kind: 'image', box: { left: 1, top: 1, width: 5, height: 5 }, src: LOGO }],
  title: { box: { left: 4, top: 4, width: 92, height: 12 }, anchor: 'b' },
  body: { box: { left: 4, top: 20, width: 92, height: 70 } }
};
const lookFor = count => ({
  size: { cx: 12192000, cy: 6858000 },
  slides: Array.from({ length: count }, () => ({ ...layout, header: null }))
});
const fileOf = (slides, args = {}, look = null) =>
  webSlidesText({
    args: { title: 'Library', language: 'en-US', ...args, slides },
    theme: DEFAULT_THEME,
    look: packLook(look)
  });

/** One of each thing a slide can show, so the page's style sheet is checked against all of it. */
const RICH = [
  { layout: 'title', title: 'Library 2027', subtitle: 'Plan' },
  { layout: 'section', title: 'Part one' },
  { title: 'Text', text: '- a\n  - b\n- c\n1. one\nplain', callout: { title: 'Mind', text: 'x' } },
  {
    title: 'Cards',
    cards: [{ title: 'A', icon: 'users', number: '1', label: 'L' }, { title: 'B' }]
  },
  { title: 'Steps', text: 'Lead.', steps: [{ title: 'A' }, { title: 'B' }], callout: 'So what' },
  {
    title: 'Figures',
    metrics: [{ value: '1', label: 'x' }],
    split: [
      { value: 'a', share: 60 },
      { value: 'b', share: 40 }
    ]
  },
  { title: 'Table', table: { header: ['a', 'b'], rows: [['x', '1']] }, source: 'Survey' },
  {
    title: 'Bars',
    chart: {
      type: 'column',
      categories: ['a', 'b'],
      series: [
        { name: 's', values: [1, 2] },
        { name: 't', values: [2, 1] }
      ]
    }
  },
  {
    title: 'Pie',
    chart: { type: 'pie', categories: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] }
  },
  {
    title: 'Matrix',
    matrix: { xAxis: 'x', yAxis: 'y', quadrants: [{ title: 'q' }, { title: 'r' }] }
  },
  {
    title: 'Timeline',
    timeline: [
      { date: 'Q1', title: 'a' },
      { date: 'Q2', title: 'b' }
    ]
  },
  {
    title: 'Funnel',
    funnel: [
      { title: 'a', value: 2 },
      { title: 'b', value: 1 }
    ]
  },
  { title: 'Agenda', agenda: ['a', { title: 'b', text: 'c' }] },
  { title: 'Quote', quote: { text: 'q', author: 'A' } },
  { title: 'Picture', image: { data: LOGO, caption: 'c' } },
  {
    title: 'Rows',
    rows: [{ arrows: true, columns: [{ heading: 'h', cards: [{ title: 'a' }] }, { text: 'b' }] }]
  },
  { layout: 'two-column', title: 'Two', left: { text: 'a' }, right: { text: 'b' } },
  {
    layout: 'title-only',
    title: 'Shapes',
    shapes: [
      { type: 'rect', x: 1, y: 1, text: 't' },
      { type: 'icon', icon: 'users' },
      { type: 'line', x: 1, y: 1, x2: 5, y2: 5, arrow: 'end' }
    ]
  }
];

describe('a web deck file', () => {
  it('stores layouts and pictures once, and gives the look back unchanged', () => {
    const look = lookFor(3);
    const packed = packLook(look);
    expect(packed.layouts).toHaveLength(1);
    expect(packed.images).toEqual([LOGO]);
    expect(unpackLook(JSON.parse(JSON.stringify(packed)))).toEqual(look);
  });

  it('is read like a PowerPoint file iHub made', async () => {
    const text = fileOf([{ title: 'A' }], { transition: 'nonsense' }, lookFor(1));
    const deck = await readDeck(new TextEncoder().encode(text).buffer);
    expect(deck.web).toBe(true);
    expect(deck.transition).toBe('fade');
    expect(deck.size.widthPt).toBe(960);
    expect(webDeckOf('{"tool":"other"}')).toBeNull();
    expect(webDeckOf('{broken')).toBeNull();
  });

  it('opens as slides, and is offered only where it can be read', () => {
    const file = {
      id: 'a1',
      name: 'plan.slides',
      mimeType: WEB_SLIDES_MEDIA_TYPE,
      kind: 'document'
    };
    expect(previewTypeOf(file)).toBe('slides');
    expect(artifactBadge(file)).toBe('SLIDES');
    expect(savedArtifactName(file)).toBe('plan.html');
    // A text file that only has the extension is saved as it is.
    expect(savedArtifactName({ ...file, mimeType: 'text/plain' })).toBe('plan.slides');
    expect(canUseArtifactInApp(file)).toBe(false);
    expect(canCopyArtifactToProject(file)).toBe(false);
  });

  it('loads nothing from elsewhere, whoever wrote the file', async () => {
    const far = 'https://evil.example/x.png';
    const look = packLook(lookFor(1));
    const file = JSON.parse(fileOf([{ title: 'A', text: 'b' }]));
    file.theme = {
      colors: { ...DEFAULT_THEME.colors, lt1: `url(${far})`, styles: { x: far } },
      fonts: DEFAULT_THEME.fonts
    };
    file.look = {
      ...look,
      images: [far],
      layouts: [
        {
          ...look.layouts[0],
          background: { gradient: `u\\72l(${far})` },
          decorations: [
            { kind: 'image', box: {}, src: far },
            { kind: 'image', box: {}, src: { image: 0 } },
            { kind: 'image', box: {}, src: '\\\\evil.example/x.png' },
            { kind: 'shape', box: {}, fill: { image: far, color: `url(${far})` }, text: far }
          ]
        }
      ]
    };
    const html = await pageOfDeck(webDeckOf(JSON.stringify(file)));
    // Only the fixed text of the template still has the address.
    expect(html.match(/evil\.example/g)).toHaveLength(1);
  });

  it('is no deck without a slide that can be shown', () => {
    expect(webDeckOf(fileOf([null]))).toBeNull();
  });
});

describe('presenting a web deck', () => {
  const hidden = presenter => presenter.querySelectorAll('[data-part-hidden]').length;
  const deck = webDeckOf(
    fileOf([
      { title: 'Steps', reveal: true, steps: [{ title: 'Ask' }, { title: 'Try' }] },
      { title: 'End', cards: [{ title: 'X' }] }
    ])
  );
  const press = key => fireEvent.keyDown(screen.getByTestId('slide-presenter'), { key });

  it('shows the parts of a slide one by one, then the next slide, and goes back the same way', () => {
    render(<SlideDeck deck={deck} />);
    expect(hidden(screen.getByTestId('slide-deck'))).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Present' }));
    const presenter = screen.getByTestId('slide-presenter');
    // Two steps and the arrow between them.
    expect(hidden(presenter)).toBe(3);
    press('ArrowRight');
    expect(hidden(presenter)).toBe(2);
    press('ArrowRight');
    expect(hidden(presenter)).toBe(0);
    expect(within(presenter).getByText('1 / 2')).toBeInTheDocument();
    press('ArrowRight');
    expect(within(presenter).getByText('2 / 2')).toBeInTheDocument();
    expect(hidden(presenter)).toBe(0);
    press('ArrowLeft');
    expect(within(presenter).getByText('1 / 2')).toBeInTheDocument();
    expect(hidden(presenter)).toBe(0);
    press('ArrowLeft');
    expect(hidden(presenter)).toBe(2);
  });

  it('shows an arrow no part comes after with the part before it', () => {
    const columns = [{ text: 'A' }, { quote: { text: 'B' } }, { quote: { text: 'C' } }];
    render(
      <SlideDeck
        deck={webDeckOf(
          fileOf([
            { title: 'Row', reveal: true, rows: [{ arrows: true, columns }] },
            { title: 'E' }
          ])
        )}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Present' }));
    const presenter = screen.getByTestId('slide-presenter');
    expect(hidden(presenter)).toBe(3);
    press('ArrowRight');
    expect(hidden(presenter)).toBe(0);
    expect(within(presenter).getByText('1 / 2')).toBeInTheDocument();
  });
});

describe('a web deck as a web page', () => {
  it('has every slide, and styles for every class the slides use', async () => {
    for (const look of [null, lookFor(RICH.length)]) {
      const html = await pageOfDeck(webDeckOf(fileOf(RICH, {}, look)));
      const page = new DOMParser().parseFromString(html, 'text/html');
      expect(page.querySelectorAll('section.page')).toHaveLength(RICH.length);
      const used = new Set(
        Array.from(page.querySelectorAll('section.page *')).flatMap(e => Array.from(e.classList))
      );
      expect([...used].filter(name => !(name in SLIDE_CLASSES))).toEqual([]);
    }
  });

  it('shows what the model wrote as text, and loads nothing', async () => {
    const evil = '</script><img src=x onerror=alert(1)>';
    const html = await pageOfDeck(
      webDeckOf(
        fileOf([{ title: evil, text: evil, notes: evil }], { title: evil, language: '"><x' })
      )
    );
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelectorAll('img, x')).toHaveLength(0);
    expect(page.querySelectorAll('script')).toHaveLength(1);
    expect(page.title).toBe(evil);
    expect(page.querySelector('.page').getAttribute('data-notes')).toBe(evil);
    expect(html).not.toMatch(/(src|href)="https?:/);
  });

  it('presents itself step by step', async () => {
    const html = await pageOfDeck(
      webDeckOf(
        fileOf([
          {
            title: 'Steps',
            reveal: true,
            notes: 'Pause',
            cards: [{ title: 'Ask' }, { title: 'Try' }]
          },
          { title: 'End' }
        ])
      )
    );
    const page = new DOMParser().parseFromString(html, 'text/html');
    document.body.innerHTML = page.body.innerHTML;
    new Function(page.querySelector('script').textContent)();
    const place = () => document.getElementById('place').textContent;
    const hidden = () => document.querySelectorAll('.page[data-on] [data-part-hidden]').length;
    const press = key =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    expect([place(), hidden()]).toEqual(['1 / 2', 2]);
    press(' ');
    expect([place(), hidden()]).toEqual(['1 / 2', 1]);
    press('ArrowRight');
    press('ArrowRight');
    expect(place()).toBe('2 / 2');
    press('ArrowLeft');
    expect([place(), hidden()]).toEqual(['1 / 2', 0]);
    press('n');
    expect(document.getElementById('notes').textContent).toBe('Pause');
    document.body.innerHTML = '';
  });

  it('holds each picture once, however many slides show it', async () => {
    const slides = Array.from({ length: 5 }, (_, i) => ({ title: `Slide ${i + 1}` }));
    const html = await pageOfDeck(webDeckOf(fileOf(slides, {}, lookFor(5))));
    expect(html.split(LOGO)).toHaveLength(2);
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelectorAll('.page [style*="var(--picture-0)"]')).toHaveLength(5);
    document.body.innerHTML = page.body.innerHTML;
    new Function(page.querySelector('script').textContent)();
    const logos = Array.from(document.querySelectorAll('.page img'));
    expect(logos.map(img => img.getAttribute('src'))).toEqual(Array(5).fill(LOGO));
    expect(document.documentElement.style.getPropertyValue('--picture-0')).toBe(`url("${LOGO}")`);
    document.body.innerHTML = '';
  });

  it('prints pages of the shape of the slides', async () => {
    const pageSize = async args =>
      /@page \{ size: (\S+) (\S+);/.exec(
        await pageOfDeck(webDeckOf(fileOf([{ title: 'A' }], args)))
      );
    expect((await pageSize({})).slice(1)).toEqual(['13.333in', '7.500in']);
    expect((await pageSize({ aspectRatio: '4:3' })).slice(1)).toEqual(['13.333in', '10.000in']);
  });

  it('is what the download saves', async () => {
    const text = fileOf([{ title: 'A' }]);
    const blob = { arrayBuffer: async () => new TextEncoder().encode(text).buffer };
    Object.setPrototypeOf(blob, Blob.prototype);
    const deck = { name: 'plan.slides', mimeType: WEB_SLIDES_MEDIA_TYPE };
    const saved = await savedArtifactBlob(blob, deck, { enabled: false });
    expect(saved.type).toBe('text/html');
    const text2 = { name: 'notes.slides', mimeType: 'text/plain' };
    expect(await savedArtifactBlob(blob, text2, { enabled: false })).toBe(blob);
  });

  it('prints the parts that were not shown yet', async () => {
    const html = await pageOfDeck(webDeckOf(fileOf([{ title: 'A' }])));
    expect(html.indexOf('[data-part-hidden] { opacity: 1')).toBeGreaterThan(
      html.indexOf('[data-part-hidden] { opacity: 0')
    );
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iHub Slides draws a deck in its template's look: the background, the
 * pictures and shapes of the slide master and layout, and the layout's boxes
 * for the title, the content, the footer and the slide number.
 */
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import JSZip from 'jszip';

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
import { readDeck } from '../../../client/src/features/slides/readDeck';
import { resolvePart } from '../../../client/src/features/slides/readTemplateLook';
import SlideView from '../../../client/src/features/slides/SlideView';

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = list =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`
    )
    .join('')}</Relationships>`;
const xfrm = (x, y, cx, cy) =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const ph = (type, idx, rect = '', extra = '') =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${idx + 10}" name="${type}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}" idx="${idx}"/></p:nvPr></p:nvSpPr><p:spPr>${rect}</p:spPr><p:txBody><a:bodyPr${extra}/><a:lstStyle/><a:p/></p:txBody></p:sp>`;

// A 10 000 000 × 5 000 000 EMU slide, so a box's per cent is easy to read.
const W = 10000000;
const H = 5000000;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const MASTER = `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill></p:bgPr></p:bg><p:spTree>
${ph('title', 0, xfrm(500000, 250000, 9000000, 1000000), ' anchor="b"')}
${ph('body', 1, xfrm(500000, 1500000, 9000000, 3000000))}
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 4800000, W, 200000)}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="E30613"/></a:solidFill></p:spPr></p:sp>
<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="Logo group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="9000000" y="100000"/><a:ext cx="800000" cy="400000"/><a:chOff x="0" y="0"/><a:chExt cx="1600000" cy="800000"/></a:xfrm></p:grpSpPr>
<p:pic><p:nvPicPr><p:cNvPr id="5" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr>${xfrm(0, 0, 1600000, 800000)}</p:spPr></p:pic></p:grpSp>
</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle></p:txStyles></p:sldMaster>`;

// The content layout inherits the master's boxes and adds a footer and a slide number.
const STYLE = (ln, fill) =>
  `<p:style><a:lnRef idx="${ln}"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="${fill}"><a:schemeClr val="dk2"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>`;
// A rule under the title and a box, both left in their theme style (colours only in `p:style`).
const THEMED = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="40" name="Rule"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(500000, 1300000, 9000000, 0)}<a:prstGeom prst="line"/></p:spPr>${STYLE(1, 0)}</p:cxnSp><p:sp><p:nvSpPr><p:cNvPr id="41" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 200000, 200000)}<a:prstGeom prst="rect"/></p:spPr>${STYLE(0, 1)}</p:sp>`;
const CONTENT_LAYOUT = `<p:sldLayout ${NS}><p:cSld name="Title and Content"><p:spTree>${THEMED}${ph('title', 0)}${ph('body', 1)}${ph('ftr', 11, xfrm(500000, 4500000, 4000000, 300000))}${ph('sldNum', 12, xfrm(8500000, 4500000, 1000000, 300000))}</p:spTree></p:cSld></p:sldLayout>`;
// The title layout hides the master's graphics and has a picture background of its own.
const TITLE_LAYOUT = `<p:sldLayout ${NS} showMasterSp="0"><p:cSld name="Title Slide"><p:bg><p:bgPr><a:blipFill><a:blip r:embed="rId2"/></a:blipFill></p:bgPr></p:bg><p:spTree>${ph('ctrTitle', 0, xfrm(1000000, 1000000, 8000000, 1500000), ' anchor="b"')}${ph('subTitle', 1, xfrm(1000000, 2600000, 8000000, 800000))}<p:sp><p:nvSpPr><p:cNvPr id="50" name="Light mark"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 500000, 500000)}<a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:clrMapOvr></p:sldLayout>`;

const slideXml = title =>
  `<p:sld ${NS}><p:cSld><p:spTree>${ph(title, 0)}</p:spTree></p:cSld></p:sld>`;

const THEME = `<a:theme ${NS}><a:themeElements><a:clrScheme name="Corp"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="112233"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="E30613"/></a:accent1></a:clrScheme><a:fontScheme name="Corp"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;

const PLAN = {
  tool: 'create_pptx',
  args: {
    title: 'Review',
    footer: 'ACME',
    templateFileId: 'abc',
    slides: [
      { layout: 'title', title: 'Q3 review', subtitle: 'October' },
      { title: 'Revenue', text: '- Up' }
    ]
  }
};

async function deckFile({ templateSlides = 0 } = {}) {
  const zip = new JSZip();
  const source = Buffer.from(JSON.stringify(PLAN)).toString('base64');
  zip.file(
    'customXml/ihubSource.xml',
    `<?xml version="1.0"?><source xmlns="urn:intrafind:ihub:document-source" version="1" encoding="base64-json">${source}</source>`
  );
  const slides = [];
  for (let i = 0; i < templateSlides; i += 1) slides.push(['title', `kept${i}`]);
  slides.push(['title', 'slide1'], ['content', 'slide2']);
  zip.file(
    'ppt/presentation.xml',
    `<p:presentation ${NS}><p:sldIdLst>${slides
      .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`)
      .join('')}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/></p:presentation>`
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    rels(slides.map(([, name], i) => [`rId${i + 2}`, 'slide', `slides/${name}.xml`]))
  );
  for (const [kind, name] of slides) {
    zip.file(`ppt/slides/${name}.xml`, slideXml(kind === 'title' ? 'ctrTitle' : 'title'));
    zip.file(
      `ppt/slides/_rels/${name}.xml.rels`,
      rels([['rId1', 'slideLayout', `../slideLayouts/slideLayout${kind === 'title' ? 1 : 2}.xml`]])
    );
  }
  zip.file('ppt/slideLayouts/slideLayout1.xml', TITLE_LAYOUT);
  zip.file('ppt/slideLayouts/slideLayout2.xml', CONTENT_LAYOUT);
  for (const n of [1, 2]) {
    zip.file(
      `ppt/slideLayouts/_rels/slideLayout${n}.xml.rels`,
      rels([
        ['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'],
        ['rId2', 'image', '../media/cover.png']
      ])
    );
  }
  zip.file('ppt/slideMasters/slideMaster1.xml', MASTER);
  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    rels([
      ['rId9', 'image', '../media/logo.png'],
      ['rId10', 'theme', '../theme/theme1.xml']
    ])
  );
  zip.file('ppt/theme/theme1.xml', THEME);
  zip.file('ppt/media/logo.png', PNG);
  zip.file('ppt/media/cover.png', PNG);
  return zip.generateAsync({ type: 'uint8array' });
}

describe('the template look of a deck', () => {
  it('resolves relationship targets against the part that names them', () => {
    expect(resolvePart('ppt/slides/slide1.xml', '../slideLayouts/slideLayout2.xml')).toBe(
      'ppt/slideLayouts/slideLayout2.xml'
    );
    expect(resolvePart('ppt/presentation.xml', 'slides/slide1.xml')).toBe('ppt/slides/slide1.xml');
  });

  it('reads the boxes, background and graphics of each slide layout', async () => {
    const deck = await readDeck((await deckFile()).buffer);
    expect(deck.look.size).toEqual({ cx: W, cy: H });
    const [cover, content] = deck.look.slides;

    // The title layout: its own picture background, no master graphics, its own boxes.
    expect(cover.background.image).toMatch(/^data:image\/png;base64,/);
    // Only its own mark, coloured with the layout's colour map (tx1 is light there).
    expect(cover.decorations).toHaveLength(1);
    expect(cover.decorations[0].fill.color).toBe('#FFFFFF');
    expect(cover.title).toEqual({
      box: { left: 10, top: 20, width: 80, height: 30 },
      anchor: 'b'
    });
    expect(cover.subtitle.box).toEqual({ left: 10, top: 52, width: 80, height: 16 });

    // The content layout: boxes taken from the master, the master's bar and grouped logo.
    expect(content.background.color).toBe('#EEEEEE');
    expect(content.title).toEqual({ box: { left: 5, top: 5, width: 90, height: 20 }, anchor: 'b' });
    expect(content.body.box).toEqual({ left: 5, top: 30, width: 90, height: 60 });
    expect(content.footer.box).toEqual({ left: 5, top: 90, width: 40, height: 6 });
    expect(content.number.box).toEqual({ left: 85, top: 90, width: 10, height: 6 });
    expect(content.titleColor).toBe('#112233');
    expect(content.textColor).toBe('#333333');
    const [bar, logo, rule, box] = content.decorations;
    expect(bar).toMatchObject({ kind: 'shape', fill: { color: '#E30613' } });
    expect(bar.box).toMatchObject({ left: 0, top: 96, width: 100, height: 4 });
    expect(logo).toMatchObject({ kind: 'image', box: { left: 90, top: 2, width: 8, height: 8 } });
    // Colours of shapes left in their theme style.
    expect(rule).toMatchObject({ kind: 'line', stroke: { color: '#E30613' }, box: { height: 0 } });
    expect(box).toMatchObject({ kind: 'shape', fill: { color: '#112233' }, stroke: null });
    // The file's slide size sets the scale, whatever the plan's aspect ratio says.
    expect(deck.size).toEqual({ widthPt: W / 12700, ratio: 2 });
  });

  it('matches the slide plan to the slides iHub wrote, after the template slides it kept', async () => {
    const deck = await readDeck((await deckFile({ templateSlides: 2 })).buffer);
    expect(deck.look.slides).toHaveLength(2);
    expect(deck.look.slides[0].subtitle).toBeTruthy();
    expect(deck.look.slides[1].footer).toBeTruthy();
  });

  it('draws the slide into the layout boxes over the template graphics', async () => {
    const deck = await readDeck((await deckFile()).buffer);
    const { container } = render(<SlideView slide={deck.slides[1]} deck={deck} number={2} />);
    const title = screen.getByRole('heading', { name: 'Revenue' }).parentElement;
    expect(title).toHaveStyle({ left: '5%', top: '5%', width: '90%', height: '20%' });
    expect(screen.getByText('ACME')).toHaveStyle({ left: '5%', top: '90%' });
    const layer = container.querySelector('[aria-hidden="true"]');
    expect(layer.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringMatching(/^data:image\/png/)
    );
    // Body text on the slide takes the template's text colour, not the theme's dark one.
    expect(screen.getByText('Up').closest('[style*="color"]')).toHaveStyle({
      color: 'rgb(51, 51, 51)'
    });
    // A flat rule is a border scaled with the slide, not a degenerate SVG.
    expect(layer.querySelector('div[style*="border-top"]').getAttribute('style')).toContain(
      'calc(var(--pt)'
    );
    expect(layer.querySelector('svg')).toBeNull();
    expect(layer.querySelector('div[style*="border-top"]')).not.toBeNull();
    expect(container.firstChild.firstChild).toHaveStyle({ aspectRatio: `${W} / ${H}` });
  });

  it('keeps iHub’s own layout for a file whose template cannot be read', async () => {
    const zip = await JSZip.loadAsync(await deckFile());
    zip.remove('ppt/presentation.xml');
    const deck = await readDeck(await zip.generateAsync({ type: 'uint8array' }));
    expect(deck.slides).toHaveLength(2);
    expect(deck.look).toBeUndefined();
  });
});

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Everything a page draws is tagged or marked as decoration (rule 7.1-3 of
 * PDF/UA-1), in whatever odd way the file was written. And second looks with
 * text recognition have a limit.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { limitedReads } from '../services/documents/accessibility/engine/extraReads.js';
import { closeGaps, withoutMark } from '../services/documents/accessibility/engine/markContent.js';
import { checkOldLayers } from '../services/documents/accessibility/engine/oldLayer.js';
import { contentOf, pageContent } from '../services/documents/accessibility/engine/pdfObjects.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = value => PDFName.of(value);
const latin = bytes => new TextDecoder('latin1').decode(bytes);
const bytesOf = text => Uint8Array.from([...text].map(char => char.charCodeAt(0)));

const say = (words, y) => `BT /F1 11 Tf 60 ${y} Td (${words}) Tj ET `;
const PROSE = say('The office is open on every working day from eight', 700);
const RULE = '60 480 100 1 re f ';

/** A page with these instructions. `setUp` gives further resources and may give the instructions. */
async function drawn(instructions, setUp = () => ({})) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const Font = { F1: font.ref };
  const stream = (text, dict = {}) => context.register(context.stream(bytesOf(text), dict));
  const form = (text, resources = {}, dict = {}) =>
    stream(text, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 595, 842],
      Resources: { Font, ...resources },
      ...dict
    });
  const layer = () => context.register(context.obj({ Type: 'OCG', Name: PDFString.of('A layer') }));
  const { body = instructions, resources, after } = setUp({ doc, page, stream, form, layer });
  page.node.set(name('Resources'), context.obj({ Font, ...resources }));
  const parts = [body].flat().map(part => stream(part));
  page.node.set(name('Contents'), parts.length > 1 ? context.obj(parts) : parts[0]);
  after?.();
  return doc.save({ useObjectStreams: false });
}

/** All instructions of a page and of the forms it draws, without a mark around them. */
function unmarkedIn(doc, page) {
  const found = [];
  const visit = (bytes, resources) => {
    const drawings = resources?.lookup(name('XObject'));
    const formAt = drawing => {
      const form = drawings?.lookup(name(drawing));
      return form?.dict?.lookup(name('Subtype')) === name('Form') ? form : null;
    };
    const hasMarks = drawing => {
      const form = formAt(drawing);
      return Boolean(form && /\bB[DM]C\b/.test(latin(contentOf(form))));
    };
    for (const { start, end } of withoutMark(bytes, hasMarks)) {
      found.push(latin(bytes.subarray(start, end)));
    }
    for (const [key] of drawings?.entries() || []) {
      const drawing = key.decodeText();
      if (!hasMarks(drawing)) continue;
      const form = formAt(drawing);
      visit(contentOf(form), form.dict.lookup(name('Resources')));
    }
  };
  visit(pageContent(page), page.node.Resources());
  return found;
}

const DRAWN = {
  'painting without a path': () =>
    drawn(`${PROSE}f F f* B B* b b* S s h f 60 400 m S 60 400 m n ${RULE}`),
  'a mark within a path': () =>
    drawn(`${PROSE}60 400 m /P <</MCID 3>> BDC 90 400 l EMC 90 430 l h S`),
  'a text within a path': () => drawn(`${PROSE}60 480 m ${say('Words in a path', 400)}90 480 l S`),
  'a layer that ends within a path': () =>
    drawn('', ({ layer }) => ({
      resources: { Properties: { L: layer() } },
      body: `${PROSE}/OC /L BDC 60 480 m EMC 90 480 l S ${say('Words behind it', 400)}`
    })),
  'a layer that starts in one stream and ends in another': () =>
    drawn('', ({ layer }) => ({
      resources: { Properties: { L: layer() } },
      body: [`${PROSE}/OC /L BDC 60 480 m`, `90 480 l S ${say('Words', 400)}EMC`, RULE]
    })),
  'a hidden layer that is never closed': () =>
    drawn('', ({ doc, layer }) => {
      const own = layer();
      doc.catalog.set(name('OCProperties'), doc.context.obj({ OCGs: [own], D: { OFF: [own] } }));
      return {
        resources: { Properties: { L: own } },
        body: `${PROSE}/OC /L BDC ${say('Words of a hidden layer', 500)}${RULE}`
      };
    }),
  'marks that end too often or never': () =>
    drawn(`EMC ${PROSE}EMC ${RULE}/P <</MCID 0>> BDC ${say('Never closed', 400)}${RULE}`),
  'a form in a form, drawn twice': () =>
    drawn('', ({ form }) => {
      const inner = form(`${say('Inner words of the form', 500)}f ${RULE}`);
      const outer = form(`/I Do S ${say('Outer words of the form', 460)}`, {
        XObject: { I: inner }
      });
      return {
        resources: { XObject: { A: outer } },
        body: `${PROSE}/A Do q 1 0 0 1 0 -99 cm /A Do Q`
      };
    }),
  'an empty form, and one that is not there': () =>
    drawn('', ({ form }) => ({
      resources: { XObject: { A: form('') } },
      body: `${PROSE}/A Do /Gone Do ${RULE}`
    })),
  'a pattern, a shading and an empty shading': () =>
    drawn('', ({ stream }) => ({
      resources: {
        Pattern: {
          P: stream('0 0 3 3 re f', {
            PatternType: 1,
            PaintType: 1,
            TilingType: 1,
            BBox: [0, 0, 9, 9],
            XStep: 9,
            YStep: 9,
            Resources: {}
          })
        },
        Shading: {
          S: {
            ShadingType: 2,
            ColorSpace: 'DeviceGray',
            Coords: [0, 0, 100, 0],
            Function: { FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 }
          }
        }
      },
      body: `${PROSE}/Pattern cs /P scn 60 400 99 99 re f q 60 200 99 99 re W n /S sh Q /None sh`
    })),
  'a picture among the instructions': () =>
    drawn(
      `${PROSE}q 99 0 0 99 60 400 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \x90 EI Q ${say('Behind', 300)}`
    ),
  'broken instructions': () =>
    drawn(`${PROSE}foo 12 bar ] ) > ${RULE}f 5 5 m f () Tj [] TJ /F1 Tf 60 450 9 9 re W f sh Do`)
};

describe('nothing is drawn without a mark', () => {
  for (const [title, make] of Object.entries(DRAWN)) {
    it(title, async () => {
      const { bytes, report } = await repairPdf(await make());
      const doc = await PDFDocument.load(bytes);
      assert.deepEqual(unmarkedIn(doc, doc.getPage(0)), []);
      const reasons = report.needsPerson.flatMap(page => page.reasons);
      assert.ok(!reasons.includes('silent-text'), reasons.join());
    });
  }

  it('says so when nobody can tell what a drawing is', async () => {
    const bytes = await drawn('', ({ stream }) => ({
      resources: { XObject: { A: stream(say('Words', 400), { BBox: [0, 0, 595, 842] }) } },
      body: `${PROSE}/A Do`
    }));
    const { bytes: repaired, report } = await repairPdf(bytes);
    const doc = await PDFDocument.load(repaired);
    assert.deepEqual(unmarkedIn(doc, doc.getPage(0)), []);
    assert.ok(report.needsPerson[0].reasons.includes('silent-text'));
  });

  it('finds what stands outside of the marks, and closes the gaps', () => {
    const bytes = bytesOf(
      '/P <</MCID 0>> BDC (a) Tj EMC (b) Tj /OC /L BDC f EMC /Artifact BMC S EMC /F Do /M Do'
    );
    const gaps = withoutMark(bytes, drawing => drawing === 'M');
    const found = gaps.map(({ start, end, isText }) => [latin(bytes.subarray(start, end)), isText]);
    assert.deepEqual(found, [
      ['(b) Tj', true],
      ['f', false],
      ['/F Do', false]
    ]);
    const closed = closeGaps(bytes, gaps, isText =>
      isText ? '/P <</MCID 1>> BDC' : '/Artifact BMC'
    );
    assert.deepEqual(
      withoutMark(closed, drawing => drawing === 'M'),
      []
    );
  });

  it('reads the text behind a picture whose end stands right at its last byte', async () => {
    const bytes = await drawn(
      `${PROSE}q 99 0 0 99 60 400 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \x90EI Q ${say('Behind it', 300)}`
    );
    const { reading, report } = await repairPdf(bytes);
    assert.match(JSON.stringify(reading), /Behind it/);
    assert.equal(report.marks.missing, 0);
  });

  it('marks a page only once that stands in the file twice', async () => {
    const bytes = await drawn(PROSE, ({ doc, page }) => ({
      after: () => {
        doc.catalog.Pages().Kids().push(page.ref);
        doc.catalog.Pages().set(name('Count'), doc.context.obj(2));
      }
    }));
    const { report } = await repairPdf(bytes);
    assert.equal(report.marks.marked, 1);
  });

  it('gives no form the name of another one when a file is repaired again', async () => {
    const bytes = await drawn('', ({ form }) => ({
      resources: {
        XObject: {
          IHubTag1: form(say('Words without a mark', 500)),
          IHubTag2: form(`/P <</MCID 0>> BDC ${say('Words with a mark', 400)}EMC`)
        }
      },
      body: `${PROSE}/IHubTag2 Do /IHubTag1 Do`
    }));
    const { bytes: repaired } = await repairPdf(bytes);
    const page = (await PDFDocument.load(repaired)).getPage(0);
    const drawings = page.node.Resources().lookup(name('XObject'));
    const said = [...latin(pageContent(page)).matchAll(/\/(\w+) Do/g)].map(
      ([, own]) => /\((.*?)\)/.exec(latin(contentOf(drawings.lookup(name(own)))))[1]
    );
    assert.deepEqual(said, ['Words with a mark', 'Words without a mark']);
  });
});

describe('the limit for second looks', () => {
  const shapes = count => Array.from({ length: count }, () => ({ box: [0, 0, 10, 10] }));
  const answer = { lines: [] };

  it('leaves places with very many shapes alone', async () => {
    let asked = 0;
    const read = async () => ((asked += 1), answer);
    const limited = limitedReads(read, { mostShapes: 5 });
    assert.equal(await limited.read({ index: 0, shapes: shapes(5) }, 0, 1), answer);
    assert.equal(await limited.read({ index: 1, shapes: shapes(6) }, 0, 1), null);
    const above = { bottom: 20, top: 40 };
    assert.equal(await limited.read({ index: 2, shapes: shapes(6) }, 0, 1, above), answer);
    assert.equal(asked, 2);
    assert.deepEqual([...limited.skipped], [1]);
  });

  it('does not wait for a slow place, and asks no more when the time is up', async () => {
    const asked = [];
    const read = page => {
      asked.push(page.index);
      return new Promise(resolve => setTimeout(resolve, page.ms, answer));
    };
    const limited = limitedReads(read, { oneLook: 40, allLooks: 60 });
    assert.equal(await limited.read({ index: 0, ms: 300 }, 0, 3), null);
    assert.equal(await limited.read({ index: 0, ms: 0 }, 0, 3), null);
    assert.equal(await limited.read({ index: 1, ms: 300 }, 1, 3), null);
    assert.equal(await limited.read({ index: 2, ms: 0 }, 2, 3), null);
    assert.deepEqual(asked, [0, 1]);
    assert.deepEqual([...limited.skipped], [0, 1, 2]);
  });

  it('keeps a doubt about an old text layer that was not read any more', async () => {
    const pageBox = [0, 0, 595, 842];
    // White letters on a picture: nobody knows yet whether a person can see them.
    const text = { key: '0', isInvisible: false, color: [255, 255, 255], order: 1 };
    const characters = Array.from({ length: 400 }, (_, at) => ({
      code: 97 + (at % 26),
      box: [
        50 + (at % 50) * 8,
        700 - Math.floor(at / 50) * 14,
        57 + (at % 50) * 8,
        710 - Math.floor(at / 50) * 14
      ],
      text
    }));
    const page = {
      index: 0,
      rotation: 0,
      pageBox,
      characters,
      texts: [text],
      shapes: [{ isPicture: true, box: pageBox, key: 'i0', order: 0 }]
    };
    const doubts = async skipped =>
      (await checkOldLayers([page], async () => null, 1, skipped)).doubtful;
    assert.deepEqual(await doubts(new Set()), []);
    assert.deepEqual(await doubts(new Set([0])), [0]);
  });
});

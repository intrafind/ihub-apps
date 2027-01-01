// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Parts that few PDFs have: forms drawn very often, attachments, videos and forms of a viewer. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFStream,
  PDFString,
  StandardFonts
} from 'pdf-lib';
import { contentOf, pageContent } from '../services/documents/accessibility/engine/pdfObjects.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const name = text => PDFName.of(text);

/** A page with two lines; `change` adds to it and returns more instructions. */
async function paper(change) {
  const doc = await PDFDocument.create();
  const { context, catalog } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.node.setFontDictionary(name('F1'), font.ref);
  const show = (text, x, y) => `BT /F1 11 Tf ${x} ${y} Td (${text}) Tj ET\n`;
  const form = (content, entries = {}) =>
    context.register(
      context.stream(content, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 300, 20],
        StructParents: 7,
        ...entries
      })
    );
  const draw = forms => page.node.Resources().set(name('XObject'), context.obj(forms));
  const more = change({ doc, context, catalog, page, show, form, draw }) || '';
  const content =
    show('The city looks after many parks and playgrounds', 60, 750) +
    show('and it plants new trees along the streets.', 60, 736) +
    more;
  page.node.set(name('Contents'), context.register(context.stream(content)));
  return doc.save();
}

async function repaired(bytes) {
  const result = await repairPdf(bytes, {
    fileName: 'test.pdf',
    describeFigures: async figures => new Map(figures.map(({ id }) => [id, { alt: 'A park' }]))
  });
  if (!result.bytes) return result;
  const doc = await PDFDocument.load(result.bytes);
  const latin = new TextDecoder('latin1');
  /** The forms that are really drawn, each once, and how often. */
  const drawn = new Map();
  const visit = (bytes, resources) => {
    const names = [...latin.decode(bytes).matchAll(/\/(\w+) Do\b/g)].map(([, text]) => text);
    const counts = new Map();
    for (const text of names) counts.set(text, (counts.get(text) || 0) + 1);
    for (const [text, count] of counts) {
      const ref = resources.lookup(name('XObject')).get(name(text));
      const stream = doc.context.lookup(ref);
      const isKnown = drawn.has(stream);
      drawn.set(stream, (drawn.get(stream) || 0) + count);
      if (!isKnown) visit(contentOf(stream), stream.dict.lookup(name('Resources')) || resources);
    }
  };
  const [page] = doc.getPages();
  visit(pageContent(page), page.node.Resources());
  const forms = [...drawn].map(([stream, count]) => ({
    count,
    dict: stream.dict,
    marks: (latin.decode(contentOf(stream)).match(/\/MCID/g) || []).length
  }));
  return { ...result, doc, page, forms };
}

/** Every dictionary of a file, also those in others. */
function dictsOf(doc) {
  const found = new Set();
  const visit = value => {
    if (value instanceof PDFRef) return;
    const dict = value instanceof PDFStream ? value.dict : value;
    if (dict instanceof PDFArray) dict.asArray().forEach(visit);
    if (!(dict instanceof PDFDict) || found.has(dict)) return;
    found.add(dict);
    dict.values().forEach(visit);
  };
  for (const [, object] of doc.context.enumerateIndirectObjects()) visit(object);
  return [...found];
}

const textAt = (dict, key) => dict.lookup(name(key))?.decodeText?.() ?? null;
const SPOT = '0 0 1 rg 0 0 3 3 re f';

describe('forms that are drawn several times', () => {
  it('takes the place in the old structure from a form without marks', async () => {
    const { forms } = await repaired(
      await paper(({ form, draw }) => {
        draw({ X1: form(SPOT) });
        return 'q 1 0 0 1 60 300 cm /X1 Do 1 0 0 1 90 0 cm /X1 Do Q\n';
      })
    );
    assert.deepEqual(
      forms.map(({ count, dict }) => [count, dict.has(name('StructParents'))]),
      [[2, false]]
    );
  });

  it('leaves no old mark in a form that is drawn more often than forms are opened', async () => {
    const { forms, page } = await repaired(
      await paper(({ form, draw, show }) => {
        draw({
          X1: form('/Span <</MCID 0>> BDC 0 0 m n EMC'),
          X2: form(`/P <</MCID 0>> BDC ${show('Parks are open all day', 0, 5)} EMC`)
        });
        const many = '1 0 0 1 .01 .01 cm /X1 Do\n'.repeat(20_010);
        return `q ${many} Q q 1 0 0 1 60 300 cm /X2 Do Q\n`;
      })
    );
    assert.equal(
      forms.reduce((sum, { count }) => sum + count, 0),
      20_011
    );
    assert.ok(forms.every(({ marks }) => marks === 0));
    // The text in the last form stands in the structure all the same.
    const content = new TextDecoder('latin1').decode(pageContent(page));
    assert.match(content, /\/P <<\/MCID \d+>> BDC\s+\/\w+ Do\s+EMC/);
  });

  it('cleans forms that draw each other in a circle', async () => {
    const { forms } = await repaired(
      await paper(({ context, draw, form }) => {
        const inner = form(`/Span <</MCID 0>> BDC ${SPOT} EMC /X1 Do`);
        const resources = context.obj({ XObject: { X1: inner } });
        context.lookup(inner).dict.set(name('Resources'), resources);
        draw({ X1: inner });
        return 'q 1 0 0 1 60 300 cm /X1 Do Q\n';
      })
    );
    assert.ok(forms.length > 0);
    assert.ok(forms.every(({ marks }) => marks === 0));
  });

  it('takes out the place for a page of another file', async () => {
    const { forms } = await repaired(
      await paper(({ form, draw }) => {
        draw({ X1: form(SPOT, { Ref: { F: PDFString.of('other.pdf'), Page: 0 } }) });
        return 'q 1 0 0 1 60 300 cm /X1 Do Q\n';
      })
    );
    assert.deepEqual(
      forms.map(({ dict }) => dict.has(name('Ref'))),
      [false]
    );
  });
});

describe('attached files and videos', () => {
  const fileIn = (context, entries = {}) => {
    const stream = context.register(context.stream('hello', { Type: 'EmbeddedFile' }));
    return { Type: 'Filespec', EF: { F: stream }, ...entries };
  };

  it('names a file that stands inside another entry', async () => {
    const { doc } = await repaired(
      await paper(({ context, catalog }) => {
        const names = ['a', 'b'].map(text => PDFString.of(text));
        const files = [fileIn(context), fileIn(context, { DOS: PDFString.of('PLAN.TXT') })];
        const list = names.flatMap((key, at) => [key, files[at]]);
        catalog.set(name('Names'), context.obj({ EmbeddedFiles: { Names: list } }));
      })
    );
    const files = dictsOf(doc).filter(dict => dict.has(name('EF')));
    assert.deepEqual(
      files.map(dict => [textAt(dict, 'F'), textAt(dict, 'UF')]),
      [
        ['file', 'file'],
        ['PLAN.TXT', 'PLAN.TXT']
      ]
    );
  });

  /** What a repaired file says of its clips, in the order of the file. */
  const clipsOf = doc =>
    dictsOf(doc)
      .filter(dict => dict.lookup(name('S')) === name('MCD'))
      .map(dict => [
        textAt(dict, 'CT'),
        dict
          .lookup(name('Alt'))
          .asArray()
          .map(text => text.decodeText())
      ]);

  const withClip = (clip, entries = {}) =>
    paper(({ context, page }) => {
      const screen = context.obj({ Type: 'Annot', Subtype: 'Screen', Rect: [60, 300, 260, 400] });
      for (const [key, value] of Object.entries(entries)) screen.set(name(key), value);
      const media = { S: 'MCD', D: fileIn(context, { F: PDFString.of('tour.MP4') }), ...clip };
      screen.set(name('A'), context.obj({ S: 'Rendition', OP: 0, R: { S: 'MR', C: media } }));
      page.node.set(name('Annots'), context.obj([context.register(screen)]));
    });

  it('says what a video is, in the words of its place on the page', async () => {
    const { doc } = await repaired(
      await withClip({}, { Contents: PDFString.of('A tour of the park') })
    );
    assert.deepEqual(clipsOf(doc), [['video/mp4', ['', 'A tour of the park']]]);
  });

  it('keeps the words and the type a video has', async () => {
    const own = { CT: PDFString.of('video/own'), Alt: [PDFString.of('en'), PDFString.of('Ducks')] };
    const { doc } = await repaired(await withClip(own));
    assert.deepEqual(clipsOf(doc), [['video/own', ['en', 'Ducks']]]);
  });

  it('describes a clip that no annotation plays', async () => {
    const { doc } = await repaired(
      await paper(({ context, catalog }) => {
        const clip = { S: 'MCD', D: fileIn(context, { F: PDFString.of('song.xyz') }) };
        const list = [PDFString.of('a'), { S: 'MR', C: clip }];
        catalog.set(name('Names'), context.obj({ Renditions: { Names: list } }));
      })
    );
    const [[type, [language, words]]] = clipsOf(doc);
    assert.equal(type, 'application/octet-stream');
    assert.equal(language, '');
    assert.ok(words);
  });
});

describe('forms that a viewer draws itself', () => {
  const xfa =
    (text, split) =>
    ({ context, catalog }) => {
      const parts = split ? [text.slice(0, split), text.slice(split)] : [text];
      const refs = parts.map(part => context.register(context.stream(part)));
      const value = split ? refs.flatMap((ref, at) => [PDFString.of(`part${at}`), ref]) : refs[0];
      catalog.set(name('AcroForm'), context.obj({ Fields: [], XFA: value }));
    };
  const config = value => `<acrobat7><dynamicRender>${value}</dynamicRender></acrobat7>`;

  it('refuses a form whose pages are only a stand-in', async () => {
    for (const split of [0, 15]) {
      const { report } = await repaired(await paper(xfa(config('required'), split)));
      assert.equal(report.refused, 'dynamic-form');
    }
  });

  it('repairs a form whose pages are the real ones', async () => {
    const own = await repaired(await paper(xfa(config('forbidden'))));
    assert.equal(own.report.refused, null);
    const notNeeded = await repaired(
      await paper(({ context, catalog }) => {
        catalog.set(name('NeedsRendering'), context.obj(false));
      })
    );
    assert.equal(notNeeded.report.refused, null);
  });
});

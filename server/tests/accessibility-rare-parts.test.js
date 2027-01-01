// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Parts that few PDFs have: forms drawn several times, very often or in a circle. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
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

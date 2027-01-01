// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `styles_only` on an uploaded document with several sections: the sections of
 * the dropped body must not stay behind as empty pages.
 *
 * Run: node --test server/tests/docx-old-sections.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { buildDocx as rawDocx, p } from './helpers/docxFile.js';
import { renderDocx } from '../services/documents/docx/renderDocx.js';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PORTRAIT = '<w:pgSz w:w="11906" w:h="16838"/>';
const LANDSCAPE = '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>';
const sectionEnd = inner => `<w:p><w:pPr><w:sectPr>${inner}</w:sectPr></w:pPr></w:p>`;

/** Portrait, landscape, portrait; only the first section names the header. */
const threeSections = body =>
  rawDocx({
    body:
      body(
        sectionEnd(`<w:headerReference w:type="default" r:id="rIdH"/>${PORTRAIT}`),
        sectionEnd(LANDSCAPE)
      ) + `<w:sectPr>${PORTRAIT}</w:sectPr>`,
    rels: `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>`,
    contentTypes:
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
    parts: {
      'word/header1.xml': `<?xml version="1.0"?><w:hdr xmlns:w="${W}">${p('ACME letterhead')}</w:hdr>`
    }
  });

async function render(template, spec = {}) {
  const { buffer } = await renderDocx(
    { title: 'T', markdown: 'NEW TEXT', showTitle: false, templateMode: 'styles_only', ...spec },
    { wordTemplate: template }
  );
  const zip = await JSZip.loadAsync(buffer);
  return { zip, xml: await zip.file('word/document.xml').async('string') };
}

describe('styles_only and the sections of the old body', () => {
  it('leaves one section, so no empty page comes before the content', async () => {
    const { xml } = await render(
      await threeSections((one, two) => p('old 1') + one + p('old 2') + two + p('old 3'))
    );
    assert.equal(xml.match(/<w:sectPr/g).length, 1);
    assert.ok(xml.includes('NEW TEXT') && !xml.includes('old '));
  });

  it('keeps a header that only a dropped section named', async () => {
    const { zip, xml } = await render(await threeSections((one, two) => p('old') + one + two));
    assert.match(xml, /<w:sectPr[^>]*><w:headerReference[^>]*r:id="rIdH"/);
    assert.match(await zip.file('word/header1.xml').async('string'), /ACME letterhead/);
  });

  it('keeps the section break after a table of contents that stays', async () => {
    const { xml } = await render(
      await threeSections((one, two) => p('{{toc}}') + one + p('old') + two),
      { toc: true }
    );
    assert.equal(xml.match(/<w:sectPr/g).length, 2);
  });

  it('keeps the sections of a template without text, such as a cover drawn in a header', async () => {
    const template = await threeSections((one, two) => one + two);
    const { xml } = await render(template, { templateMode: undefined });
    assert.equal(xml.match(/<w:sectPr/g).length, 3);
    assert.equal((await render(template)).xml.match(/<w:sectPr/g).length, 1);
  });
});

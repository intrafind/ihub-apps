// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A Word document the user uploaded: moved into the company template
 * (`restyle_docx`) and changed in the file itself (`edit_docx` with `fileId`).
 *
 * Run: node --test server/tests/restyle-docx.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-restyle-docx-'));
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { default: configCache } = await import('../configCache.js');
const { getChatFileRepository } = await import('../services/chatFiles/ChatFileRepository.js');
const { heldGeneratedFile } = await import('../services/documents/generatedFiles.js');
const { renderDocxEdit, renderDocxRestyle } =
  await import('../services/documents/docx/renderDocx.js');
const { runCreateDocx, runEditDocx, runRestyleDocx } =
  await import('../services/documents/docx/docxTools.js');
const { readSource } = await import('../services/documents/editableSource.js');
const { DOCX_MIME, buildDocx: rawDocx } = await import('./helpers/docxFile.js');

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A paragraph formatted by hand. */
const hand = (text, { size = 18, bold = false, color = '1F2937', ppr = '', italic = false } = {}) =>
  `<w:p><w:pPr>${ppr}<w:spacing w:after="60"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Verdana" w:hAnsi="Verdana"/>` +
  `${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (width, fill, inner) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:shd w:fill="${fill}"/></w:tcPr>${inner}</w:tc>`;
const row = (fills, texts) =>
  `<w:tr>${cell(2000, fills[0], hand(texts[0], { color: fills[0] === '1B365D' ? 'C5D6EA' : '1F2937' }))}${cell(8000, fills[1], hand(texts[1]))}</w:tr>`;
const BLUE = { bold: true, color: '1B365D' };
const PAGE = '<w:pgMar w:left="953" w:right="953" w:top="1000" w:bottom="900"/>';
const PORTRAIT = `<w:pgSz w:w="11906" w:h="16838"/>${PAGE}`;
const LANDSCAPE = `<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>${PAGE}`;
const LONG = 'This is the running text of the policy, long enough to be told from a heading.';

/** A policy without a single Word style, like the one that led to this tool. */
const policy = (extra = {}) =>
  rawDocx({
    body:
      hand('Policy on AI', { ...BLUE, size: 41 }) +
      hand('Rules for everybody', { size: 20, italic: true }) +
      hand('§ 1 Scope', { ...BLUE, size: 26 }) +
      hand(LONG) +
      hand('1.1 Roles', { ...BLUE, size: 20, ppr: '<w:keepNext/>' }) +
      hand('▪  First point') +
      hand('▪  Second point') +
      `<w:tbl><w:tblPr><w:tblW w:w="10000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="8000"/></w:tblGrid>` +
      row(['1B365D', '1B365D'], ['Class', 'Rule']) +
      row(['EAF2FA', 'FBEAEA'], ['secret', 'forbidden*']) +
      row(['EAF2FA', 'E7F4EC'], ['open', 'allowed']) +
      '</w:tbl>' +
      `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH"/>${PORTRAIT}</w:sectPr></w:pPr></w:p>` +
      hand('§ 2 Matrix', { ...BLUE, size: 26 }) +
      `<w:p><w:r><w:t>See</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>` +
      `<w:p><w:pPr><w:sectPr>${LANDSCAPE}</w:sectPr></w:pPr></w:p>` +
      hand('§ 3 End', { ...BLUE, size: 26 }) +
      `<w:p><w:ins w:id="1" w:author="a"><w:r><w:t>kept</w:t></w:r></w:ins><w:del w:id="2" w:author="a"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>` +
      `<w:sectPr>${PORTRAIT}</w:sectPr>`,
    rels:
      `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rIdF" Type="${R}/footnotes" Target="footnotes.xml"/>`,
    contentTypes:
      `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
      `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>`,
    parts: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}">${hand('Version 1.11 internal')}</w:hdr>`,
      'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:id="2"><w:p><w:r><w:t>The note</w:t></w:r></w:p></w:footnote></w:footnotes>`
    },
    ...extra
  });

/** The company template: a cover, the content, its own header and heading style. */
const company = (body = '<w:p><w:r><w:t>{{title}} | {{subtitle}}</w:t></w:r></w:p>') =>
  rawDocx({
    body: `${body}<w:p><w:r><w:t>{{content}}</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdH"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="1453" w:right="1453" w:top="1400" w:bottom="1300"/><w:titlePg/></w:sectPr>`,
    styles:
      '<w:style w:type="paragraph" w:default="1" w:styleId="Std"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="U1"><w:name w:val="heading 1"/><w:rPr><w:color w:val="AB0D19"/></w:rPr></w:style>',
    rels: `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>`,
    contentTypes: `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>`,
    parts: { 'word/header1.xml': `<w:hdr xmlns:w="${W}">${hand('ACME')}</w:hdr>` }
  });

async function open(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const read = async name => zip.file(name)?.async('string');
  const xml = await read('word/document.xml');
  /** The XML of the paragraph that holds a text. */
  const paragraph = text =>
    xml.match(/<w:p>.*?<\/w:p>|<w:p [^>]*>.*?<\/w:p>/gs).find(part => part.includes(text));
  return { zip, xml, read, paragraph };
}

const COLORS = { primary: '#AB0D19', accent: '#58585A' };

describe('renderDocxRestyle', () => {
  let doc;
  let result;
  before(async () => {
    result = await renderDocxRestyle(
      { title: 'file name', colors: COLORS },
      { document: await policy(), wordTemplate: await company() }
    );
    doc = await open(result.buffer);
  });

  it('puts the title and the line under it on the cover, once', () => {
    assert.match(doc.xml, /Policy on AI \| Rules for everybody/);
    assert.equal(doc.xml.match(/Policy on AI/g).length, 1);
  });

  it("turns bold lines into headings in the template's style", () => {
    assert.match(doc.paragraph('§ 1 Scope'), /<w:pStyle w:val="U1"\/>/);
    assert.doesNotMatch(doc.paragraph('§ 1 Scope'), /1B365D|Verdana|<w:sz /);
    assert.match(doc.paragraph('1.1 Roles'), /<w:pStyle w:val="Heading2"\/>/);
    // The number is typed: no second one from the template.
    assert.match(doc.paragraph('§ 1 Scope'), /<w:numId w:val="0"\/>/);
    assert.equal(result.meta.headings, 4);
  });

  it('makes a Word list of typed bullets', async () => {
    assert.match(doc.paragraph('First point'), /<w:numPr>/);
    assert.doesNotMatch(doc.xml, /▪/);
    assert.match(await doc.read('word/numbering.xml'), /w:numFmt w:val="bullet"/);
  });

  it('gives the main colour the company colour and keeps colours that mean something', () => {
    assert.doesNotMatch(doc.xml, /1B365D|EAF2FA|Verdana/);
    assert.equal(doc.xml.match(/w:fill="AB0D19"/g).length, 2);
    assert.match(doc.xml, /w:fill="FBEAEA"/);
    assert.match(doc.xml, /w:fill="E7F4EC"/);
    assert.match(doc.paragraph('Class'), /w:color w:val="FFFFFF"/);
  });

  it('fits tables to the page with the same proportions and repeats their header', () => {
    assert.match(doc.xml, /<w:gridCol w:w="1800"\/><w:gridCol w:w="7200"\/>/);
    assert.match(doc.xml, /<w:tblHeader\/>/);
  });

  it("keeps the landscape page, on the template's margins and header", async () => {
    const sections = doc.xml.match(/<w:sectPr.*?<\/w:sectPr>/gs);
    assert.deepEqual(
      sections.map(section => /w:orient="landscape"/.test(section)),
      [false, true, false]
    );
    assert.ok(sections.every(section => /w:left="1453"/.test(section)));
    assert.ok(sections.every(section => /<w:headerReference/.test(section)));
    // Only the first section starts with the cover.
    assert.deepEqual(
      sections.map(section => /titlePg/.test(section)),
      [true, false, false]
    );
    assert.match(await doc.read('word/header1.xml'), /ACME/);
  });

  it('carries footnotes, accepts tracked changes and names what was replaced', async () => {
    assert.match(await doc.read('word/footnotes.xml'), /The note/);
    assert.match(await doc.read('[Content_Types].xml'), /footnotes\+xml/);
    assert.match(doc.xml, /kept/);
    assert.doesNotMatch(doc.xml, /gone|<w:ins /);
    const warnings = result.warnings.join('\n');
    assert.match(warnings, /Version 1\.11 internal/);
    assert.match(warnings, /tracked changes/);
    assert.match(warnings, /no Word headings/);
  });

  it('keeps real headings and does not guess others', async () => {
    const { buffer, meta } = await renderDocxRestyle(
      { title: 'x', colors: COLORS },
      {
        document: await rawDocx({
          styles: '<w:style w:type="paragraph" w:styleId="H"><w:name w:val="heading 1"/></w:style>',
          body: `<w:p><w:pPr><w:pStyle w:val="H"/></w:pPr><w:r><w:t>Real</w:t></w:r></w:p>${hand('Big bold line', { bold: true, size: 40 })}${hand(LONG)}`
        }),
        wordTemplate: await company()
      }
    );
    assert.equal(meta.headings, 1);
    assert.doesNotMatch((await open(buffer)).paragraph('Big bold line'), /pStyle/);
  });

  it('does not add a second table of contents, nor an empty page for it', async () => {
    const pageBreak = '<w:r><w:br w:type="page"/></w:r>';
    const wordTemplate = await company(
      `<w:p><w:r><w:t>{{title}}</w:t></w:r>${pageBreak}</w:p><w:p><w:r><w:t>{{toc}}</w:t></w:r>${pageBreak}</w:p>`
    );
    const body = first =>
      hand(first, { ...BLUE, size: 26 }) + hand(LONG) + hand('§ 1 A', { ...BLUE, size: 26 });
    const restyle = async first =>
      (
        await open(
          (
            await renderDocxRestyle(
              { title: 'x', colors: COLORS },
              { document: await rawDocx({ body: body(first) }), wordTemplate }
            )
          ).buffer
        )
      ).xml;
    const typed = await restyle('Inhaltsverzeichnis');
    assert.doesNotMatch(typed, /TOC \\o/);
    assert.equal(typed.match(/w:type="page"/g).length, 1);
    assert.match(await restyle('Summary'), /TOC \\o/);
  });

  it('breaks pages at chapters, around the contents, and keeps short sections whole', async () => {
    const chapter = text => hand(text, { ...BLUE, size: 26 });
    const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    const body =
      chapter('Summary') +
      hand(LONG) +
      chapter('Inhaltsverzeichnis') +
      hand('§ 1 One') +
      chapter('Overview') +
      hand(LONG) +
      pageBreak +
      chapter('§ 1 One') +
      hand(LONG) +
      hand('1.1 Short', { ...BLUE, size: 20 }) +
      hand('SHORT-FIRST') +
      hand('SHORT-LAST') +
      hand('1.2 Long', { ...BLUE, size: 20 }) +
      hand('LONG-FIRST') +
      hand(LONG).repeat(80) +
      pageBreak +
      chapter('§ 2 Two') +
      hand(LONG) +
      pageBreak +
      chapter('§ 3 Three') +
      hand(LONG) +
      chapter('§ 4 Four') +
      hand(LONG);
    const { buffer } = await renderDocxRestyle(
      { title: 'x', colors: COLORS },
      { document: await rawDocx({ body }), wordTemplate: await company() }
    );
    const { paragraph, xml } = await open(buffer);
    const heading = text =>
      xml.match(/<w:p>.*?<\/w:p>/gs).find(p => p.includes(`>${text}<`) && /pStyle/.test(p));
    for (const text of ['Inhaltsverzeichnis', 'Overview', '§ 4 Four']) {
      assert.match(heading(text), /<w:pageBreakBefore\/>/, text);
    }
    // Already on a new page: a second break would leave an empty one.
    for (const text of ['§ 2 Two', '§ 3 Three']) {
      assert.doesNotMatch(heading(text), /pageBreakBefore/, text);
    }
    assert.match(paragraph('SHORT-FIRST'), /<w:keepNext\/><w:keepLines\/>/);
    assert.doesNotMatch(paragraph('SHORT-LAST'), /keepNext/);
    assert.doesNotMatch(paragraph('LONG-FIRST'), /keepNext/);
  });

  it('takes deleted text and its author out of footnotes too', async () => {
    const document = await policy({
      parts: {
        'word/header1.xml': `<w:hdr xmlns:w="${W}"/>`,
        'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:id="2"><w:p><w:r><w:t>The note</w:t></w:r><w:del w:id="9" w:author="Reviewer Name"><w:r><w:delText>SECRET</w:delText></w:r></w:del></w:p></w:footnote></w:footnotes>`
      }
    });
    const { buffer } = await renderDocxRestyle(
      { title: 'x', colors: COLORS },
      { document, wordTemplate: await company() }
    );
    const { zip, read } = await open(buffer);
    assert.match(await read('word/footnotes.xml'), /The note/);
    for (const name of Object.keys(zip.files)) {
      assert.doesNotMatch((await read(name)) || '', /SECRET|Reviewer Name/, name);
    }
  });

  it('copies a part once, however many relationships lead to it', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => i);
    const restyle = async (type, target) => {
      const document = await rawDocx({
        body: ids.map(i => `<w:p><w:r><w:object r:id="rIdX${i}"/></w:r></w:p>`).join(''),
        rels: ids
          .map(i => `<Relationship Id="rIdX${i}" Type="${R}/${type}" Target="${target}"/>`)
          .join(''),
        parts: { [`word/${target}`]: 'x'.repeat(1000) }
      });
      const { buffer } = await renderDocxRestyle(
        { title: 'x', colors: COLORS },
        { document, wordTemplate: await company() }
      );
      return Object.keys((await open(buffer)).zip.files).filter(name => /ihub-/.test(name));
    };
    assert.equal((await restyle('image', 'media/a.png')).length, 1);
    assert.equal((await restyle('oleObject', 'embeddings/a.bin')).length, 1);
  });

  // Findings of the review of real Word files' structures.
  const field = (instruction, inner) =>
    `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${inner}</w:t></w:r></w:p>` +
    '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
  const HEADING = '<w:style w:type="paragraph" w:styleId="H"><w:name w:val="heading 1"/></w:style>';
  const real = text =>
    `<w:p><w:pPr><w:pStyle w:val="H"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const restyled = async (spec, template) =>
    open(
      (
        await renderDocxRestyle(
          { title: 'x', colors: COLORS },
          {
            document: await rawDocx({ styles: HEADING, ...spec }),
            wordTemplate: template || (await company())
          }
        )
      ).buffer
    );

  it('replaces the table of contents with its heading, and keeps a table of figures', async () => {
    const { xml } = await restyled(
      {
        body:
          real('Contents') +
          field('TOC \\o "1-3" \\h', 'One3') +
          real('One') +
          hand(LONG) +
          real('Figures') +
          field('TOC \\h \\z \\c "Figure"', 'Figure 1 Plan7')
      },
      await company('<w:p><w:r><w:t>{{toc}}</w:t></w:r></w:p>')
    );
    assert.doesNotMatch(xml, /One3/);
    assert.match(xml, /Figure 1 Plan7/);
    assert.equal(xml.match(/TOC \\o/g).length, 1);
    assert.equal(xml.match(/>Contents</g).length, 1);
  });

  it('leaves no copy of the old headers, and numbers pages on across sections', async () => {
    const template = await JSZip.loadAsync(await company());
    const main = await template.file('word/document.xml').async('string');
    template.file(
      'word/document.xml',
      main.replace('<w:titlePg/>', '<w:pgNumType w:fmt="decimal" w:start="1"/><w:titlePg/>')
    );
    const { buffer } = await renderDocxRestyle(
      { title: 'x', colors: COLORS },
      {
        document: await policy(),
        wordTemplate: await template.generateAsync({ type: 'nodebuffer' })
      }
    );
    const { zip, read, xml } = await open(buffer);
    for (const name of Object.keys(zip.files)) {
      assert.doesNotMatch((await read(name)) || '', /Version 1\.11 internal/, name);
    }
    assert.deepEqual(
      xml.match(/<w:sectPr.*?<\/w:sectPr>/gs).map(section => /w:start="1"/.test(section)),
      [true, false, false]
    );
    assert.equal(xml.match(/<w:pgNumType w:fmt="decimal"/g).length, 3);
  });

  it('accepts deleted paragraphs, rows and cells whole', async () => {
    const by = 'w:id="1" w:author="Reviewer Name"';
    const gone = text => `<w:del ${by}><w:r><w:delText>${text}</w:delText></w:r></w:del>`;
    const mark = `<w:pPr><w:rPr><w:del ${by}/></w:rPr></w:pPr>`;
    const tc = (text, props = '') => `<w:tc><w:tcPr>${props}</w:tcPr>${hand(text)}</w:tc>`;
    const { xml } = await restyled({
      body:
        real('One') +
        `<w:p>${mark}${gone('X1')}</w:p>` +
        `<w:p>${mark}<w:r><w:t>Joined </w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>text</w:t></w:r></w:p>` +
        `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:tblGridChange w:id="3"/></w:tblGrid>` +
        `<w:tr>${tc('KEPT')}${tc('X2', `<w:cellDel ${by}/>`)}</w:tr>` +
        `<w:tr><w:trPr><w:del ${by}/></w:trPr>${tc('X3')}</w:tr></w:tbl>` +
        `<w:tbl><w:tblPr/><w:tr><w:trPr><w:del ${by}/></w:trPr>${tc('X4')}</w:tr></w:tbl>` +
        hand(LONG)
    });
    assert.doesNotMatch(xml, /X\d|Reviewer Name|Change|cellDel/);
    assert.match(xml, /KEPT/);
    assert.equal(xml.match(/<w:tr>/g).length, 1);
    assert.equal(xml.match(/<w:tbl>/g).length, 1);
    const content = xml.slice(xml.indexOf('>One<'), xml.indexOf('<w:tbl>'));
    assert.match(content, /^>One<\/w:t><\/w:r><\/w:p><w:p>.*Joined .*text<\/w:t><\/w:r><\/w:p>$/s);
    assert.equal(content.match(/<w:p>/g).length, 1);
  });

  it('writes a size for a heading of any level', async () => {
    const { read } = await restyled({
      body: `<w:p><w:pPr><w:outlineLvl w:val="5"/></w:pPr><w:r><w:t>Deep</w:t></w:r></w:p>${hand(LONG)}`
    });
    assert.match(await read('word/styles.xml'), /heading 6/);
    assert.doesNotMatch(await read('word/styles.xml'), /undefined/);
  });

  it('scales a group of shapes once, by its own size', async () => {
    const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const ext = '<a:ext cx="12000000" cy="6000000"/>';
    const { xml } = await restyled({
      body:
        real('One') +
        `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="12000000" cy="6000000"/>` +
        `<a:graphic xmlns:a="${A}"><a:graphicData uri="g"><wpg:wgp xmlns:wpg="urn:wpg"><wpg:grpSpPr><a:xfrm>${ext}<a:chExt cx="12000000" cy="6000000"/></a:xfrm></wpg:grpSpPr>` +
        `<wps:wsp xmlns:wps="urn:wps"><wps:spPr><a:xfrm><a:off x="1" y="1"/><a:ext cx="4000000" cy="2000000"/></a:xfrm></wps:spPr></wps:wsp></wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    });
    assert.equal(xml.match(/cx="12000000"/g).length, 1);
    assert.match(xml, /<a:chExt cx="12000000"/);
    assert.match(xml, /<a:ext cx="4000000" cy="2000000"/);
  });

  it('carries the pictures and lists of footnotes', async () => {
    const { read, zip } = await restyled({
      body: `${real('One')}<w:p><w:r><w:footnoteReference w:id="2"/></w:r></w:p>`,
      numbering:
        '<w:abstractNum w:abstractNumId="0"/><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
      rels: `<Relationship Id="rIdF" Type="${R}/footnotes" Target="footnotes.xml"/>`,
      parts: {
        'word/footnotes.xml': `<w:footnotes xmlns:w="${W}" xmlns:r="${R}"><w:footnote w:id="2"><w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:object r:id="rId7"/></w:r></w:p></w:footnote></w:footnotes>`,
        'word/_rels/footnotes.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="${R}/image" Target="media/note.png"/></Relationships>`,
        'word/media/note.png': 'x'
      }
    });
    const notes = await read('word/footnotes.xml');
    const id = /<w:object [^>]*r:id="([^"]+)"/.exec(notes)[1];
    const target = new RegExp(
      `Id="${id}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${id}"`
    ).exec(await read('word/_rels/footnotes.xml.rels'));
    assert.ok(zip.file(`word/${target[1] || target[2]}`));
    const numId = /<w:numId w:val="(\d+)"/.exec(notes)[1];
    assert.match(await read('word/numbering.xml'), new RegExp(`<w:num w:numId="${numId}"`));
  });

  /** Restyle a body into the company template. */
  const restyle = async (body, { template, ...extra } = {}) =>
    open(
      (
        await renderDocxRestyle(
          { title: 'x', colors: COLORS },
          { document: await rawDocx({ body, ...extra }), wordTemplate: await company(template) }
        )
      ).buffer
    );
  const heading = (text, ppr = '') =>
    `<w:p><w:pPr>${ppr}<w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

  it('gives typed contents their own page after a preface', async () => {
    const { paragraph } = await restyle(
      hand(LONG) + heading('Contents') + hand('Scope ... 2') + heading('Scope') + hand(LONG)
    );
    assert.match(paragraph('Contents'), /<w:pageBreakBefore\/>/);
  });

  it('keeps the colour of an empty status cell, and colours a bar beside a text', async () => {
    const table = rows => `<w:tbl><w:tblPr/>${rows}</w:tbl>`;
    const { xml } = await restyle(
      heading('Scope') +
        table(row(['1B365D', '1B365D'], ['Class', 'Rule']) + row(['FF0000', 'FFFFFF'], ['', 'a'])) +
        hand(LONG) +
        table(row(['00AA00', 'FFFFFF'], ['', 'A note']))
    );
    assert.match(xml, /w:fill="FF0000"/);
    assert.doesNotMatch(xml, /w:fill="00AA00"/);
  });

  it('keeps the automatic number of a heading', async () => {
    const { paragraph, read } = await restyle(
      heading('Scope', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr>') +
        heading('2. Typed') +
        hand(LONG),
      {
        rels: `<Relationship Id="rIdN" Type="${R}/numbering" Target="numbering.xml"/>`,
        contentTypes: `<Override PartName="/word/numbering.xml" ContentType="${WML}.numbering+xml"/>`,
        parts: {
          'word/numbering.xml': `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="3"/></w:num></w:numbering>`
        }
      }
    );
    const id = /<w:numId w:val="(\d+)"/.exec(paragraph('Scope'))?.[1];
    assert.ok(Number(id) > 0, paragraph('Scope'));
    assert.match(await read('word/numbering.xml'), new RegExp(`<w:num w:numId="${id}"`));
    assert.match(paragraph('2. Typed'), /<w:numId w:val="0"\/>/);
  });

  it('moves only the wording of the title to the cover', async () => {
    const title = inner =>
      `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>My title</w:t></w:r>${inner}</w:p>`;
    const styles =
      '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>';
    const { xml, read } = await restyle(
      title('<w:r><w:footnoteReference w:id="2"/></w:r>') + heading('Scope') + hand(LONG),
      {
        styles,
        rels: `<Relationship Id="rIdF" Type="${R}/footnotes" Target="footnotes.xml"/>`,
        contentTypes: `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>`,
        parts: {
          'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:id="2"><w:p><w:r><w:t>The note</w:t></w:r></w:p></w:footnote></w:footnotes>`
        }
      }
    );
    assert.equal(xml.match(/My title/g).length, 1);
    assert.match(xml, /<w:footnoteReference /);
    assert.match(await read('word/footnotes.xml'), /The note/);
    // A section break counts only when something stands before the title.
    const section = `<w:p><w:pPr><w:pStyle w:val="Title"/><w:sectPr>${LANDSCAPE}</w:sectPr></w:pPr><w:r><w:t>My title</w:t></w:r></w:p>`;
    const rest = heading('Scope') + hand(LONG) + `<w:sectPr>${PORTRAIT}</w:sectPr>`;
    assert.doesNotMatch((await restyle(section + rest, { styles })).xml, /landscape/);
    assert.match((await restyle(hand('Preface') + section + rest, { styles })).xml, /landscape/);
  });

  it('keeps the break of an empty {{toc}} when text follows the break before it', async () => {
    const pageBreak = '<w:r><w:br w:type="page"/></w:r>';
    const breaks = async after => {
      const template = `<w:p><w:r><w:t>{{title}}</w:t></w:r>${pageBreak}${after}</w:p><w:p><w:r><w:t>{{toc}}</w:t></w:r>${pageBreak}</w:p>`;
      const { xml } = await restyle(heading('Contents') + hand('Scope 2') + hand(LONG), {
        template
      });
      return xml.match(/w:type="page"/g).length;
    };
    assert.equal(await breaks(''), 1);
    assert.equal(await breaks('<w:r><w:t>Introduction</w:t></w:r>'), 2);
  });

  it('keeps a document landscape that is landscape as a whole', async () => {
    const { xml } = await restyle(
      heading('Scope') + hand(LONG) + `<w:sectPr>${LANDSCAPE}</w:sectPr>`
    );
    assert.match(xml, /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/);
  });

  it("uses iHub's own design without a Word template", async () => {
    const { buffer } = await renderDocxRestyle(
      { title: 'x', colors: COLORS },
      { document: await policy() }
    );
    assert.match((await open(buffer)).paragraph('Policy on AI'), /<w:pStyle w:val="Title"\/>/);
  });
});

describe('renderDocxEdit', () => {
  const edit = async spec =>
    open((await renderDocxEdit(spec, { document: await policy() })).buffer);

  it('replaces text across runs and keeps its formatting and everything else', async () => {
    const before = await open(await policy());
    const { xml, paragraph } = await edit({
      edits: [{ oldText: '**§ 2  Matrix**', newText: '**§ 2 Overview**' }]
    });
    assert.match(paragraph('§ 2 Overview'), /<w:b\/><w:color w:val="1B365D"\/><w:sz w:val="26"\/>/);
    const bodyOf = text => text.slice(text.indexOf('<w:body>'), text.indexOf('</w:body>'));
    assert.equal(
      bodyOf(xml).replace(
        /<w:t xml:space="preserve">§ 2 Overview/,
        '<w:t xml:space="preserve">§ 2 Matrix'
      ),
      bodyOf(before.xml)
    );
  });

  it('takes an asterisk of the text itself literally', async () => {
    const { xml } = await edit({ edits: [{ oldText: 'forbidden*', newText: 'not allowed*' }] });
    assert.match(xml, /not allowed\*/);
  });

  it('changes headers too, and removes an emptied paragraph', async () => {
    const { xml, read } = await edit({
      edits: [
        { oldText: 'Version 1.11', newText: 'Version 1.12' },
        { oldText: LONG, newText: '' }
      ]
    });
    assert.match(await read('word/header1.xml'), /Version 1\.12 internal/);
    assert.doesNotMatch(xml, /running text/);
  });

  it('adds a new page at the end that looks like the rest', async () => {
    const { xml, paragraph } = await edit({
      insert: [{ markdown: '# Annex\n\nNew **bold** text.', newPage: true }]
    });
    assert.ok(xml.indexOf('w:type="page"') > xml.indexOf('§ 3 End'));
    assert.ok(xml.indexOf('Annex') > xml.indexOf('w:type="page"'));
    assert.match(paragraph('Annex'), /Verdana.*1B365D.*<w:sz w:val="26"\/>/s);
    assert.match(paragraph('New '), /Verdana.*<w:sz w:val="18"\/>/s);
    assert.match(paragraph('New '), /<w:b\/>/);
  });

  it('adds content next to a paragraph, after the whole table for a cell', async () => {
    const { xml } = await edit({
      insert: [
        { after: '## 1.1 Roles', markdown: 'AFTER-HEADING' },
        { after: 'secret', markdown: 'AFTER-TABLE' }
      ]
    });
    assert.ok(xml.indexOf('1.1 Roles') < xml.indexOf('AFTER-HEADING'));
    assert.ok(xml.indexOf('AFTER-HEADING') < xml.indexOf('First point'));
    assert.ok(xml.indexOf('</w:tbl>') < xml.indexOf('AFTER-TABLE'));
  });

  it('changes a heading that a table of contents repeats, and says that the table is old', async () => {
    const run = inner => `<w:r>${inner}</w:r>`;
    const char = type => run(`<w:fldChar w:fldCharType="${type}"/>`);
    const change = async (contents, oldText) => {
      const document = await rawDocx({
        body: contents + hand('Introduction', { ...BLUE, size: 26 }) + hand(LONG)
      });
      const spec = { edits: [{ oldText, newText: 'Overview' }] };
      const result = await renderDocxEdit(spec, { document });
      return { ...result, xml: (await open(result.buffer)).xml };
    };
    const generated = `<w:p>${char('begin')}${run('<w:instrText>TOC \\o "1-3"</w:instrText>')}${char('separate')}${run('<w:t>Introduction</w:t>')}${run('<w:tab/><w:t>3</w:t>')}${char('end')}</w:p>`;
    for (const oldText of ['Introduction', 'Intro']) {
      const { xml, warnings } = await change(generated, oldText);
      assert.equal(xml.match(/Introduction/g).length, 1);
      assert.match(xml, /Overview/);
      assert.match(warnings.join(), /table of contents/);
    }
    const typed = await change(hand('Introduction ..... 3'), 'Introduction');
    assert.match(typed.xml, /Introduction \.{5} 3/);
    assert.match(typed.xml, />Overview</);
    assert.match(typed.warnings.join(), /other places/);
  });

  it('changes a text box in both copies Word keeps of it', async () => {
    const box = text => `<w:txbxContent>${hand(text)}</w:txbxContent>`;
    const both = text =>
      `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps">${box(text)}</mc:Choice><mc:Fallback>${box(text)}</mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    const document = await rawDocx({ body: both('Cover 2025') + both('Side note') + hand(LONG) });
    const spec = {
      edits: [{ oldText: '2025', newText: '2026' }],
      insert: [{ after: 'Side note', markdown: 'AFTER-BOX' }]
    };
    const { xml } = await open((await renderDocxEdit(spec, { document })).buffer);
    assert.equal(xml.match(/Cover 2026/g).length, 2);
    assert.doesNotMatch(xml, /2025/);
    assert.ok(xml.indexOf('AFTER-BOX') > xml.lastIndexOf('Side note'));
  });

  it('leaves placeholders of the document alone', async () => {
    const document = await rawDocx({ body: hand('Fill {{content}} and {{page}} later') });
    const { buffer } = await renderDocxEdit({ insert: [{ markdown: 'More' }] }, { document });
    assert.match((await open(buffer)).xml, /Fill \{\{content\}\} and \{\{page\}\} later/);
  });

  it('finds text across a tab, and keeps a tab of the new text', async () => {
    const tabbed = `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="900"/></w:tabs></w:pPr><w:r><w:t>First</w:t><w:tab/><w:t>Name</w:t></w:r></w:p>`;
    const change = async (oldText, newText) => {
      const document = await rawDocx({ body: tabbed + hand(LONG) });
      const { buffer } = await renderDocxEdit({ edits: [{ oldText, newText }] }, { document });
      return (await open(buffer)).xml.replace(/ xml:space="preserve"/g, '');
    };
    assert.match(await change('First\tName', 'Given name'), /<w:t>Given name<\/w:t><w:t\/>/);
    assert.match(
      await change('First Name', 'Last\tName'),
      /<w:t>Last<\/w:t><w:tab\/><w:t>Name<\/w:t>/
    );
    assert.match(await change('Name', 'Names'), /<w:t>First<\/w:t><w:tab\/><w:t>Names</);
  });

  it('refuses a text that is a whole paragraph and stands elsewhere, too', async () => {
    const document = await rawDocx({ body: hand('Approved') + hand(LONG) + hand('Not Approved') });
    await assert.rejects(
      renderDocxEdit({ edits: [{ oldText: 'Approved', newText: 'x' }] }, { document }),
      /occurs 2 times/
    );
  });

  it('gives every inserted picture an id of its own', async () => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const insert = [{ markdown: `![a](${png})` }, { markdown: `![b](${png})` }];
    const { xml } = await edit({ insert });
    const ids = [...xml.matchAll(/<wp:docPr [^>]*?\bid="(\d+)"/g)].map(match => match[1]);
    assert.equal(ids.length, 2);
    assert.equal(new Set(ids).size, 2);
  });

  it('refuses text that is missing, ambiguous or spans paragraphs', async () => {
    const refused = (spec, message) => assert.rejects(edit(spec), message);
    await refused({ edits: [{ oldText: 'nowhere', newText: 'x' }] }, /does not occur/);
    await refused({ edits: [{ oldText: 'point', newText: 'x' }] }, /occurs 2 times/);
    await refused({ edits: [{ oldText: 'a\nb', newText: 'x' }] }, /several lines/);
    await refused({ insert: [{ after: 'nowhere', markdown: 'x' }] }, /insert\[0\]/);
  });
});

describe('the tools', () => {
  const user = { id: 'u-docx' };
  const chatId = 'chat-docx';
  const ctx = { user, chatId, appConfig: { id: 'chat' } };
  let repo;

  before(async () => {
    await bootstrapStorage({
      storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
    });
    configCache.setCacheEntry('config/platform.json', { defaultLanguage: 'en' });
    repo = getChatFileRepository();
  });
  after(async () => {
    await shutdownStorageBootstrap();
    await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function upload(originalBuffer, name = 'policy.docx') {
    const file = await repo.put(
      { type: 'chat', id: chatId },
      {
        ownerId: user.id,
        name,
        mimeType: DOCX_MIME,
        text: 'text',
        originalBuffer,
        storageMode: 'original_and_text'
      }
    );
    return file.id;
  }
  const bytesOf = result => heldGeneratedFile(user, result.file.id, { chatId }).data;

  it('restyles an upload, then changes the result by its name', async () => {
    const restyled = await runRestyleDocx({
      fileId: await upload(await policy()),
      filename: 'branded',
      language: 'de',
      ...ctx
    });
    assert.equal(restyled.success, true, restyled.error);
    assert.equal(restyled.file.name, 'branded.docx');
    assert.match(restyled.message, /no document template is set up/);
    const edited = await runEditDocx({
      filename: 'branded.docx',
      edits: [{ oldText: '§ 3 End', newText: '§ 3 Closing' }],
      ...ctx
    });
    assert.equal(edited.success, true, edited.error);
    assert.match((await open(bytesOf(edited))).xml, /§ 3 Closing/);
  });

  it('changes an upload by its id, and drops a source that no longer fits', async () => {
    const created = await runCreateDocx({
      filename: 'own',
      title: 'Own',
      markdown: 'Old.',
      ...ctx
    });
    assert.ok(await readSource(bytesOf(created)));
    const edited = await runEditDocx({
      fileId: await upload(bytesOf(created), 'own-changed.docx'),
      edits: [{ oldText: 'Old.', newText: 'New.' }],
      ...ctx
    });
    assert.equal(edited.success, true, edited.error);
    assert.equal(edited.file.name, 'own-changed.docx');
    assert.equal(await readSource(bytesOf(edited)), null);
    const { zip, read } = await open(bytesOf(edited));
    for (const name of Object.keys(zip.files)) {
      assert.doesNotMatch((await read(name)) || '', /ihubSource/, name);
    }
    assert.match(edited.message, /filename "own-changed\.docx"/);
  });

  it('goes on from the version it made when the id of the upload comes along', async () => {
    const fileId = await upload(await policy(), 'again.docx');
    const change = (filename, oldText, newText) =>
      runEditDocx({ fileId, filename, edits: [{ oldText, newText }], ...ctx });
    const first = await change('again.docx', '§ 3 End', '§ 3 Closing');
    assert.equal(first.file?.name, 'again.docx', first.error);
    const second = await change('again.docx', 'First point', 'Point one');
    const { xml } = await open(bytesOf(second));
    assert.match(xml, /§ 3 Closing/);
    assert.match(xml, /Point one/);
    // A name this chat has no file of is not the name of the result.
    const third = await change(fileId, 'First point', 'Point one');
    assert.equal(third.file?.name, 'again.docx', third.error);
  });

  it('appends to a document made from Markdown and refuses "set" on an upload', async () => {
    await runCreateDocx({ filename: 'memo', title: 'Memo', markdown: 'One.', ...ctx });
    const more = await runEditDocx({
      filename: 'memo.docx',
      insert: [{ markdown: 'Two.', newPage: true }],
      ...ctx
    });
    assert.equal(more.success, true, more.error);
    assert.equal((await readSource(bytesOf(more))).args.markdown, 'One.\n\n\\pagebreak\n\nTwo.');
    const fileId = await upload(await policy());
    const set = await runEditDocx({ fileId, set: { title: 'x' }, ...ctx });
    assert.match(set.error, /"set" does not work/);
    const bad = await runEditDocx({ fileId, insert: [{ markdown: '' }], ...ctx });
    assert.match(bad.error, /needs "markdown"/);
  });

  it('says that a document made on an upload is not in the company design', async () => {
    const result = await runCreateDocx({
      filename: 'like-upload',
      title: 'T',
      markdown: 'Text',
      templateFileId: await upload(await policy()),
      ...ctx
    });
    assert.match(result.message, /NOT in the company design.*restyle_docx/);
  });
});

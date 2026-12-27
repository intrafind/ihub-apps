// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The Word engine: which texts it reads, and that everything else stays where it was. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDocx, readDocx } from '../services/translation/engine/docxAdapter.js';
import { openPackage } from '../services/documents/ooxml/opcPackage.js';
import { NUMBERED_HEADINGS, buildDocx as docxFile, p } from './helpers/docxFile.js';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NAMES = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${R}"`;
const BODY = 'word/document.xml';

const r = (text, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (...content) => `<w:p>${content.join('')}</w:p>`;
const heading = text => p(text, '<w:pStyle w:val="Heading1"/>');
const char = type => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const field = (code, result) =>
  `${char('begin')}<w:r><w:instrText> ${code} </w:instrText></w:r>${char('separate')}${result}${char('end')}`;
const TAB = '<w:r><w:tab/></w:r>';

const partOf = async (bytes, name) => (await openPackage(bytes)).file(name).async('string');
const wordsOf = xml => [...xml.matchAll(/<w:t[ >][^<]*/g)].map(([text]) => text.split('>')[1]);

/** Translate by a dictionary; a text it does not know stays. */
async function translate(file, words, options) {
  const read = await readDocx(file);
  const known = read.segments.filter(({ source }) => words[source]);
  const map = new Map(known.map(({ id, source }) => [id, words[source]]));
  const { buffer, findings } = await buildDocx(file, map, options);
  const again = await readDocx(buffer);
  return { ...read, buffer, findings, again, body: await partOf(buffer, BODY) };
}
const sourcesOf = ({ segments }) => segments.map(({ source }) => source);

/** The texts of one paragraph, and the paragraph with a translation. */
async function translateParagraph(xml, words) {
  return translate(await docxFile({ body: xml }), words);
}

describe('a paragraph', () => {
  it('is one text, whatever Word split it into', async () => {
    const result = await translateParagraph(
      para(
        r('The li', '<w:lang w:val="en-US"/>'),
        '<w:proofErr w:type="spellStart"/><w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>',
        r('brary opens', '<w:noProof/>')
      ),
      { 'The library opens': 'Die Bibliothek öffnet' }
    );
    assert.deepEqual(sourcesOf(result), ['The library opens']);
    assert.deepEqual(wordsOf(result.body), ['Die Bibliothek öffnet']);
  });

  it('keeps bold where the translation puts it', async () => {
    const result = await translateParagraph(para(r('We open '), r('tomorrow', '<w:b/>'), r('.')), {
      'We open <g1>tomorrow</g1>.': '<g1>Morgen</g1> öffnen wir.'
    });
    assert.match(
      result.body,
      /<w:r><w:rPr><w:b\/><\/w:rPr><w:t[^>]*>Morgen<\/w:t><\/w:r><w:r><w:t/
    );
  });

  it('splits a run with a tab, a break and a hyphen that does not break', async () => {
    const result = await translateParagraph(
      '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Name</w:t><w:tab/><w:t>e</w:t><w:noBreakHyphen/><w:t>mail</w:t><w:br/><w:t>Phone</w:t></w:r></w:p>',
      { 'Name<x1/>e\u2011mail<x2/>Phone': 'Name<x1/>E\u2011Mail<x2/>Telefon' }
    );
    assert.deepEqual(wordsOf(result.body), ['Name', 'E\u2011Mail', 'Telefon']);
    assert.match(result.body, /Name<\/w:t><\/w:r><w:r><w:rPr><w:i\/><\/w:rPr><w:tab\/><\/w:r>/);
    assert.equal(result.body.match(/<w:i\/>/g).length, 5);
  });

  it('leaves out what has no words', async () => {
    const result = await translateParagraph(para(r('12.5 %')) + para(TAB) + para(), {});
    assert.deepEqual(result.segments, []);
  });

  it('keeps footnote marks and pictures', async () => {
    const drawing =
      '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="x" descr="A  reading room"/></wp:inline></w:drawing></w:r>';
    const result = await translateParagraph(
      para(r('As planned'), '<w:r><w:footnoteReference w:id="2"/></w:r>', r(' it opens'), drawing),
      {
        'As planned<x1/> it opens': 'Es öffnet<x1/> wie geplant',
        'A reading room': 'Ein Lesesaal'
      }
    );
    assert.match(
      result.body,
      /Es öffnet<.*<w:footnoteReference w:id="2"\/>.*wie geplant<.*<w:drawing>/
    );
    assert.match(result.body, /descr="Ein Lesesaal"/);
    assert.equal(result.segments[1].kind, 'altText');
  });
});

describe('links and fields', () => {
  it('keeps the words of a link in the link', async () => {
    const link = `<w:hyperlink r:id="l1">${r('our ', '<w:u/>')}${r('website', '<w:u/>')}</w:hyperlink>`;
    const result = await translateParagraph(para(r('See '), link, r(' for more.')), {
      'See <g1>our website</g1> for more.': 'Mehr auf <g1>unserer Website</g1>.'
    });
    assert.match(
      result.body,
      /Mehr auf <\/w:t><\/w:r><w:hyperlink r:id="l1"><w:r>.*unserer Website<\/w:t><\/w:r><\/w:hyperlink><w:r>/
    );
  });

  it('puts a link that is a field around its words again', async () => {
    const result = await translateParagraph(
      para(r('See '), field('HYPERLINK "https://example.org"', r('the plan')), r('.')),
      { 'See <g1>the plan</g1>.': '<g1>Der Plan</g1> steht dort.' }
    );
    const order = [...result.body.matchAll(/begin|separate|"end"|Der Plan|steht dort/g)].join();
    assert.equal(order, 'begin,separate,Der Plan,"end",steht dort');
  });

  it('translates a link that is a field in one element', async () => {
    const link = `<w:fldSimple w:instr=" HYPERLINK &quot;https://example.org&quot; ">${r('our page')}</w:fldSimple>`;
    const { body, segments } = await translateParagraph(para(r('See '), link), {
      'See <g1>our page</g1>': 'Siehe <g1>unsere Seite</g1>'
    });
    assert.equal(segments[0].source, 'See <g1>our page</g1>');
    assert.match(body, /<w:fldSimple w:instr=" HYPERLINK [^>]*><w:r><w:t[^>]*>unsere Seite</);
  });

  it('keeps bold Arabic words apart, which have a mark of their own', async () => {
    const xml = para(r('مرحبا '), r('بكم', '<w:bCs/>'));
    assert.match(sourcesOf(await translateParagraph(xml, {}))[0], /<g1>بكم<\/g1>/);
    const latin = para(r('Hello '), r('you', '<w:bCs/>'));
    assert.deepEqual(sourcesOf(await translateParagraph(latin, {})), ['Hello you']);
    const marked = para(r('Hello ', '<w:cs/>'), r('you', '<w:bCs/><w:cs/>'));
    assert.match(sourcesOf(await translateParagraph(marked, {}))[0], /<g1>you<\/g1>/);
  });

  it('leaves the result of other fields to Word', async () => {
    const result = await translateParagraph(
      para(r('Page '), field('PAGE', r('three')), r(' of the plan')),
      { 'Page <x1/> of the plan': 'Seite <x1/> des Plans' }
    );
    assert.deepEqual(wordsOf(result.body), ['Seite ', 'three', ' des Plans']);
  });

  it('reads an entry of the table of contents like its heading', async () => {
    const entry = (before, text, after = '') =>
      para(
        before,
        `<w:hyperlink w:anchor="_T1">${r('1.')}${TAB}${r(text)}${TAB}${field('PAGEREF _T1', r('4'))}</w:hyperlink>`,
        after
      );
    const start = `${char('begin')}<w:r><w:instrText>TOC \\o "1-3"</w:instrText></w:r>${char('separate')}`;
    const settings = `<w:settings ${NAMES}><w:compat/></w:settings>`;
    const file = await docxFile({
      ...NUMBERED_HEADINGS,
      body:
        entry(start, 'Our goals') + entry('', 'Costs') + para(char('end')) + heading('Our goals'),
      parts: { 'word/settings.xml': settings },
      rels: `<Relationship Id="set" Type="${R}/settings" Target="settings.xml"/>`
    });
    const result = await translate(file, { 'Our goals': 'Unsere Ziele' });
    assert.deepEqual(sourcesOf(result), ['Our goals', 'Costs', 'Our goals']);
    assert.equal(result.leftOut.contents, 1);
    assert.equal(result.body.match(/Unsere Ziele/g).length, 2);
    const count = xml =>
      ['begin', 'separate', '"end"', 'PAGEREF'].map(x => xml.split(x).length - 1);
    assert.deepEqual(count(result.body), count(await partOf(file, BODY)));
    assert.match(
      await partOf(result.buffer, 'word/settings.xml'),
      /<w:updateFields w:val="true"\/><w:compat\/>/
    );
  });
});

describe('the parts of a document', () => {
  it('starts a section at each heading and puts headers and notes last', async () => {
    const part = (name, inner) => `<w:${name} ${NAMES}>${inner}</w:${name}>`;
    const file = await docxFile({
      ...NUMBERED_HEADINGS,
      body: `${p('Preface')}${heading('One')}${p('First')}<w:tbl><w:tr><w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>${heading('Two')}${p('Second')}`,
      parts: {
        'word/header1.xml': part('hdr', p('City Library')),
        'word/footnotes.xml': part(
          'footnotes',
          `<w:footnote w:id="1">${p('See page 2')}</w:footnote>`
        )
      },
      rels: `<Relationship Id="h" Type="${R}/header" Target="header1.xml"/><Relationship Id="f" Type="${R}/footnotes" Target="footnotes.xml"/>`
    });
    const result = await translate(file, { 'City Library': 'Stadtbibliothek' });
    assert.deepEqual(
      result.segments.map(({ part: at, kind, source }) => [at, kind, source]),
      [
        [1, 'text', 'Preface'],
        [2, 'title', 'One'],
        [2, 'text', 'First'],
        [2, 'table', 'Cell'],
        [3, 'title', 'Two'],
        [3, 'text', 'Second'],
        [4, 'header', 'City Library'],
        [4, 'footnote', 'See page 2']
      ]
    );
    assert.equal(result.parts, 4);
    assert.match(await partOf(result.buffer, 'word/header1.xml'), />Stadtbibliothek</);
  });

  it('splits a long text without headings', async () => {
    const body = Array.from({ length: 90 }, (_, index) => p(`Line ${index}`)).join('');
    assert.equal((await readDocx(await docxFile({ body }))).parts, 3);
  });

  it('writes a text box in both of its copies', async () => {
    const box = `<w:txbxContent>${p('Opening hours')}</w:txbxContent>`;
    const both = `<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r>`;
    const result = await translateParagraph(para(r('Come in'), both), {
      'Come in': 'Herein',
      'Opening hours': 'Öffnungszeiten'
    });
    assert.deepEqual(sourcesOf(result), ['Come in', 'Opening hours']);
    assert.deepEqual(wordsOf(result.body), ['Herein', 'Öffnungszeiten', 'Öffnungszeiten']);
  });

  it('keeps the order of equal texts in both copies', async () => {
    const box = `<w:txbxContent>${p('Closed')}${p('Closed')}</w:txbxContent>`;
    const both = `<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r>`;
    const file = await docxFile({ body: para(both) });
    const { segments } = await readDocx(file);
    assert.equal(segments.length, 2);
    const { buffer } = await buildDocx(
      file,
      new Map(segments.map(({ id }, index) => [id, ['Zu', 'Geschlossen'][index]]))
    );
    assert.deepEqual(wordsOf(await partOf(buffer, BODY)), [
      'Zu',
      'Geschlossen',
      'Zu',
      'Geschlossen'
    ]);
  });

  it('names what it leaves in a header, too', async () => {
    const pic = '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"/>';
    const file = await docxFile({
      body: p('Text'),
      parts: {
        'word/header1.xml': `<w:hdr ${NAMES}><w:p><w:r><w:drawing>${pic}</w:drawing></w:r></w:p></w:hdr>`,
        'word/_rels/header1.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="c" Type="${R}/chart" Target="charts/chart1.xml"/></Relationships>`,
        'word/charts/chart1.xml':
          '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Visitors</a:t></a:r></a:p></c:rich></c:tx></c:title></c:chart></c:chartSpace>'
      },
      rels: `<Relationship Id="h" Type="${R}/header" Target="header1.xml"/>`
    });
    const result = await translate(file, { Visitors: 'Besucher' });
    assert.equal(result.leftOut.pictures, 1);
    assert.deepEqual(sourcesOf(result), ['Text', 'Visitors']);
    assert.match(await partOf(result.buffer, 'word/charts/chart1.xml'), />Besucher</);
  });

  it('asks Word for new page numbers, also when that was switched off', async () => {
    const file = await docxFile({
      body: para(field('TOC \\o "1-3"', r('One'))),
      parts: {
        'word/settings.xml': `<w:settings ${NAMES}><w:updateFields w:val="false"/></w:settings>`
      },
      rels: `<Relationship Id="s" Type="${R}/settings" Target="settings.xml"/>`
    });
    const { buffer } = await translate(file, { One: 'Eins' });
    assert.match(await partOf(buffer, 'word/settings.xml'), /<w:updateFields w:val="true"\/>/);
  });

  it('translates a content control, and leaves one that gets its text from elsewhere', async () => {
    const control = (props, content) =>
      `<w:sdt><w:sdtPr>${props}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
    const result = await translateParagraph(
      para(r('Dear '), control('<w:alias w:val="x"/>', r('reader')), r(', welcome')) +
        control('<w:dataBinding w:xpath="/x"/>', p('Company')),
      { reader: 'Leser', 'Dear <x1/>, welcome': 'Hallo <x1/>, willkommen' }
    );
    assert.deepEqual(sourcesOf(result), ['Dear <x1/>, welcome', 'reader']);
    assert.deepEqual(wordsOf(result.body), ['Hallo ', 'Leser', ', willkommen', 'Company']);
    assert.equal(result.leftOut.boundTexts, 1);

    const link = `<w:hyperlink w:anchor="a">${r('Our rules')}</w:hyperlink>`;
    const withLink = await translateParagraph(para(r('See '), control('', link)), {
      See: 'Siehe',
      'Our rules': 'Unsere Regeln'
    });
    assert.deepEqual(wordsOf(withLink.body), ['Siehe ', 'Unsere Regeln']);
    assert.match(withLink.body, /<w:hyperlink w:anchor="a">/);
  });
});

describe('the file', () => {
  it('gets the language of the translation', async () => {
    const file = await docxFile({
      body: para(r('Hello', '<w:lang w:val="en-US"/>')),
      styles: '<w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults>'
    });
    const { buffer, body } = await translate(file, { Hello: 'Hallo' }, { language: 'de-DE' });
    assert.match(body, /<w:lang w:val="de-DE"\/>/);
    assert.match(await partOf(buffer, 'word/styles.xml'), /<w:lang w:val="de-DE"\/>/);
  });

  it('stays the same without translations', async () => {
    const body = para(r('One '), r('two', '<w:b/>')) + heading('Three');
    const file = await docxFile({ ...NUMBERED_HEADINGS, body });
    const { buffer } = await buildDocx(file, new Map());
    assert.deepEqual(wordsOf(await partOf(buffer, BODY)), wordsOf(await partOf(file, BODY)));
  });

  it('is refused with open tracked changes', async () => {
    const body = para(`<w:ins w:id="1" w:author="x">${r('New')}</w:ins>`);
    await assert.rejects(readDocx(await docxFile({ body })), {
      code: 'TRANSLATION_TRACKED_CHANGES'
    });
  });

  it('is refused when it is no Word file', async () => {
    const { presentation } = await import('./helpers/pptxFixture.js');
    await assert.rejects(readDocx(await presentation([[]])), {
      code: 'TRANSLATION_FORMAT_UNSUPPORTED'
    });
  });
});

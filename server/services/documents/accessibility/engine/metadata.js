// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a PDF says about itself: title, language, that it is tagged, and the
 * names of its layers and attachments.
 *
 * @module services/documents/accessibility/engine/metadata
 */
import { PDFArray, PDFDict, PDFHexString, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { instructionsOf } from '../../../translation/engine/pdfContent.js';
import { describeClip, describePlayed } from './mediaClips.js';
import { ARCHIVE, UA, keptMetadata } from './oldMetadata.js';
import { contentOf, dictAt, joinBytes, listAt, name, textAt } from './pdfObjects.js';
import { namedLanguage } from './structure/language.js';

const DUBLIN = 'http://purl.org/dc/elements/1.1/';
const PDF = 'http://ns.adobe.com/pdf/1.3/';
const XMP = 'http://ns.adobe.com/xap/1.0/';

const escaped = text =>
  text
    // Characters XML does not allow at all.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** `D:20240131120000+01'00'` as XMP writes it. */
function dateOf(text) {
  const parts = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:([+-])(\d\d)'?(\d\d)?|Z)?/.exec(
    text
  );
  if (!parts) return '';
  const [, year, month = '01', day = '01', hour = '00', minute = '00', second = '00'] = parts;
  const [, , , , , , , sign, zoneHour, zoneMinute = '00'] = parts;
  const zone = sign ? `${sign}${zoneHour}:${zoneMinute}` : 'Z';
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`;
}

/** The old metadata as text, '' when there is none. */
function oldPacket(doc) {
  const stream = doc.catalog.lookup(name('Metadata'));
  if (!(stream instanceof PDFStream)) return '';
  try {
    const bytes = contentOf(stream);
    const isWide = (bytes[0] === 0xfe && bytes[1] === 0xff) || (!bytes[0] && bytes[1] === 0x3c);
    const isTurned = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && !bytes[1]);
    return new TextDecoder(isWide ? 'utf-16be' : isTurned ? 'utf-16le' : 'utf-8').decode(bytes);
  } catch {
    return '';
  }
}

/** The part of PDF/A the file says it follows; it stays true for a file that is only tagged. */
export function archiveClaim(doc) {
  const xmp = oldPacket(doc);
  const valueOf = key =>
    new RegExp(`pdfaid:${key}(?:>|=["'])\\s*([A-Za-z0-9]+)`).exec(xmp)?.[1] || '';
  return valueOf('part') ? { part: valueOf('part'), conformance: valueOf('conformance') } : null;
}

/** PDF/A wants every property it does not know to be described. */
const UA_SCHEMA = `<rdf:li rdf:parseType="Resource"><pdfaSchema:schema>PDF/UA identification schema</pdfaSchema:schema><pdfaSchema:namespaceURI>http://www.aiim.org/pdfua/ns/id/</pdfaSchema:namespaceURI><pdfaSchema:prefix>pdfuaid</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq><rdf:li rdf:parseType="Resource"><pdfaProperty:name>part</pdfaProperty:name><pdfaProperty:valueType>Integer</pdfaProperty:valueType><pdfaProperty:category>internal</pdfaProperty:category><pdfaProperty:description>PDF/UA version identifier</pdfaProperty:description></rdf:li></rdf:Seq></pdfaSchema:property></rdf:li>`;
const explained = schemas =>
  `<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag>${schemas.join('')}</rdf:Bag></pdfaExtension:schemas></rdf:Description>`;

/** What PDF/UA takes for the name of a language. */
const TAG = /^[a-z]{1,8}(?:-[a-z0-9]{1,8})*$/i;

/** Which entries the packet below has; the rest of the old ones stays. */
const isWritten = info => (space, local) =>
  space === UA ||
  space === ARCHIVE ||
  (space === DUBLIN &&
    (['title', 'language'].includes(local) ||
      (local === 'description' && Boolean(info('Subject'))) ||
      (local === 'creator' && Boolean(info('Author'))))) ||
  (space === PDF && ['Keywords', 'Producer'].includes(local) && Boolean(info(local))) ||
  (space === XMP &&
    ((local === 'CreatorTool' && Boolean(info('Creator'))) ||
      (local === 'CreateDate' && Boolean(dateOf(info('CreationDate')))) ||
      (local === 'ModifyDate' && Boolean(dateOf(info('ModDate'))))));

function packet({ title, language, claim, info, kept }) {
  const alt = (tag, text) =>
    text
      ? `<dc:${tag}><rdf:Alt><rdf:li xml:lang="x-default">${escaped(text)}</rdf:li></rdf:Alt></dc:${tag}>`
      : '';
  const plain = (tag, text) => (text ? `<${tag}>${escaped(text)}</${tag}>` : '');
  const author = info('Author');
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">
<pdfuaid:part>1</pdfuaid:part>
${alt('title', title)}${alt('description', info('Subject'))}${
    author ? `<dc:creator><rdf:Seq><rdf:li>${escaped(author)}</rdf:li></rdf:Seq></dc:creator>` : ''
  }${language ? `<dc:language><rdf:Bag><rdf:li>${escaped(language)}</rdf:li></rdf:Bag></dc:language>` : ''}
${plain('pdf:Keywords', info('Keywords'))}${plain('pdf:Producer', info('Producer'))}${plain('xmp:CreatorTool', info('Creator'))}${plain('xmp:CreateDate', dateOf(info('CreationDate')))}${plain('xmp:ModifyDate', dateOf(info('ModDate')))}
</rdf:Description>
${
  claim
    ? `<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>${claim.part}</pdfaid:part>${plain('pdfaid:conformance', claim.conformance)}</rdf:Description>\n`
    : ''
}${claim || kept.schemas.length ? explained([UA_SCHEMA, ...kept.schemas]) : ''}
${kept.blocks.join('\n')}
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
}

/** The name of a language as PDF/UA takes it, or null when it is none. */
const languageOf = given => (TAG.test(given) ? given : namedLanguage(given));

const LANG = /\/Lang\s*(?:\(((?:\\[^]|[^\\)])*)\)|<([\da-f\s]*)>)/gi;

/** The same instructions with good languages at their marks. */
function withGoodMarks(bytes) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('latin1');
  const parts = [];
  let copied = 0;
  for (const { name: operator, start, end } of instructionsOf(bytes)) {
    if (operator !== 'BDC') continue;
    const mark = decoder.decode(bytes.subarray(start, end));
    const better = mark.replace(LANG, (whole, text, hex = '') => {
      const value = text === undefined ? PDFHexString.of(hex) : PDFString.of(text);
      const given = value.decodeText();
      const language = languageOf(given);
      return language === given ? whole : language ? `/Lang (${language})` : '';
    });
    if (better === mark) continue;
    parts.push(bytes.subarray(copied, start), encoder.encode(better));
    copied = end;
  }
  return copied ? joinBytes([...parts, bytes.subarray(copied)]) : null;
}

/** What is drawn for a comment or a field keeps its own marks: they are no part of the structure. */
function fixLooks({ context }, look, seen) {
  const object = context.lookup(look);
  if (!object || seen.has(object)) return;
  seen.add(object);
  if (object instanceof PDFDict) {
    for (const value of object.values()) fixLooks({ context }, value, seen);
  } else if (object instanceof PDFStream && look instanceof PDFRef) {
    const better = withGoodMarks(contentOf(object));
    if (!better) return;
    const copy = context.flateStream(better);
    for (const [key, value] of object.dict.entries())
      if (!['Length', 'Filter', 'DecodeParms'].includes(key.decodeText()))
        copy.dict.set(key, value);
    context.assign(look, copy);
  }
}

/** Every dictionary of the file, also those that stand in others. */
function eachDict(doc, take) {
  const seen = new Set();
  const visit = object => {
    const dict = object instanceof PDFStream ? object.dict : object;
    if (dict instanceof PDFArray) dict.asArray().forEach(visit);
    if (!(dict instanceof PDFDict) || seen.has(dict)) return;
    seen.add(dict);
    take(dict);
    dict.values().forEach(visit);
  };
  for (const [, object] of doc.context.enumerateIndirectObjects()) visit(object);
}

/**
 * A language the file names, also at comments, fields and property lists: what is none goes, and the
 * language of the document holds there.
 */
function fixLanguage(dict) {
  const key = name('Lang');
  const value = dict.lookup(key);
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return;
  const given = textAt(dict, 'Lang');
  const language = languageOf(given);
  if (!language) dict.delete(key);
  else if (language !== given) dict.set(key, PDFHexString.fromText(language));
}

/** The marks in what is drawn for comments and fields. */
function fixAllLooks(doc) {
  const looks = new Set();
  for (const page of doc.getPages()) {
    for (const ref of listAt(page.node, 'Annots')?.asArray() || []) {
      const annotation = doc.context.lookup(ref);
      if (annotation instanceof PDFDict && annotation.has(name('AP')))
        fixLooks(doc, annotation.get(name('AP')), looks);
    }
  }
}

/** Layers need a name, and must not switch by themselves. */
function fixLayers(doc) {
  const layers = dictAt(doc.catalog, 'OCProperties');
  if (!layers) return;
  const configs = [dictAt(layers, 'D'), ...(listAt(layers, 'Configs')?.asArray() || [])];
  configs.forEach((ref, index) => {
    const config = doc.context.lookup(ref);
    if (!(config instanceof PDFDict)) return;
    if (!textAt(config, 'Name')) {
      config.set(name('Name'), PDFHexString.fromText(`Layers ${index + 1}`));
    }
    config.delete(name('AS'));
  });
}

/** Names of a file for one kind of computer, from before there was one for all. */
const OLD_NAMES = ['DOS', 'Mac', 'Unix'];

/** Attached files need their name in both spellings. */
function fixAttachment(dict) {
  const [plain, unicode] = [textAt(dict, 'F'), textAt(dict, 'UF')];
  const old = OLD_NAMES.map(key => textAt(dict, key)).find(Boolean);
  if (!plain) dict.set(name('F'), PDFHexString.fromText(unicode || old || 'file'));
  if (!unicode) dict.set(name('UF'), PDFHexString.fromText(plain || old || 'file'));
}

/**
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {{ title: string, language: string }} plan
 * @param {Object[]} [fixes] - What was repaired in the fonts.
 */
export function writeMetadata(doc, { title, language }, fixes = []) {
  const { catalog, context } = doc;
  const archive = archiveClaim(doc);
  // PDF/A-1 wants the list of glyphs that a font repair takes out when it is wrong.
  const isBroken = archive?.part === '1' && fixes.some(({ code }) => code === 'list-of-glyphs');
  const claim = isBroken ? null : archive;
  catalog.set(name('Lang'), PDFHexString.fromText(language));
  const preferences = dictAt(catalog, 'ViewerPreferences') || context.obj({});
  preferences.set(name('DisplayDocTitle'), context.obj(true));
  catalog.set(name('ViewerPreferences'), preferences);
  let info = context.lookup(context.trailerInfo.Info);
  if (!(info instanceof PDFDict)) {
    info = context.obj({});
    context.trailerInfo.Info = context.register(info);
  }
  info.set(name('Title'), PDFHexString.fromText(title));
  const inInfo = key => textAt(info, key);
  const kept = keptMetadata(oldPacket(doc), isWritten(inInfo));
  const xmp = packet({ title, language, claim, info: inInfo, kept });
  catalog.set(
    name('Metadata'),
    context.register(
      context.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' })
    )
  );
  describePlayed(doc);
  eachDict(doc, dict => {
    describeClip(dict, language);
    fixLanguage(dict);
    if (dict.has(name('EF'))) fixAttachment(dict);
  });
  fixAllLooks(doc);
  fixLayers(doc);
}

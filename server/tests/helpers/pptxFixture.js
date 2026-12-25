// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A small PowerPoint file for tests, from the XML of its slides. The master
 * has a 44 pt title and a 20 pt body, both Arial.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NAMESPACES = [
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  `xmlns:r="${OFFICE}"`,
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
].join(' ');

export const EMU = 12700;

const rels = list =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`)
    .join('')}</Relationships>`;
const tree = shapes =>
  `<p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld>`;

export const run = (text, props = '') => `<a:r><a:rPr${props}/><a:t>${text}</a:t></a:r>`;
export const paragraph = (...content) =>
  `<a:p>${content.map(item => (item.startsWith('<') ? item : run(item))).join('')}</a:p>`;

/** A shape; sizes in points. `ph` is a placeholder type. */
export function shape({ ph, at, body = '', paragraphs }) {
  const place = at
    ? `<a:xfrm><a:off x="${at[0] * EMU}" y="${at[1] * EMU}"/><a:ext cx="${at[2] * EMU}" cy="${at[3] * EMU}"/></a:xfrm>`
    : '';
  const idx = ph && ph !== 'title' ? ' idx="1"' : '';
  const holder = ph ? `<p:ph type="${ph}"${idx}/>` : '';
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x"/><p:cNvSpPr/><p:nvPr>${holder}</p:nvPr></p:nvSpPr><p:spPr>${place}</p:spPr><p:txBody><a:bodyPr${body}/><a:lstStyle/>${paragraphs.join('')}</p:txBody></p:sp>`;
}

const level = size =>
  `<a:lvl1pPr><a:defRPr sz="${size}"><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr>`;

/**
 * @param {string[][]} slides - The shapes of each slide.
 * @param {{ mainType?: string, extra?: Record<string, string>,
 *   slideRels?: Array<[string, string, string]> }} [options]
 * @returns {Promise<Buffer>}
 */
export function presentation(slides, { mainType, extra = {}, slideRels = [] } = {}) {
  const zip = new JSZip();
  const add = (name, xml) => zip.file(name, xml);
  add(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>'
  );
  add(
    '_rels/.rels',
    rels([['r1', mainType || `${OFFICE}/officeDocument`, 'ppt/presentation.xml']])
  );
  add(
    'ppt/presentation.xml',
    `<p:presentation ${NAMESPACES}><p:sldIdLst>${slides
      .map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i + 1}"/>`)
      .join('')}</p:sldIdLst><p:sldSz cx="${720 * EMU}" cy="${540 * EMU}"/></p:presentation>`
  );
  // The parts are numbered backwards: the order of the deck is not that of the file names.
  const partOf = i => `slides/slide${slides.length - i}.xml`;
  add(
    'ppt/_rels/presentation.xml.rels',
    rels(slides.map((_, i) => [`s${i + 1}`, `${OFFICE}/slide`, partOf(i)]))
  );
  slides.forEach((shapes, i) => {
    add(`ppt/${partOf(i)}`, `<p:sld ${NAMESPACES}>${tree(shapes)}</p:sld>`);
    add(
      `ppt/slides/_rels/slide${slides.length - i}.xml.rels`,
      rels([['l', `${OFFICE}/slideLayout`, '../slideLayouts/slideLayout1.xml'], ...slideRels])
    );
  });
  const empty = [paragraph('Click to edit')];
  const holders = [
    shape({ ph: 'title', at: [40, 20, 640, 90], paragraphs: empty }),
    shape({ ph: 'body', at: [40, 130, 640, 300], paragraphs: empty })
  ];
  add(
    'ppt/slideLayouts/slideLayout1.xml',
    `<p:sldLayout ${NAMESPACES}>${tree(holders)}</p:sldLayout>`
  );
  add(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    rels([['m', `${OFFICE}/slideMaster`, '../slideMasters/slideMaster1.xml']])
  );
  add(
    'ppt/slideMasters/slideMaster1.xml',
    `<p:sldMaster ${NAMESPACES}>${tree(holders)}<p:txStyles><p:titleStyle>${level(4400)}</p:titleStyle><p:bodyStyle>${level(2000)}</p:bodyStyle></p:txStyles></p:sldMaster>`
  );
  add(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    rels([['t', `${OFFICE}/theme`, '../theme/theme1.xml']])
  );
  add(
    'ppt/theme/theme1.xml',
    `<a:theme ${NAMESPACES}><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`
  );
  for (const [name, content] of Object.entries(extra)) add(name, content);
  return zip.generateAsync({ type: 'nodebuffer' });
}

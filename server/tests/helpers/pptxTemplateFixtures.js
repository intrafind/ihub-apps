// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PowerPoint templates for the deck builder tests: iHub's built-in template
 * with extra layouts, and a render that returns each slide's XML and layout.
 * No binaries are committed.
 */
import JSZip from 'jszip';
import { buildBaseTemplate } from '../../services/documents/pptx/baseTemplate.js';
import { renderPptx } from '../../services/documents/pptx/renderPptx.js';

export const INCH = 914400;

/** A placeholder shape for a layout: `rect` is `[x, y, cx, cy]` in EMU. */
export const shape = (id, name, ph, rect, text = '', size = '') =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${rect[0]}" y="${rect[1]}"/><a:ext cx="${rect[2]}" cy="${rect[3]}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${size ? `<a:lvl1pPr><a:defRPr sz="${size}"/></a:lvl1pPr>` : ''}</a:lstStyle><a:p><a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

export async function layoutPart(zip, name) {
  for (const file of Object.keys(zip.files)) {
    if (!/^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(file)) continue;
    if ((await zip.file(file).async('string')).includes(`<p:cSld name="${name}"`)) return file;
  }
  throw new Error(`no layout ${name}`);
}

/** Add a copy of a layout of the zip, with more shapes, and register it with the master. */
export async function addLayout(zip, baseName, name, shapes) {
  const source = await layoutPart(zip, baseName);
  const number = Object.keys(zip.files).filter(f => /slideLayout\d+\.xml$/.test(f)).length + 1;
  const target = `ppt/slideLayouts/slideLayout${number}.xml`;
  zip.file(
    target,
    (await zip.file(source).async('string'))
      .replace(`<p:cSld name="${baseName}"`, `<p:cSld name="${name}"`)
      .replace('</p:spTree>', `${shapes}</p:spTree>`)
  );
  zip.file(
    `ppt/slideLayouts/_rels/slideLayout${number}.xml.rels`,
    await zip.file(source.replace('slideLayouts/', 'slideLayouts/_rels/') + '.rels').async('string')
  );
  zip.file(
    '[Content_Types].xml',
    (await zip.file('[Content_Types].xml').async('string')).replace(
      '</Types>',
      `<Override PartName="/${target}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/></Types>`
    )
  );
  const relsPath = 'ppt/slideMasters/_rels/slideMaster1.xml.rels';
  const rels = await zip.file(relsPath).async('string');
  const relId = `rId${Math.max(...[...rels.matchAll(/Id="rId(\d+)"/g)].map(m => Number(m[1]))) + 1}`;
  zip.file(
    relsPath,
    rels.replace(
      '</Relationships>',
      `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${number}.xml"/></Relationships>`
    )
  );
  const master = await zip.file('ppt/slideMasters/slideMaster1.xml').async('string');
  const ids = [...master.matchAll(/<p:sldLayoutId id="(\d+)"/g)].map(m => Number(m[1]));
  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    master.replace(
      '</p:sldLayoutIdLst>',
      `<p:sldLayoutId id="${Math.max(...ids) + 1}" r:id="${relId}"/></p:sldLayoutIdLst>`
    )
  );
  return target.split('/').pop();
}

/** The built-in template changed by `edit(zip)`, as a buffer. */
export async function editedTemplate(edit) {
  const zip = await JSZip.loadAsync(await buildBaseTemplate({}));
  await edit(zip);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The built-in template with the given extra layouts: `[baseName, name, shapes]`. */
export async function templateWith(...layouts) {
  const zip = await JSZip.loadAsync(await buildBaseTemplate({}));
  const parts = [];
  for (const [baseName, name, shapes] of layouts) {
    parts.push(await addLayout(zip, baseName, name, shapes));
  }
  return { buffer: await zip.generateAsync({ type: 'nodebuffer' }), parts };
}

export async function render(slides, template, spec = {}) {
  const { buffer, warnings } = await renderPptx(
    { title: 'Deck', language: 'en-US', slides, slideNumbers: false, brand: {}, ...spec },
    template ? { powerpointTemplate: template } : {}
  );
  const zip = await JSZip.loadAsync(buffer);
  const slideXml = [];
  const layoutOf = [];
  for (let n = 1; zip.file(`ppt/slides/slide${n}.xml`); n += 1) {
    slideXml.push(await zip.file(`ppt/slides/slide${n}.xml`).async('string'));
    const rels = await zip.file(`ppt/slides/_rels/slide${n}.xml.rels`).async('string');
    layoutOf.push(/slideLayouts\/(slideLayout\d+\.xml)/.exec(rels)[1]);
  }
  return { zip, slideXml, layoutOf, warnings };
}

export const textsOf = xml => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(m => m[1]);

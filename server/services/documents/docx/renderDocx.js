// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  ContentTypes,
  SOURCE_PART,
  assertWellFormed,
  openPackage,
  readRels,
  resolveTarget,
  writePackage,
  writeRels
} from '../ooxml/opcPackage.js';
import { buildDocx, labelsFor } from './buildDocx.js';
import { normalizeForTemplate } from './restyleDocx.js';
import { editDocxInPlace } from './editDocxInPlace.js';
import { mainPartOf, mergeIntoWordTemplate, readWordTemplateLayout } from './wordTemplate.js';

/** The year in a date such as `2026-11-26` or `26 November 2026`; this year when there is none. */
function yearOf(date) {
  return /\b(?:19|20)\d{2}\b/.exec(String(date))?.[0] || String(new Date().getFullYear());
}

/** What the model is told about placeholders of an uploaded file that had no value. */
function unfilledWarning(names) {
  const list = names.map(name => `{{${name}}}`).join(', ');
  return `The uploaded file has placeholders that are not built in and had no value, so they stay as written: ${list}. Ask the user for their values if you do not know them, then create the document again with "fields" set, for example {"${names[0]}": "…"}.`;
}

/**
 * Check a changed document, and take the Markdown out that `create_docx` left
 * in it: it no longer matches, so a later edit would bring the old text back.
 */
async function withoutSource(buffer) {
  const zip = await openPackage(buffer);
  await assertWellFormed(zip);
  if (!zip.file(SOURCE_PART)) return buffer;
  const mainPart = await mainPartOf(zip);
  const rels = await readRels(zip, mainPart);
  writeRels(
    zip,
    mainPart,
    rels.filter(rel => rel.external || resolveTarget(mainPart, rel.target) !== SOURCE_PART)
  );
  const types = await ContentTypes.read(zip);
  types.removeOverride(SOURCE_PART);
  types.write(zip);
  zip.remove(SOURCE_PART);
  return writePackage(zip);
}

/**
 * How the content goes into the template: `auto` (an uploaded file, `spec.templateMode`)
 * fills `{{content}}` when the file has the marker, else uses the file for its look only.
 */
function mergeModeOf(spec, layout) {
  if (spec.templateMode !== 'auto') return spec.templateMode;
  return layout.placeholders.has('content') ? 'fill_placeholders' : 'styles_only';
}

/**
 * Render a Word document spec, in the current thread (the render worker
 * calls this; see `../renderService.js`).
 *
 * With a Word template in `assets.wordTemplate` the content is built for the
 * template's page and merged into it (`wordTemplate.js`); otherwise the
 * document carries its own styles, header and footer (`buildDocx.js`).
 *
 * @param {import('./buildDocx.js').DocxSpec} spec
 * @param {Object} [assets]
 * @param {Uint8Array} [assets.wordTemplate]
 * @param {string} [spec.templateMode] - `auto`, `styles_only`, `fill_placeholders`
 *   or `append` for a template that is an uploaded document.
 * @param {Object<string, string>} [spec.fields] - Values of the template's own
 *   fields (`{{department}}` …), by name.
 * @param {boolean} [spec.toc] - A table of contents. A template with `{{toc}}`
 *   shows one there unless this is `false`.
 * @returns {Promise<{ buffer: Buffer, meta: Object, warnings: string[] }>}
 */
export async function renderDocx(spec, assets = {}) {
  let buffer;
  let warnings;
  if (assets?.wordTemplate) {
    const template = Buffer.from(assets.wordTemplate);
    const layout = await readWordTemplateLayout(template);
    // Without a brand colour, table headers and bullets take the template's
    // accent colour.
    const colors = {
      ...spec.colors,
      primary: spec.colors?.primary || (layout.accent ? `#${layout.accent}` : undefined)
    };
    // A template with `{{toc}}` decides where the table of contents goes: the
    // content then has none of its own.
    const tocInTemplate = layout.tocMarker;
    const tocWanted = tocInTemplate ? spec.toc !== false : Boolean(spec.toc);
    const built = await buildDocx(
      {
        ...spec,
        colors,
        toc: tocWanted && !tocInTemplate,
        titleInTemplate: layout.placeholders.has('title')
      },
      { forTemplate: true, setupOverride: layout.setup }
    );
    warnings = built.warnings;
    // An uploaded document (`spec.templateMode` is set by `templateFileId`)
    // that has no `{{content}}` marker is used for its look only: its old body
    // is cleared instead of having the new content appended to it.
    const mode = mergeModeOf(spec, layout);
    const date = spec.date || new Date().toISOString().slice(0, 10);
    let unresolved = [];
    buffer = await mergeIntoWordTemplate(built.buffer, template, {
      mode,
      onUnresolved: names => {
        unresolved = names;
      },
      values: {
        // The template's own fields first: a built-in placeholder wins.
        ...spec.fields,
        title: spec.title || '',
        subtitle: spec.subtitle || '',
        author: spec.author || '',
        date,
        year: yearOf(date),
        company: spec.company || ''
      },
      toc: tocWanted,
      tocTitle: labelsFor(spec.language).contents,
      updateFields: tocWanted,
      accent: layout.accent,
      properties: {
        title: spec.title,
        author: spec.author,
        subject: spec.subtitle,
        language: spec.language
      }
    });
    // An uploaded file's own placeholders get their values from `fields`; what is left is reported.
    if (spec.templateMode && unresolved.length)
      warnings = [...warnings, unfilledWarning(unresolved)];
  } else {
    ({ buffer, warnings } = await buildDocx(spec));
  }
  // Read the result back: a package that does not open is an error, not a
  // download.
  await assertWellFormed(await openPackage(buffer));
  return { buffer, meta: {}, warnings };
}

const hex = (value, fallback) =>
  /^#?[0-9a-f]{6}$/i.test(value || '') ? value.replace('#', '').toUpperCase() : fallback;

/**
 * Move an existing Word document into the document template's Word template
 * (or iHub's built-in design made from the brand), in the current thread (the
 * render worker calls this).
 *
 * @param {Object} spec - `title` (used when the document has none), `subtitle`,
 *   `author`, `company`, `date`, `language`, `fields`, `toc`, `colors`, `fonts`, `footer`.
 * @param {Object} assets
 * @param {Uint8Array} assets.document - The document to restyle.
 * @param {Uint8Array} [assets.wordTemplate]
 * @returns {Promise<{ buffer: Buffer, meta: { headings: number, listItems: number, tables: number }, warnings: string[] }>}
 */
export async function renderDocxRestyle(spec, assets = {}) {
  if (!assets.document) throw new Error('A Word document is required.');
  const template = assets.wordTemplate
    ? Buffer.from(assets.wordTemplate)
    : (await buildDocx({ ...spec, markdown: '{{content}}', showTitle: false })).buffer;
  const layout = await readWordTemplateLayout(template);
  const primary = hex(spec.colors?.primary, layout.accent || '1E3A8A');
  const content = await normalizeForTemplate(Buffer.from(assets.document), {
    setup: layout.setup,
    primary,
    accent: hex(spec.colors?.accent, primary),
    titleOnCover: layout.placeholders.has('title'),
    subtitleOnCover: layout.placeholders.has('subtitle'),
    tocInTemplate: layout.tocMarker && spec.toc !== false
  });
  const title = content.title || spec.title || '';
  const date = spec.date || new Date().toISOString().slice(0, 10);
  // A table of contents the author typed stays; a second one would repeat it.
  const toc = layout.tocMarker && spec.toc !== false && !content.typedContents;
  const buffer = await mergeIntoWordTemplate(content.buffer, template, {
    values: {
      ...spec.fields,
      title,
      subtitle: spec.subtitle || content.subtitle,
      author: spec.author || '',
      date,
      year: yearOf(date),
      company: spec.company || ''
    },
    toc,
    tocTitle: labelsFor(spec.language).contents,
    updateFields: toc,
    followPage: true,
    accent: primary,
    properties: { title, author: spec.author, language: spec.language }
  });
  return { buffer: await withoutSource(buffer), meta: content.meta, warnings: content.warnings };
}

/**
 * Change a Word document in the file itself, in the current thread (the render
 * worker calls this). See `editDocxInPlace.js`.
 */
export async function renderDocxEdit(spec, assets) {
  const result = await editDocxInPlace(spec, assets);
  return { ...result, buffer: await withoutSource(result.buffer) };
}

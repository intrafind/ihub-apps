// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getContentsPath } from '../../../utils/contentsPath.js';
import { atomicWriteFile, atomicWriteJSON } from '../../../utils/atomicWrite.js';
import { withFileLock } from '../../../utils/fileLock.js';
import { getLocalizedString } from '../../../utils/localize.js';
import logger from '../../../utils/logger.js';
import {
  ASSET_NAME_PATTERN,
  ASSET_SLOTS,
  MAX_TEMPLATE_FIELDS,
  TEMPLATE_ID_PATTERN,
  documentTemplateSchema,
  referencedAssets
} from '../../../validators/documentTemplateSchema.js';
import { checkTemplateAsset, TemplateAssetError } from './templateAssets.js';
import { fieldsGuide } from './templateFields.js';
import { pdfPageFromWordSetup, readThemeBrand, resolveBrand } from './themeBrand.js';

/**
 * Document templates: a company's corporate design, applied to every PDF,
 * Word and PowerPoint file iHub generates — by the `pdf`, `docx` and `pptx`
 * system skills and by the PDF export.
 *
 * Storage: `contents/document-templates/<id>/template.json` plus the files it
 * names (logo, fonts, letterhead, Word and PowerPoint templates). Admins
 * manage them in Admin → Document templates; the files are checked on upload
 * (`templateAssets.js`).
 *
 * Which template a document gets (`resolveTemplateId`):
 * 1. the app's `documentTemplate`, when it names an enabled template — the
 *    app's documents then always look that way;
 * 2. otherwise the one the model or the user picked;
 * 3. otherwise the template marked as default;
 * 4. otherwise none: the built-in look.
 */

const COMPONENT = 'DocumentTemplates';
const DIR_NAME = 'document-templates';
const CONFIG_FILE = 'template.json';
const LIST_TTL_MS = 5000;
const ASSET_CACHE_BYTES = 150 * 1024 * 1024;

export class DocumentTemplateError extends Error {
  /**
   * @param {string} message
   * @param {number} [status] - HTTP status for the admin API.
   */
  constructor(message, status = 400) {
    super(message);
    this.name = 'DocumentTemplateError';
    this.status = status;
  }
}

export function templatesDirectory() {
  return getContentsPath(DIR_NAME);
}

/**
 * A path inside a directory, refused when it would leave it. Ids and file
 * names are already restricted by their patterns; this is the boundary check
 * on top (the relative-path shape `utils/pathSecurity.js` uses).
 */
function inside(baseDir, name, message) {
  const base = path.resolve(baseDir);
  const relative = path.relative(base, path.resolve(base, name));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new DocumentTemplateError(message);
  }
  return path.join(base, relative);
}

function templateDirectory(id) {
  if (typeof id !== 'string' || !TEMPLATE_ID_PATTERN.test(id)) {
    throw new DocumentTemplateError('Invalid template id.');
  }
  return inside(templatesDirectory(), id, 'Invalid template id.');
}

function configPath(id) {
  return inside(templateDirectory(id), CONFIG_FILE, 'Invalid template id.');
}

function assetPath(id, name) {
  if (typeof name !== 'string' || !ASSET_NAME_PATTERN.test(name) || name === CONFIG_FILE) {
    throw new DocumentTemplateError('Invalid template file name.');
  }
  return inside(templateDirectory(id), name, 'Invalid template file name.');
}

let listCache = null;

function invalidate() {
  listCache = null;
}

async function readTemplateFile(id) {
  const file = configPath(id);
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const parsed = documentTemplateSchema.safeParse({ ...JSON.parse(raw), id });
  if (!parsed.success) {
    logger.warn('Ignoring an invalid document template', {
      component: COMPONENT,
      templateId: id,
      issues: parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`)
    });
    return null;
  }
  return parsed.data;
}

/**
 * Every valid template, sorted by id. Invalid ones are skipped with a warning.
 *
 * @param {Object} [options]
 * @param {boolean} [options.includeDisabled]
 * @returns {Promise<Object[]>}
 */
export async function listTemplates({ includeDisabled = false } = {}) {
  if (!listCache || listCache.expires < Date.now()) {
    let entries = [];
    try {
      entries = await fs.readdir(templatesDirectory(), { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const templates = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !TEMPLATE_ID_PATTERN.test(entry.name)) continue;
      try {
        const template = await readTemplateFile(entry.name);
        if (template) templates.push(template);
      } catch (error) {
        logger.warn('Could not read a document template', {
          component: COMPONENT,
          templateId: entry.name,
          error: error.message
        });
      }
    }
    templates.sort((a, b) => a.id.localeCompare(b.id));
    listCache = { templates, expires: Date.now() + LIST_TTL_MS };
  }
  return includeDisabled ? listCache.templates : listCache.templates.filter(t => t.enabled);
}

/**
 * One template, or null.
 *
 * @param {string} id
 * @param {Object} [options]
 * @param {boolean} [options.includeDisabled]
 * @returns {Promise<Object|null>}
 */
export async function getTemplate(id, { includeDisabled = false } = {}) {
  if (typeof id !== 'string' || !TEMPLATE_ID_PATTERN.test(id)) return null;
  const templates = await listTemplates({ includeDisabled });
  return templates.find(t => t.id === id) || null;
}

/**
 * The template a document gets (see the module comment).
 *
 * @param {Object} params
 * @param {Object} [params.app] - App config; its `documentTemplate` wins.
 * @param {string} [params.requested] - A template id the model or user
 *   picked; `default` means the default template.
 * @returns {Promise<{ id: string|null, pinned: boolean }>} `pinned` when the
 *   app fixes the template (nothing else may change it).
 */
export async function resolveTemplateId({ app, requested } = {}) {
  const templates = await listTemplates();
  const enabled = id => templates.some(t => t.id === id);
  if (typeof app?.documentTemplate === 'string' && enabled(app.documentTemplate)) {
    return { id: app.documentTemplate, pinned: true };
  }
  if (typeof requested === 'string' && requested !== 'default' && enabled(requested)) {
    return { id: requested, pinned: false };
  }
  return { id: templates.find(t => t.default)?.id || null, pinned: false };
}

/**
 * Templates for pickers (export dialog, the tools' `template` parameter).
 *
 * @param {string} [language]
 * @returns {Promise<Array<{ id: string, name: string, description: string, default: boolean }>>}
 */
export async function templateChoices(language = 'en') {
  return (await listTemplates()).map(t => ({
    id: t.id,
    name: getLocalizedString(t.name, language) || t.id,
    description: getLocalizedString(t.description, language) || '',
    default: Boolean(t.default)
  }));
}

/** The slide guides built so far, by what they depend on (template settings, file, language). */
const guideCache = new Map();
const GUIDE_CACHE_ENTRIES = 50;

/**
 * What the model is told about a template's slides: the text slots its
 * PowerPoint layouts have, where they are and how much text fits (see
 * `pptx/slideGuide.js`). Empty without a PowerPoint template.
 *
 * @param {Object} template - A template from {@link getTemplate}.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {boolean} [options.others] - Other templates can be chosen too.
 * @returns {Promise<string>}
 */
export async function slideGuideFor(
  template,
  { language = 'en', others = false, userUploads = false } = {}
) {
  const name = template?.pptx?.template;
  if (!name) return '';
  let stat;
  try {
    stat = await fs.stat(assetPath(template.id, name));
  } catch {
    return '';
  }
  const key = JSON.stringify([
    template.id,
    name,
    stat.mtimeMs,
    stat.size,
    language,
    others,
    userUploads,
    template.pptx?.layoutNotes || {}
  ]);
  if (guideCache.has(key)) return guideCache.get(key);
  let guide = '';
  try {
    const [{ analyzePowerpointTemplate }, { buildSlideGuide }] = await Promise.all([
      import('../pptx/pptxTemplate.js'),
      import('../pptx/slideGuide.js')
    ]);
    const analysis = await analyzePowerpointTemplate(await readAsset(template.id, name));
    guide = buildSlideGuide(analysis, {
      language,
      others,
      templateName: getLocalizedString(template.name, language) || template.id,
      userUploads,
      layoutNotes: template.pptx?.layoutNotes || {}
    });
  } catch (error) {
    logger.warn('The slides of a document template could not be described', {
      component: COMPONENT,
      templateId: template.id,
      error: error.message
    });
  }
  if (guideCache.size >= GUIDE_CACHE_ENTRIES) guideCache.delete(guideCache.keys().next().value);
  guideCache.set(key, guide);
  return guide;
}

/**
 * The document templates as the tools of the document skills see them in
 * an app: the one the app pins, or the choices, and what the model is told
 * about the slides of the template that applies (the pinned one, else the
 * default one).
 *
 * @param {Object} params
 * @param {Object} [params.app]
 * @param {string} [params.language]
 * @returns {Promise<{ pinned: { id: string, name: string } | null, choices: Array<Object>,
 *   defaultName: string|null, guides: { pptx: string, docx: string }, fieldsApply: boolean,
 *   brand: Object|null, brands: { docx: Object|null } }>} `guides.docx` describes the fields of the templates that can apply,
 *   `fieldsApply` says whether there are any (or an uploaded Word file can bring its own), and `brand` is what the template that applies
 *   gives its documents (null when it takes all of it from the neutral default); `brands.docx` is
 *   the brand of a Word document, which follows the Word theme first.
 */
export async function documentTemplateContext({ app, language = 'en' } = {}) {
  const all = await listTemplates();
  const choices = all.map(t => ({
    id: t.id,
    name: getLocalizedString(t.name, language) || t.id,
    description: getLocalizedString(t.description, language) || '',
    default: Boolean(t.default)
  }));
  const pinned = app?.documentTemplate ? choices.find(c => c.id === app.documentTemplate) : null;
  const applying = pinned || choices.find(c => c.default) || null;
  const template = applying ? await getTemplate(applying.id) : null;
  // Fields can be asked for in the templates that can apply: the pinned one, else every enabled one.
  const fieldTemplates = pinned ? all.filter(t => t.id === pinned.id) : all;
  const docxGuide = fieldsGuide(fieldTemplates, { language, single: Boolean(pinned) });
  const brand = template ? await resolveTemplateBrand(template) : null;
  // A Word document follows the Word theme first: its tools are told that brand.
  const wordBrand = template ? await resolveTemplateBrand(template, { first: 'word' }) : null;
  const shown = value =>
    value && Object.values(value.sources).some(source => source !== 'default') ? value : null;
  // Loaded here: the chat file code it comes with is not needed to read or write templates.
  const { userTemplateUploadsAllowed } = await import('../templateFiles.js');
  return {
    pinned: pinned ? { id: pinned.id, name: pinned.name } : null,
    choices,
    defaultName: choices.find(c => c.default)?.name || null,
    // Also for a Word file the user uploads: its own placeholders are filled from `fields`.
    fieldsApply: Boolean(docxGuide) || userTemplateUploadsAllowed(app),
    brand: shown(brand),
    brands: { docx: shown(wordBrand) },
    guides: {
      docx: docxGuide,
      pptx: template
        ? await slideGuideFor(template, {
            language,
            others: !pinned && choices.length > 1,
            userUploads: userTemplateUploadsAllowed(app)
          })
        : ''
    }
  };
}

// --- Assets -------------------------------------------------------------------

/** Asset bytes by absolute path, checked against size and mtime. */
const assetCache = new Map();
let assetCacheBytes = 0;

async function readAsset(id, name) {
  const file = assetPath(id, name);
  const stat = await fs.stat(file);
  const cached = assetCache.get(file);
  if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    assetCache.delete(file);
    assetCache.set(file, cached);
    return cached.data;
  }
  const data = await fs.readFile(file);
  // Another read of the same file may have cached it meanwhile.
  const previous = assetCache.get(file);
  if (previous) assetCacheBytes -= previous.size;
  assetCache.delete(file);
  assetCache.set(file, { data, mtimeMs: stat.mtimeMs, size: stat.size });
  assetCacheBytes += stat.size;
  for (const [key, entry] of assetCache) {
    if (assetCacheBytes <= ASSET_CACHE_BYTES) break;
    assetCache.delete(key);
    assetCacheBytes -= entry.size;
  }
  return data;
}

function extensionOf(name) {
  return path.extname(name).slice(1).toLowerCase();
}

async function optionalAsset(template, name, label) {
  if (!name) return null;
  try {
    return { name, extension: extensionOf(name), data: await readAsset(template.id, name) };
  } catch (error) {
    logger.warn('A document template file is missing', {
      component: COMPONENT,
      templateId: template.id,
      file: name,
      role: label,
      error: error.message
    });
    return null;
  }
}

/** What was read from a template file, by kind, path, modification time and size. */
const fileInfoCache = new Map();
const FILE_INFO_CACHE_ENTRIES = 50;

/**
 * Something read from a template's Word or PowerPoint file, kept until the
 * file changes, so that a document does not unpack the template again. A
 * file that cannot be read gives null and a warning: the brand then comes
 * from the next source.
 */
async function fileInfo(template, name, kind, read) {
  try {
    const file = assetPath(template.id, name);
    const stat = await fs.stat(file);
    const key = `${kind}:${file}:${stat.mtimeMs}:${stat.size}`;
    if (fileInfoCache.has(key)) {
      const hit = fileInfoCache.get(key);
      fileInfoCache.delete(key);
      fileInfoCache.set(key, hit);
      return hit;
    }
    const value = await read(await readAsset(template.id, name));
    fileInfoCache.set(key, value);
    while (fileInfoCache.size > FILE_INFO_CACHE_ENTRIES) {
      fileInfoCache.delete(fileInfoCache.keys().next().value);
    }
    return value;
  } catch (error) {
    logger.warn('A document template file could not be read', {
      component: COMPONENT,
      templateId: template.id,
      file: name,
      read: kind,
      error: error.message
    });
    return null;
  }
}

/**
 * The brand of a template: its colours, palette and fonts, each from the
 * template's own value, else the PowerPoint theme, else the Word theme, else
 * the neutral default (see `themeBrand.js`).
 *
 * The theme of the file of the format that is being made counts first: a
 * Word document follows the Word template's theme, everything else the
 * PowerPoint theme, whose accent colours are ordered for charts.
 *
 * @param {Object} template - A parsed template.
 * @param {Object} [options]
 * @param {'powerpoint'|'word'} [options.first] - The theme tried first.
 * @returns {Promise<ReturnType<typeof resolveBrand>>}
 */
export async function resolveTemplateBrand(template, { first = 'powerpoint' } = {}) {
  const sources = [
    ['powerpoint', 'pptx', template.pptx?.template],
    ['word', 'docx', template.docx?.template]
  ];
  if (first === 'word') sources.reverse();
  const found = await Promise.all(
    sources
      .filter(([, , name]) => name)
      .map(async ([source, format, name]) => {
        const brand = await fileInfo(template, name, `theme:${format}`, buffer =>
          readThemeBrand(buffer, format)
        );
        return brand ? { source, brand } : null;
      })
  );
  return resolveBrand({ brand: template.brand, themes: found.filter(Boolean) });
}

/**
 * The page of PDFs: margins `[left, top, right, bottom]` in points, format and
 * orientation. The margins are the template's own `pdf.margins`, else those of
 * the Word template's last section. Format and orientation come from the PDF
 * template's page (the page it was drawn for), else from that section. Nothing
 * is set without these files (and without own margins): the PDF engine's
 * default applies.
 *
 * @param {Object} template - A parsed template.
 * @returns {Promise<{ margins?: number[], size?: string, orientation?: string }>}
 */
export async function resolvePdfPage(template) {
  const own = template.pdf?.margins;
  const name = template.docx?.template;
  const [fromWord, fromPdf] = await Promise.all([
    name
      ? fileInfo(template, name, 'page', async buffer => {
          const { readWordTemplateLayout } = await import('../docx/wordTemplate.js');
          return pdfPageFromWordSetup((await readWordTemplateLayout(buffer)).setup);
        })
      : null,
    template.pdf?.template
      ? fileInfo(template, template.pdf.template, 'pdf-page', async buffer => {
          const { pdfTemplatePageFormat } = await import('../pdf/letterhead.js');
          return pdfTemplatePageFormat(buffer);
        })
      : null
  ]);
  return {
    ...fromWord,
    ...fromPdf,
    ...(own || fromWord?.margins ? { margins: own || fromWord.margins } : {})
  };
}

/** The PDF margins when neither the template nor its Word template sets any (the engine's default). */
export const DEFAULT_PDF_MARGINS = Object.freeze([50, 62, 50, 62]);

/**
 * What a template resolves to, for the admin page to show next to what the
 * admin set: the brand (colours, palette and fonts, each with its source) and
 * the page of PDFs (margins with their source).
 *
 * @param {Object} template - A parsed template.
 * @returns {Promise<{ brand: Object, pdf: { margins: number[], source: 'template'|'word'|'default',
 *   inherited: { margins: number[], source: 'word'|'default' }, size?: string, orientation?: string } }>}
 *   `pdf.inherited` is what the margins are without the template's own.
 */
export async function resolveTemplateSettings(template) {
  // What the margins would be without the template's own: the editor shows them
  // when the admin takes the own margins back.
  const [brand, page, inheritedPage] = await Promise.all([
    resolveTemplateBrand(template),
    resolvePdfPage(template),
    resolvePdfPage({ ...template, pdf: { ...template.pdf, margins: undefined } })
  ]);
  let source = 'default';
  if (template.pdf?.margins) source = 'template';
  else if (page.margins) source = 'word';
  return {
    brand,
    pdf: {
      margins: [...(page.margins || DEFAULT_PDF_MARGINS)],
      source,
      inherited: {
        margins: [...(inheritedPage.margins || DEFAULT_PDF_MARGINS)],
        source: inheritedPage.margins ? 'word' : 'default'
      },
      ...(page.size ? { size: page.size } : {}),
      ...(page.orientation ? { orientation: page.orientation } : {})
    }
  };
}

/**
 * A template with the files one output format needs.
 *
 * @param {string|Object} idOrTemplate - An enabled template's id, or a
 *   template itself (the admin's sample of a disabled one).
 * @param {'pdf'|'docx'|'pptx'} format
 * @returns {Promise<{ template: Object, assets: Object, brand: Object, pdfMargins?: number[] } | null>}
 *   `brand` is the resolved brand (`resolveTemplateBrand`); `pdfMargins` is set for PDFs.
 */
export async function loadTemplateBundle(idOrTemplate, format) {
  const template =
    typeof idOrTemplate === 'object' && idOrTemplate
      ? idOrTemplate
      : idOrTemplate
        ? await getTemplate(idOrTemplate)
        : null;
  if (!template) return null;
  const assets = {};
  if (format === 'docx') {
    assets.wordTemplate = await optionalAsset(template, template.docx.template, 'wordTemplate');
  } else if (format === 'pptx') {
    assets.powerpointTemplate = await optionalAsset(
      template,
      template.pptx.template,
      'powerpointTemplate'
    );
  } else if (format === 'pdf') {
    const pdfTemplate = await optionalAsset(template, template.pdf?.template, 'pdfTemplate');
    if (pdfTemplate) assets.pdfTemplate = pdfTemplate;
  }
  return {
    template,
    assets,
    brand: await resolveTemplateBrand(template, {
      first: format === 'docx' ? 'word' : 'powerpoint'
    }),
    ...(format === 'pdf' ? { pdfPage: await resolvePdfPage(template) } : {})
  };
}

// --- Admin writes -----------------------------------------------------------

function lockPath() {
  return path.join(templatesDirectory(), '.lock');
}

async function locked(fn) {
  await fs.mkdir(templatesDirectory(), { recursive: true });
  try {
    return await withFileLock(lockPath(), fn);
  } finally {
    invalidate();
  }
}

async function assetExists(id, name) {
  try {
    return (await fs.stat(assetPath(id, name))).isFile();
  } catch {
    return false;
  }
}

/** Clear `default` on every other template, read from disk under the lock. */
async function clearOtherDefaults(id) {
  for (const entry of await fs.readdir(templatesDirectory(), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === id || !TEMPLATE_ID_PATTERN.test(entry.name)) {
      continue;
    }
    const other = await readTemplateFile(entry.name);
    if (other?.default) await atomicWriteJSON(configPath(other.id), { ...other, default: false });
  }
}

/**
 * A template with the file references of the stored one. Files are only
 * ever set by the upload and remove calls; a settings save — perhaps from an
 * editor opened before an upload — never adds, drops or swaps them.
 */
function withStoredFiles(template, stored) {
  const next = structuredClone(template);
  const set = (section, key, value) => {
    if (value) next[section][key] = value;
    else delete next[section][key];
  };
  set('docx', 'template', stored?.docx?.template);
  set('pptx', 'template', stored?.pptx?.template);
  set('pdf', 'template', stored?.pdf?.template);
  return next;
}

function validate(input, id) {
  const parsed = documentTemplateSchema.safeParse({ ...input, id });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DocumentTemplateError(
      `${issue.path.join('.') || 'template'}: ${issue.message}`.slice(0, 300)
    );
  }
  return parsed.data;
}

/**
 * Create or replace a template's settings. Files are uploaded and removed
 * separately (`saveTemplateAsset`, `removeTemplateAsset`); the file
 * references stay as stored.
 *
 * @param {string} id
 * @param {Object} input
 * @param {Object} [options]
 * @param {boolean} [options.create] - Fail when the template exists.
 * @returns {Promise<Object>} The saved template.
 */
export async function saveTemplate(id, input, { create = false } = {}) {
  const requested = validate(input, id);
  return locked(async () => {
    const dir = templateDirectory(id);
    const exists = await fs
      .stat(configPath(id))
      .then(() => true)
      .catch(() => false);
    if (create && exists) {
      throw new DocumentTemplateError(`A template "${id}" already exists.`, 409);
    }
    if (!create && !exists) throw new DocumentTemplateError('Template not found.', 404);
    const stored = exists ? await readTemplateFile(id) : null;
    // A stored file that does not parse keeps the references sent with the
    // save (the files are not removed for a typo in template.json).
    const template =
      exists && !stored ? requested : validate(withStoredFiles(requested, stored), id);
    for (const name of referencedAssets(template)) {
      if (!(await assetExists(id, name))) {
        throw new DocumentTemplateError(`The file "${name}" is not uploaded.`);
      }
    }
    await fs.mkdir(dir, { recursive: true });
    if (template.default) await clearOtherDefaults(id);
    await atomicWriteJSON(configPath(id), template);
    await removeUnusedAssets(id, template);
    logger.info(create ? 'Document template created' : 'Document template saved', {
      component: COMPONENT,
      templateId: id
    });
    return template;
  });
}

async function removeUnusedAssets(id, template) {
  const used = new Set([CONFIG_FILE, ...referencedAssets(template)]);
  const dir = templateDirectory(id);
  for (const name of await fs.readdir(dir)) {
    if (used.has(name) || !ASSET_NAME_PATTERN.test(name)) continue;
    await fs.rm(assetPath(id, name), { force: true });
  }
}

/**
 * Delete a template and its files.
 *
 * @param {string} id
 */
export async function deleteTemplate(id) {
  await locked(async () => {
    const dir = templateDirectory(id);
    try {
      await fs.stat(configPath(id));
    } catch {
      throw new DocumentTemplateError('Template not found.', 404);
    }
    await fs.rm(dir, { recursive: true, force: true });
    logger.info('Document template deleted', { component: COMPONENT, templateId: id });
  });
}

/**
 * The fields a Word template adds to a template: every custom placeholder of
 * the file that the template does not declare yet, as an optional field. A
 * file that would take the template past the limit is refused, with the names
 * that do not fit, so that no placeholder is silently left undeclared.
 *
 * @param {Object} template - The template as it is (its `fields`).
 * @param {string[]} placeholders - The custom placeholders of the Word template.
 * @returns {Object<string, Object>} The template's fields with the new ones.
 */
function withDeclaredFields(template, placeholders) {
  const fields = { ...template.fields };
  const added = placeholders.filter(name => !Object.hasOwn(fields, name));
  const room = MAX_TEMPLATE_FIELDS - Object.keys(fields).length;
  if (added.length > room) {
    const over = added.slice(Math.max(room, 0));
    throw new DocumentTemplateError(
      `The Word template has more placeholders than a template may have fields (${MAX_TEMPLATE_FIELDS}). These do not fit: ${over.join(', ')}.`
    );
  }
  for (const name of added) fields[name] = {};
  return fields;
}

/**
 * Store an uploaded file in a template slot and point the template at it. A
 * Word template's own placeholders (`{{department}}`) are declared as fields.
 *
 * @param {string} id
 * @param {Object} params
 * @param {string} params.slot - A key of `ASSET_SLOTS`.
 * @param {Buffer} params.data
 * @param {string} params.originalName - For the extension.
 * @returns {Promise<{ template: Object, file: string, info: Object }>}
 */
export async function saveTemplateAsset(id, { slot, data, originalName }) {
  const extension = extensionOf(String(originalName || ''));
  let info;
  try {
    info = await checkTemplateAsset(slot, data, extension);
  } catch (error) {
    if (error instanceof TemplateAssetError) throw new DocumentTemplateError(error.message);
    throw error;
  }
  return locked(async () => {
    const current = await readTemplateFile(id);
    if (!current) throw new DocumentTemplateError('Template not found.', 404);
    const next = structuredClone(current);
    const name = `${ASSET_SLOTS[slot].baseName}.${extension}`;
    if (slot === 'wordTemplate') {
      next.docx.template = name;
      next.fields = withDeclaredFields(next, info.customFields || []);
    } else if (slot === 'powerpointTemplate') next.pptx.template = name;
    else if (slot === 'pdfTemplate') next.pdf.template = name;
    const template = validate(next, id);
    await atomicWriteFile(assetPath(id, name), data, null);
    await atomicWriteJSON(configPath(id), template);
    await removeUnusedAssets(id, template);
    logger.info('Document template file uploaded', {
      component: COMPONENT,
      templateId: id,
      slot,
      file: name,
      bytes: data.length
    });
    return { template, file: name, info };
  });
}

/**
 * Remove a file from a template slot. The fields stay declared.
 *
 * @param {string} id
 * @param {Object} params
 * @param {string} params.slot
 * @returns {Promise<Object>} The template.
 */
export async function removeTemplateAsset(id, { slot }) {
  return locked(async () => {
    const current = await readTemplateFile(id);
    if (!current) throw new DocumentTemplateError('Template not found.', 404);
    const next = structuredClone(current);
    if (slot === 'wordTemplate') delete next.docx.template;
    else if (slot === 'powerpointTemplate') delete next.pptx.template;
    else if (slot === 'pdfTemplate') delete next.pdf.template;
    else throw new DocumentTemplateError(`Unknown template file slot "${slot}".`);
    const template = validate(next, id);
    await atomicWriteJSON(configPath(id), template);
    await removeUnusedAssets(id, template);
    return template;
  });
}

/**
 * Bytes of a template file, for the admin page (re-analysis).
 *
 * @param {string} id
 * @param {string} name
 * @returns {Promise<Buffer>}
 */
export async function readTemplateAsset(id, name) {
  const template = await getTemplate(id, { includeDisabled: true });
  if (!template || !referencedAssets(template).includes(name)) {
    throw new DocumentTemplateError('File not found.', 404);
  }
  return readAsset(id, name);
}

/** Forget cached lists and files (tests). */
export function clearTemplateCaches() {
  invalidate();
  assetCache.clear();
  fileInfoCache.clear();
  assetCacheBytes = 0;
}

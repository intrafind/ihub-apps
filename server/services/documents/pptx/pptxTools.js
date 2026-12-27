// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import logger from '../../../utils/logger.js';
import {
  assertSpecSize,
  optionalString,
  parseStructured,
  toolFailure
} from '../documentToolHelpers.js';
import {
  applySettings,
  applyTextEditsToStrings,
  editableSourceOf,
  editResultOf,
  embedSource,
  textEditsOf,
  toolArgsOf
} from '../editableSource.js';
import { GeneratedFileError, holdGeneratedFile } from '../generatedFiles.js';
import { DocumentGenerationError, renderInWorker } from '../renderService.js';
import { CREATE_PPTX_TOOL } from './pptxToolDefinitions.js';
import { applySlideChanges } from './pptxEdit.js';
import { applyTemplateToPptxSpec, templateBundleFor } from '../templates/applyTemplate.js';
import {
  loadUploadedFileOriginal,
  PDF_FILE_MIME,
  PPTX_FILE_MIME,
  userTemplateUploadsAllowed
} from '../templateFiles.js';

export const PPTX_TEMPLATE_MODES = Object.freeze(['styles_only', 'append']);

/**
 * The tool the `pptx` system skill brings (see `server/systemSkills/pptx`):
 * `create_pptx` builds a presentation on the app's slide template and hands
 * it to the chat as a generated file.
 */

export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/**
 * Turn `create_pptx` arguments into a presentation spec.
 *
 * @param {Object} args
 * @returns {Object}
 */
export function pptxSpecFromToolArgs(args) {
  const slides = parseStructured(args.slides, 'slides', 'a JSON array of slides');
  if (!Array.isArray(slides) || slides.length === 0) {
    throw new DocumentGenerationError(
      '"slides" must be a non-empty JSON array of slides.',
      'invalid'
    );
  }
  const spec = {
    title: optionalString(args.title, 300),
    author: optionalString(args.author, 200),
    language: optionalString(args.language, 20),
    slides,
    footer: optionalString(args.footer, 200),
    slideNumbers: args.slideNumbers !== false,
    brand: {
      primaryColor: optionalString(args.primaryColor, 20),
      aspectRatio: args.aspectRatio === '4:3' ? '4:3' : '16:9'
    }
  };
  assertSpecSize(spec);
  return spec;
}

/**
 * Render a presentation spec in the render worker, with the template applied.
 *
 * @param {Object} spec
 * @param {Object} [options]
 * @param {Object} [options.app]
 * @param {string} [options.template] - Requested template id.
 * @returns {Promise<{ buffer: Buffer, slides: number, warnings: string[], templateId: string|null }>}
 */
export async function createPptx(spec, { app, template, templateFile = null } = {}) {
  const bundle = await templateBundleFor({ format: 'pptx', app, requested: template });
  const applied = applyTemplateToPptxSpec(spec, bundle);
  if (templateFile?.buffer) {
    // The user's own deck: its master, layouts and theme build the slides. The
    // admin brand settings (colours, fonts) only describe the built-in
    // template, so they are left out of the way.
    applied.assets = { powerpointTemplate: templateFile.buffer };
    applied.spec = {
      ...applied.spec,
      templateMode: templateFile.mode === 'append' ? 'append' : 'styles_only',
      // The admin's notes are about the company template's layouts, not this deck's.
      hiddenLayouts: []
    };
    applied.templateId = null;
  }
  const started = Date.now();
  const { buffer, meta, warnings } = await renderInWorker('pptx', {
    spec: applied.spec,
    assets: applied.assets
  });
  logger.info('Presentation generated', {
    component: 'PptxService',
    slides: meta.slides,
    bytes: buffer.length,
    template: applied.templateId,
    durationMs: Date.now() - started
  });
  return { buffer, slides: meta.slides, warnings, templateId: applied.templateId };
}

/**
 * `restyle_pptx`: move a presentation the user uploaded onto the document
 * template's slide master and layouts and hand the result to the chat. The
 * deck's content is carried over, not rebuilt from text.
 *
 * @param {Object} params - Tool arguments plus the trusted context (`user`,
 *   `chatId`, `appConfig`).
 * @returns {Promise<Object>}
 */
export async function runRestylePptx(params) {
  try {
    const uploaded = await loadUploadedFileOriginal({
      fileId: params.fileId,
      mimeTypes: [PPTX_FILE_MIME],
      user: params.user,
      chatId: params.chatId,
      parameter: 'fileId'
    });
    const bundle = await templateBundleFor({
      format: 'pptx',
      app: params.appConfig,
      requested: params.template
    });
    const applied = applyTemplateToPptxSpec({ slides: [], brand: {} }, bundle);
    const started = Date.now();
    const { buffer, meta, warnings } = await renderInWorker('pptxRestyle', {
      spec: {
        brand: applied.spec.brand,
        footer: applied.spec.footer,
        // Slide numbers go where the template's layout has a slide-number placeholder.
        slideNumbers: applied.spec.slideNumbers !== false,
        title: uploaded.name.replace(/\.pptx$/i, ''),
        author: applied.spec.author
      },
      assets: {
        deck: uploaded.buffer,
        powerpointTemplate: applied.assets?.powerpointTemplate
      }
    });
    logger.info('Presentation restyled', {
      component: 'PptxService',
      slides: meta.slides,
      bytes: buffer.length,
      template: applied.templateId,
      durationMs: Date.now() - started
    });
    const target = applied.templateId
      ? `onto the "${applied.templateId}" document template`
      : "onto iHub's built-in slide design";
    const file = holdGeneratedFile({
      user: params.user,
      chatId: params.chatId,
      data: buffer,
      mimeType: PPTX_MIME,
      name: params.filename || uploaded.name.replace(/\.pptx$/i, ''),
      meta: { slides: meta.slides }
    });
    return {
      success: true,
      file,
      files: [file],
      ...(applied.templateId ? { template: applied.templateId } : {}),
      ...(warnings.length ? { warnings } : {}),
      message: `Moved "${uploaded.name}" (${meta.slides} slide${meta.slides === 1 ? '' : 's'}) ${target} and created "${file.name}". Pictures, charts, tables and speaker notes were kept; slide backgrounds and the old master were dropped. The user sees a download card for it in the chat — do not add a link.`
    };
  } catch (error) {
    return toolFailure(error, 'The presentation could not be restyled.');
  }
}

/**
 * `create_pptx`: build the presentation and hand it to the chat.
 *
 * @param {Object} params - Tool arguments plus the trusted context (`user`,
 *   `chatId`, `appConfig`).
 * @returns {Promise<Object>}
 */
export async function runCreatePptx(params) {
  try {
    const spec = pptxSpecFromToolArgs(params);
    const extraWarnings = [];
    let templateFile = null;
    if (params.templateFileId) {
      if (params.templateMode && !PPTX_TEMPLATE_MODES.includes(params.templateMode)) {
        throw new DocumentGenerationError(
          `"templateMode" must be one of: ${PPTX_TEMPLATE_MODES.join(', ')}.`,
          'invalid'
        );
      }
      if (userTemplateUploadsAllowed(params.appConfig)) {
        const uploaded = await loadUploadedFileOriginal({
          fileId: params.templateFileId,
          mimeTypes: [PPTX_FILE_MIME],
          user: params.user,
          chatId: params.chatId
        });
        templateFile = {
          buffer: uploaded.buffer,
          mode: params.templateMode || 'styles_only',
          name: uploaded.name
        };
      } else {
        extraWarnings.push(
          'This app uses a fixed corporate document template, so the uploaded deck was not used as a template.'
        );
      }
    }
    const {
      buffer,
      slides,
      warnings: renderWarnings,
      templateId
    } = await createPptx(spec, {
      app: params.appConfig,
      template: params.template,
      templateFile
    });
    const warnings = [...extraWarnings, ...renderWarnings];
    const file = holdGeneratedFile({
      user: params.user,
      chatId: params.chatId,
      // Appended to an uploaded deck, the slides here are only part of the
      // file: no source, so an edit cannot miscount the slides.
      data:
        templateFile?.mode === 'append'
          ? buffer
          : await embedSource(buffer, 'pptx', {
              tool: CREATE_PPTX_TOOL.id,
              args: toolArgsOf(params, CREATE_PPTX_TOOL)
            }),
      mimeType: PPTX_MIME,
      name: params.filename || params.title,
      meta: { slides }
    });
    return {
      success: true,
      file,
      // Picked up by the chat tool seam, which streams the bytes to the
      // chat's download card. The result itself never carries them.
      files: [file],
      ...(templateId ? { template: templateId } : {}),
      ...(templateFile ? { templateFile: templateFile.name } : {}),
      ...(warnings.length ? { warnings } : {}),
      message: `Created the presentation "${file.name}" (${slides} slide${slides === 1 ? '' : 's'})${templateId ? ` on the "${templateId}" document template` : ''}${templateFile ? ` on the master and layouts of the uploaded "${templateFile.name}"` : ''}. The user sees a download card for it in the chat — do not add a link.`
    };
  } catch (error) {
    return toolFailure(error, 'The presentation could not be created.');
  }
}

/** What `set` may change on a presentation: every argument but its content and name. */
const SETTINGS = Object.keys(CREATE_PPTX_TOOL.parameters.properties).filter(
  key => !['slides', 'filename'].includes(key)
);

/**
 * `edit_pptx`: change a presentation this chat made — operations on its stored
 * `slides`, exact text replacements in its texts, new settings — and build it
 * again under the same name.
 *
 * @param {Object} params - `filename`, `changes`, `edits`, `set`, plus the trusted context.
 * @returns {Promise<Object>}
 */
export async function runEditPptx(params) {
  try {
    const edits = textEditsOf(params.edits, {
      required: false,
      rewriteHint: 'use "changes" or create the deck again with create_pptx'
    });
    if (params.changes === undefined && !edits.length && params.set === undefined) {
      throw new GeneratedFileError(
        'Give "changes" (slide operations), "edits" (text replacements), "set" (settings), or a combination.',
        'invalid'
      );
    }
    const { name, args } = await editableSourceOf(params, {
      tool: CREATE_PPTX_TOOL.id,
      extension: /\.pptx$/i,
      what: 'presentation'
    });
    const next = applySettings(args, params.set, SETTINGS);
    const current = parseStructured(args.slides, 'slides', 'a JSON array') || [];
    let slides = applySlideChanges(current, params.changes);
    if (edits.length) {
      slides = applyTextEditsToStrings(slides, edits, {
        readHint: 'read the deck with chat_artifacts_read, which returns its slides as JSON'
      });
    }
    next.slides = slides;
    if (JSON.stringify(next) === JSON.stringify({ ...args, slides: current })) {
      throw new GeneratedFileError('The changes change nothing.', 'invalid');
    }
    const result = await runCreatePptx({
      ...next,
      filename: name,
      user: params.user,
      chatId: params.chatId,
      appConfig: params.appConfig
    });
    const parsedChanges = parseStructured(params.changes, 'changes', 'a list') || [];
    return editResultOf(result, parsedChanges.length + edits.length + (params.set ? 1 : 0));
  } catch (error) {
    return toolFailure(error, 'The presentation could not be changed.');
  }
}

/** Most pages `view_pdf_pages` shows in one call: one image of two rows of two. */
export const VIEW_PDF_MAX_PAGES = 4;

/**
 * The page numbers asked for: "1-4", "5,7", "3", a number or a list of them;
 * the first {@link VIEW_PDF_MAX_PAGES} pages when nothing is asked.
 *
 * @param {*} value
 * @param {string} [parameter='pages'] - The parameter's name, for messages.
 * @returns {number[]} Unique, in the order asked, at most {@link VIEW_PDF_MAX_PAGES}.
 * @throws {GeneratedFileError} `invalid` when the value names no page.
 */
export function pageNumbersOf(value, parameter = 'pages') {
  if (value === undefined || value === null || value === '') {
    return Array.from({ length: VIEW_PDF_MAX_PAGES }, (_, i) => i + 1);
  }
  const parts = Array.isArray(value) ? value.map(String) : String(value).split(',');
  const numbers = [];
  for (const part of parts) {
    const range = /^\s*(\d{1,4})\s*(?:[-–]\s*(\d{1,4})\s*)?$/.exec(part);
    if (!range) {
      throw new GeneratedFileError(
        `"${parameter}" must name ${parameter} like "1-4", "5,7" or "3", not "${String(part).slice(0, 20)}".`,
        'invalid'
      );
    }
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : from;
    for (let page = from; page <= to && numbers.length <= VIEW_PDF_MAX_PAGES; page += 1) {
      if (page >= 1 && !numbers.includes(page)) numbers.push(page);
    }
  }
  if (!numbers.length)
    throw new GeneratedFileError(
      `"${parameter}" names no ${parameter.replace(/s$/, '')}.`,
      'invalid'
    );
  return numbers.slice(0, VIEW_PDF_MAX_PAGES);
}

/** Page numbers as text: `1–4`, `2, 5`. */
export const pageList = numbers =>
  numbers.length > 2 && numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1)
    ? `${numbers[0]}–${numbers[numbers.length - 1]}`
    : numbers.join(', ');

/**
 * `view_pdf_pages`: pages of a PDF the user uploaded, as one image for the
 * model (the image-lift seam turns `imageData` into a vision message), so it
 * sees the design of a document it is asked to recreate. Rendered in the
 * extraction pool's thread, as the file is the user's.
 *
 * @param {Object} params - Tool arguments plus the trusted context (`user`, `chatId`).
 * @returns {Promise<Object>}
 */
export async function runViewPdfPages(params) {
  try {
    const asked = pageNumbersOf(params.pages);
    const uploaded = await loadUploadedFileOriginal({
      fileId: params.fileId,
      mimeTypes: [PDF_FILE_MIME],
      user: params.user,
      chatId: params.chatId,
      parameter: 'fileId'
    });
    const { renderPdfPageSheet } = await import('../../projects/extractionPool.js');
    const sheet = await renderPdfPageSheet(uploaded.buffer, asked);
    if (!sheet.rendered.length) {
      return {
        success: false,
        error: `"${uploaded.name}" has ${sheet.pages} page${sheet.pages === 1 ? '' : 's'}; there is no page ${pageList(asked)}.`
      };
    }
    const shown = pageList(sheet.rendered);
    const next = sheet.rendered[sheet.rendered.length - 1] + 1;
    const last = Math.min(sheet.pages, next + VIEW_PDF_MAX_PAGES - 1);
    const more =
      next <= sheet.pages
        ? ` Call it again with pages "${next === last ? next : `${next}-${last}`}" for the next ones.`
        : '';
    const message = `Page${sheet.rendered.length === 1 ? '' : 's'} ${shown} of ${sheet.pages} of "${uploaded.name}"${sheet.rendered.length > 1 ? ', two a row, left to right and top to bottom' : ''}.${more}`;
    return {
      success: true,
      pages: sheet.rendered,
      pageCount: sheet.pages,
      message,
      imageData: {
        type: 'image',
        base64: sheet.base64,
        format: 'image/png',
        filename: `${uploaded.name} — page${sheet.rendered.length === 1 ? '' : 's'} ${shown} of ${sheet.pages}`,
        // The model gets the picture instead of this result: the hint goes with it.
        note: message
      }
    };
  } catch (error) {
    const failure = toolFailure(error, 'The PDF pages could not be shown.');
    if (failure.error === 'The PDF pages could not be shown.') {
      // Not the model's mistake: a PDF pdfium cannot read, or the extraction thread failed.
      logger.warn('PDF pages could not be rendered', {
        component: 'PptxService',
        errorType: error?.code || error?.name || 'Error'
      });
    }
    return failure;
  }
}

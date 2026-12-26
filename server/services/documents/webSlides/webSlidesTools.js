// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import logger from '../../../utils/logger.js';
import {
  WEB_SLIDES_EXTENSION,
  WEB_SLIDES_MEDIA_TYPE,
  WEB_SLIDES_TOOL,
  parseWebSlides,
  webSlidesText
} from '../../../../shared/webSlides.js';
import { assertSpecSize, toolFailure } from '../documentToolHelpers.js';
import { chatFileToEdit, editResultOf, embedSource, toolArgsOf } from '../editableSource.js';
import { GeneratedFileError, holdGeneratedFile } from '../generatedFiles.js';
import { DocumentGenerationError, renderInWorker } from '../renderService.js';
import { applyTemplateToPptxSpec, templateBundleFor } from '../templates/applyTemplate.js';
import { changedDeck } from '../pptx/pptxEdit.js';
import { CREATE_PPTX_TOOL } from '../pptx/pptxToolDefinitions.js';
import { createPptx, pptxSpecFromToolArgs } from '../pptx/pptxTools.js';
import { CREATE_WEB_SLIDES_TOOL } from './webSlidesToolDefinitions.js';

/**
 * The tools the `web-slides` system skill brings (see `server/systemSkills/web-slides`):
 * `create_web_slides` lays a deck out in the company's slide design and hands it to the chat
 * as a web deck (`shared/webSlides.js`), which iHub Slides shows; `edit_web_slides` changes it.
 */

/** The arguments of a web deck a PowerPoint file has no place for. */
const WEB_ONLY = ['transition', 'reveal'];

/** `value` without the fields only a web deck has. */
function withoutWebFields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const rest = { ...value };
  for (const key of WEB_ONLY) delete rest[key];
  return rest;
}

/** The arguments of a web deck as `create_pptx` takes them. */
export function pptxArgsOf(args) {
  return { ...withoutWebFields(args), slides: args.slides.map(withoutWebFields) };
}

/**
 * `create_web_slides`: lay the deck out and hand it to the chat.
 *
 * @param {Object} params - Tool arguments plus the trusted context (`user`,
 *   `chatId`, `appConfig`).
 * @returns {Promise<Object>}
 */
export async function runCreateWebSlides(params) {
  try {
    const given = toolArgsOf(params, CREATE_WEB_SLIDES_TOOL);
    // `slides` may come as JSON with its last brackets missing: it is stored as the list it is.
    const args = { ...given, slides: pptxSpecFromToolArgs(given).slides };
    const spec = pptxSpecFromToolArgs(pptxArgsOf(args));
    assertSpecSize(spec);
    const bundle = await templateBundleFor({
      format: 'pptx',
      app: params.appConfig,
      requested: params.template
    });
    const applied = applyTemplateToPptxSpec(spec, bundle);
    const started = Date.now();
    const { buffer, meta, warnings } = await renderInWorker('webSlides', {
      spec: applied.spec,
      assets: applied.assets
    });
    const { theme, look } = JSON.parse(buffer.toString('utf8'));
    const data = Buffer.from(
      webSlidesText({ args, theme, look, template: applied.templateId }),
      'utf8'
    );
    logger.info('Web slides generated', {
      component: 'WebSlidesService',
      slides: meta.slides,
      bytes: data.length,
      template: applied.templateId,
      durationMs: Date.now() - started
    });
    const file = holdGeneratedFile({
      user: params.user,
      chatId: params.chatId,
      data,
      mimeType: WEB_SLIDES_MEDIA_TYPE,
      name: params.filename || params.title,
      meta: { slides: meta.slides }
    });
    return {
      success: true,
      file,
      // Picked up by the chat tool seam, which stores the deck with the chat.
      files: [file],
      ...(applied.templateId ? { template: applied.templateId } : {}),
      ...(warnings.length ? { warnings } : {}),
      message: `Created the web deck "${file.name}" (${meta.slides} slide${meta.slides === 1 ? '' : 's'})${applied.templateId ? ` in the design of the "${applied.templateId}" document template` : ''}. The user opens and presents it from its card in the chat, and can download it as a web page or as PowerPoint there. Do not add a link.`
    };
  } catch (error) {
    return toolFailure(error, 'The web slides could not be created.');
  }
}

/** What `set` may change on a web deck: every argument but its content and name. */
const SETTINGS = Object.keys(CREATE_WEB_SLIDES_TOOL.parameters.properties).filter(
  key => !['slides', 'filename'].includes(key)
);

/** The stored web deck an edit call names. */
async function webDeckToEdit(params) {
  const { name, data } = await chatFileToEdit(params);
  const deck = parseWebSlides(data.toString('utf8'));
  if (!deck) {
    throw new GeneratedFileError(
      `"${name}" is not a web deck. This tool changes only .${WEB_SLIDES_EXTENSION} files ${WEB_SLIDES_TOOL} made.`,
      'invalid'
    );
  }
  // The template the deck was laid out on, also when it was only the default at that time.
  const args = deck.template ? { ...deck.args, template: deck.template } : deck.args;
  return { name, args };
}

/**
 * `edit_web_slides`: change a web deck this chat made and store it again under the same name.
 *
 * @param {Object} params - `filename`, `changes`, `edits`, `set`, plus the trusted context.
 * @returns {Promise<Object>}
 */
export async function runEditWebSlides(params) {
  try {
    const { name, args, edited } = await changedDeck(params, {
      tool: WEB_SLIDES_TOOL,
      settings: SETTINGS,
      load: () => webDeckToEdit(params)
    });
    const result = await runCreateWebSlides({
      ...args,
      filename: name,
      user: params.user,
      chatId: params.chatId,
      appConfig: params.appConfig
    });
    return editResultOf(result, edited);
  } catch (error) {
    return toolFailure(error, 'The web slides could not be changed.');
  }
}

/**
 * A web deck as a PowerPoint file, on the template it was laid out on. The file carries its
 * slides like one `create_pptx` made, so iHub Slides shows it and `edit_pptx` can change it.
 *
 * @param {Buffer} data - The web deck.
 * @returns {Promise<Buffer>}
 * @throws {DocumentGenerationError} when the file is not a web deck, or cannot be built.
 */
export async function pptxOfWebSlides(data) {
  const deck = parseWebSlides(data.toString('utf8'));
  if (!deck) throw new DocumentGenerationError('The file is not a web deck.', 'invalid');
  const args = pptxArgsOf(deck.args);
  const template = deck.template || args.template;
  const { buffer } = await createPptx(pptxSpecFromToolArgs(args), { template });
  return embedSource(buffer, 'pptx', {
    tool: CREATE_PPTX_TOOL.id,
    args: { ...args, ...(template ? { template } : {}) }
  });
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedString } from '../../../utils/localize.js';
import logger from '../../../utils/logger.js';
import {
  assertSpecSize,
  optionalString,
  parseStructured,
  toolFailure
} from '../documentToolHelpers.js';
import {
  applySettings,
  applyTextEdits,
  editableSourceOf,
  chatFileToEdit,
  editResultOf,
  embedSource,
  readSource,
  textEditsOf,
  toolArgsOf
} from '../editableSource.js';
import { GeneratedFileError, holdGeneratedFile } from '../generatedFiles.js';
import { DocumentGenerationError, renderInWorker } from '../renderService.js';
import { applyTemplateToDocxSpec, templateBundleFor } from '../templates/applyTemplate.js';
import { givenFieldsOf, resolveFieldValues } from '../templates/templateFields.js';
import {
  DOCX_FILE_MIME,
  loadUploadedFileOriginal,
  userTemplateUploadsAllowed
} from '../templateFiles.js';
import { CREATE_DOCX_TOOL } from './docxToolDefinitions.js';
import { WORD_TEMPLATE_MODES } from './wordTemplate.js';

/**
 * The tool the `docx` system skill brings (see `server/systemSkills/docx`):
 * `create_docx` renders a Word document from Markdown, in the app's document
 * template, and hands it to the chat as a generated file. The file carries its
 * arguments (see `editableSource.js`), so `edit_docx` can change the Markdown
 * and render it again.
 */

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Turn `create_docx` arguments into a document spec.
 *
 * @param {Object} args
 * @returns {import('./buildDocx.js').DocxSpec}
 */
export function docxSpecFromToolArgs(args) {
  const spec = {
    title: optionalString(args.title, 300),
    subtitle: optionalString(args.subtitle, 300),
    author: optionalString(args.author, 200),
    // The cover page and the {date} placeholders share one date, today by default.
    date: optionalString(args.date, 100) || new Date().toISOString().slice(0, 10),
    showTitle: args.showTitle !== false,
    language: optionalString(args.language, 20),
    markdown: typeof args.markdown === 'string' ? args.markdown : '',
    coverPage: args.coverPage === true,
    // Unset leaves the table of contents to the template: one at `{{toc}}`, none otherwise.
    toc: typeof args.toc === 'boolean' ? args.toc : undefined,
    fields: givenFieldsOf(args.fields),
    header: optionalString(args.header, 300),
    footer: optionalString(args.footer, 300),
    pageNumbers: args.pageNumbers !== false,
    page: { size: args.pageSize, orientation: args.orientation },
    colors: {
      primary: optionalString(args.primaryColor, 20),
      accent: optionalString(args.accentColor, 20)
    },
    fonts: { body: optionalString(args.font, 64) }
  };
  assertSpecSize(spec);
  return spec;
}

/**
 * Render a Word document spec in the render worker, with the template applied.
 *
 * @param {Object} spec
 * @param {Object} [options]
 * @param {Object} [options.app]
 * @param {string} [options.template] - Requested template id.
 * @returns {Promise<{ buffer: Buffer, warnings: string[], templateId: string|null }>}
 */
export async function createDocx(
  spec,
  { app, template, templateFile = null, askForFields = false } = {}
) {
  const bundle = await templateBundleFor({ format: 'docx', app, requested: template });
  // An uploaded document replaces the template, and so its fields.
  const fieldWarnings =
    bundle && askForFields && !templateFile?.buffer ? checkFields(bundle.template, spec) : [];
  const applied = applyTemplateToDocxSpec(spec, bundle);
  if (templateFile?.buffer) {
    // The user's own document: its styles, headers/footers and page setup win
    // over the admin template; the content mode decides about its old body.
    applied.assets = { wordTemplate: templateFile.buffer };
    applied.spec = {
      ...applied.spec,
      // The uploaded file has no declared fields: the values the model gives
      // fill its other placeholders, and what has no value is reported.
      fields: spec.fields || {},
      templateMode: templateFile.mode || 'auto'
    };
    applied.templateId = null;
  }
  const started = Date.now();
  const { buffer, warnings } = await renderInWorker('docx', {
    spec: applied.spec,
    assets: applied.assets
  });
  logger.info('Word document generated', {
    component: 'DocxService',
    bytes: buffer.length,
    template: applied.templateId,
    durationMs: Date.now() - started
  });
  return { buffer, warnings: [...fieldWarnings, ...warnings], templateId: applied.templateId };
}

/**
 * Stop a document whose template needs a value it does not have: a required
 * field without a value, or a value that is not one of the field's options.
 * The message is for the model and tells it to ask the user.
 *
 * @param {Object} template
 * @param {Object} spec
 * @returns {string[]} Warnings: field names the template does not have.
 * @throws {DocumentGenerationError} `missing_fields`, with the fields as `details`.
 */
function checkFields(template, spec) {
  const { missing, invalid, unknown } = resolveFieldValues(template.fields, spec.fields);
  if (missing.length || invalid.length) {
    throw new DocumentGenerationError(
      missingFieldsMessage(template, missing, invalid),
      'missing_fields',
      {
        missing,
        invalid
      }
    );
  }
  return unknown.length
    ? [`The template has no field named ${unknown.join(', ')}; the value was ignored.`]
    : [];
}

/** A field as the model is told about it: name, label and description, allowed values. */
function fieldAbout(field) {
  const label = [field.label, field.description].filter(Boolean).join(': ');
  const options = field.options ? `; one of: ${field.options.join(', ')}` : '';
  return `${field.name} (${label}${options})`;
}

/** What the model is told when a template needs values it has not been given. */
function missingFieldsMessage(template, missing, invalid) {
  const name = getLocalizedString(template.name, 'en') || template.id;
  const parts = [];
  if (missing.length) parts.push(`Missing: ${missing.map(fieldAbout).join('; ')}.`);
  if (invalid.length) {
    const notAllowed = invalid.map(
      field => `${field.name} = "${field.value}" (use one of: ${field.options.join(', ')})`
    );
    parts.push(`Not allowed: ${notAllowed.join('; ')}.`);
  }
  const example = (missing[0] || invalid[0]).name;
  return [
    `The document template "${name}" needs more information before the document can be created.`,
    parts.join(' '),
    'Ask the user for these values; do not invent them.',
    `Then call this tool again with "fields" set, for example {"${example}": "…"}.`
  ].join(' ');
}

/** The name of the signed-in user, or undefined for an anonymous one. */
function signedInName(user) {
  return user?.name && user.id !== 'anonymous' ? user.name : undefined;
}

/**
 * The Word file the user uploaded to build on (`templateFileId`), or null.
 * An app with a fixed corporate template does not use it and says so in `warnings`.
 */
async function uploadedWordTemplate(params, warnings) {
  if (!params.templateFileId) return null;
  if (params.templateMode && !WORD_TEMPLATE_MODES.includes(params.templateMode)) {
    throw new DocumentGenerationError(
      `"templateMode" must be one of: ${WORD_TEMPLATE_MODES.join(', ')}.`,
      'invalid'
    );
  }
  if (!userTemplateUploadsAllowed(params.appConfig)) {
    warnings.push(
      'This app uses a fixed corporate document template, so the uploaded file was not used as a template.'
    );
    return null;
  }
  const uploaded = await loadUploadedFileOriginal({
    fileId: params.templateFileId,
    mimeTypes: [DOCX_FILE_MIME],
    user: params.user,
    chatId: params.chatId
  });
  return { buffer: uploaded.buffer, mode: params.templateMode || 'auto', name: uploaded.name };
}

/**
 * `create_docx`: render the document and hand it to the chat.
 *
 * @param {Object} params - Tool arguments plus the trusted context (`user`,
 *   `chatId`, `appConfig`).
 * @returns {Promise<Object>}
 */
export async function runCreateDocx(params) {
  try {
    if (typeof params.markdown !== 'string' || !params.markdown.trim()) {
      throw new DocumentGenerationError('Provide the document content in "markdown".', 'invalid');
    }
    const spec = docxSpecFromToolArgs(params);
    // The author of a document is the person who asked for it, unless told otherwise.
    if (!spec.author && signedInName(params.user)) spec.author = signedInName(params.user);
    const extraWarnings = [];
    const templateFile = await uploadedWordTemplate(params, extraWarnings);
    const {
      buffer,
      warnings: renderWarnings,
      templateId
    } = await createDocx(spec, {
      app: params.appConfig,
      template: params.template,
      templateFile,
      askForFields: true
    });
    const warnings = [...extraWarnings, ...renderWarnings];
    const file = holdGeneratedFile({
      user: params.user,
      chatId: params.chatId,
      // The source is kept only when it is the whole document: an uploaded
      // file whose own text stays (placeholders filled, content appended) is
      // more than the Markdown, so an edit could not rebuild it. The date is
      // kept as rendered, so an edit next week keeps this one.
      data:
        !templateFile || templateFile.mode === 'styles_only'
          ? await embedSource(buffer, 'docx', {
              tool: CREATE_DOCX_TOOL.id,
              args: { ...toolArgsOf(params, CREATE_DOCX_TOOL), date: spec.date }
            })
          : buffer,
      mimeType: DOCX_MIME,
      name: params.filename || params.title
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
      message: `Created the Word document "${file.name}"${templateId ? ` in the "${templateId}" document template` : ''}${templateFile ? ` in the look of the uploaded "${templateFile.name}", NOT in the company design. If the user asked for the company design (CI), this is the wrong result: call restyle_docx with the id of the upload` : ''}. The user sees a download card for it in the chat — do not add a link.`
    };
  } catch (error) {
    return toolFailure(error, 'The Word document could not be created.');
  }
}

/** Today as the document's language writes it; ISO when the language is not known. */
function dateFor(language) {
  const now = new Date();
  try {
    if (language) return now.toLocaleDateString(language, { dateStyle: 'medium' });
  } catch {
    // Not a language code: the date stays ISO.
  }
  return now.toISOString().slice(0, 10);
}

/**
 * `restyle_docx`: move a Word document the user uploaded into the document
 * template and hand the result to the chat. The document itself is carried
 * over, not rebuilt from its text.
 *
 * @param {Object} params - Tool arguments plus the trusted context (`user`,
 *   `chatId`, `appConfig`).
 * @returns {Promise<Object>}
 */
export async function runRestyleDocx(params) {
  try {
    const uploaded = await loadUploadedFileOriginal({
      fileId: params.fileId,
      mimeTypes: [DOCX_FILE_MIME],
      user: params.user,
      chatId: params.chatId,
      parameter: 'fileId'
    });
    const baseName = uploaded.name.replace(/\.docx$/i, '');
    const bundle = await templateBundleFor({
      format: 'docx',
      app: params.appConfig,
      requested: params.template
    });
    const spec = {
      title: optionalString(params.title, 300) || baseName,
      author: signedInName(params.user),
      language: optionalString(params.language, 20),
      date: dateFor(params.language),
      fields: givenFieldsOf(params.fields)
    };
    const fieldWarnings = bundle ? checkFields(bundle.template, spec) : [];
    const applied = applyTemplateToDocxSpec(spec, bundle);
    const started = Date.now();
    const { buffer, meta, warnings } = await renderInWorker('docxRestyle', {
      spec: applied.spec,
      assets: { document: uploaded.buffer, wordTemplate: applied.assets?.wordTemplate }
    });
    logger.info('Word document restyled', {
      component: 'DocxService',
      bytes: buffer.length,
      template: applied.templateId,
      durationMs: Date.now() - started
    });
    const file = holdGeneratedFile({
      user: params.user,
      chatId: params.chatId,
      data: buffer,
      mimeType: DOCX_MIME,
      name: params.filename || baseName
    });
    const target = applied.templateId
      ? `into the "${applied.templateId}" document template`
      : "into iHub's built-in design (no document template is set up)";
    const allWarnings = [...fieldWarnings, ...warnings];
    return {
      success: true,
      file,
      files: [file],
      ...(applied.templateId ? { template: applied.templateId } : {}),
      ...(allWarnings.length ? { warnings: allWarnings } : {}),
      message: `Moved "${uploaded.name}" ${target} and created "${file.name}" (${meta.headings} headings, ${meta.tables} tables). The wording was not changed. The user sees a download card for it in the chat — do not add a link.`
    };
  } catch (error) {
    return toolFailure(error, 'The Word document could not be restyled.');
  }
}

/** What `set` may change on a Word document: every argument but its content and name. */
const DOCX_SETTINGS = Object.keys(CREATE_DOCX_TOOL.parameters.properties).filter(
  key => key !== 'markdown' && key !== 'filename'
);

/** Most pieces of content one edit call may insert. */
const MAX_INSERTS = 20;

/** The `insert` of an edit call, checked. */
function insertsOf(value) {
  const inserts = parseStructured(value, 'insert', 'a list of { markdown, after }');
  if (inserts === undefined) return [];
  const isText = text => text === undefined || text === null || typeof text === 'string';
  if (!Array.isArray(inserts) || inserts.length > MAX_INSERTS) {
    throw new GeneratedFileError(
      `"insert" must be a list of at most ${MAX_INSERTS} { markdown, after }.`,
      'invalid'
    );
  }
  return inserts.map((item, index) => {
    if (
      typeof item?.markdown !== 'string' ||
      !item.markdown.trim() ||
      !isText(item.after) ||
      !isText(item.before) ||
      (item.after && item.before)
    ) {
      throw new GeneratedFileError(
        `insert[${index}] needs "markdown" (the new content) and at most one of "after" and "before" (the text of the paragraph it goes next to; without one it goes to the end).`,
        'invalid'
      );
    }
    return {
      markdown: item.markdown,
      after: item.after || undefined,
      before: item.before || undefined,
      newPage: item.newPage === true
    };
  });
}

/**
 * Change a Word file that is not made from Markdown (an upload, a restyled
 * document) in the file itself, and hand the result to the chat as a new version.
 */
async function editInPlace({ name, data }, edits, insert, params) {
  if (params.set !== undefined) {
    throw new GeneratedFileError(
      `"set" does not work on "${name}": it was not made by create_docx. Change its text with "edits" and add content with "insert".`,
      'invalid'
    );
  }
  const spec = { edits, insert };
  assertSpecSize(spec);
  const started = Date.now();
  const { buffer, warnings } = await renderInWorker('docxEdit', {
    spec,
    assets: { document: data }
  });
  logger.info('Word document changed in place', {
    component: 'DocxService',
    bytes: buffer.length,
    changes: edits.length + insert.length,
    durationMs: Date.now() - started
  });
  const file = holdGeneratedFile({
    user: params.user,
    chatId: params.chatId,
    data: buffer,
    mimeType: DOCX_MIME,
    name: name.replace(/\.docx$/i, '')
  });
  return {
    success: true,
    file,
    files: [file],
    edited: edits.length + insert.length,
    ...(warnings.length ? { warnings } : {}),
    message: `Changed "${name}" in the file itself; everything else in it is as it was. The new version is "${file.name}"; the upload is unchanged. For further changes call edit_docx with filename "${file.name}" (not with fileId, which starts from the upload again). The user sees a download card for it in the chat — do not add a link.`
  };
}

/**
 * `edit_docx`: change a Word document. One this chat made from Markdown is
 * changed there and rendered again under the same name; any other (an upload,
 * a restyled document) is changed in the file itself.
 *
 * @param {Object} params - `filename`, `edits`, `set`, plus the trusted context.
 * @returns {Promise<Object>}
 */
export async function runEditDocx(params) {
  try {
    const edits = textEditsOf(params.edits, {
      required: false,
      rewriteHint: 'create the document again with create_docx'
    });
    const insert = insertsOf(params.insert);
    if (!edits.length && !insert.length && params.set === undefined) {
      throw new GeneratedFileError(
        'Give "edits" (text replacements), "insert" (new content) or "set" (settings).',
        'invalid'
      );
    }
    // A later edit often still carries the id of the upload: the version it names goes first.
    const version =
      params.fileId &&
      params.filename &&
      (await chatFileToEdit(params).catch(error => {
        if (error.code === 'not-found') return null;
        throw error;
      }));
    if (params.fileId && !version) {
      const uploaded = await loadUploadedFileOriginal({
        fileId: params.fileId,
        mimeTypes: [DOCX_FILE_MIME],
        user: params.user,
        chatId: params.chatId,
        parameter: 'fileId'
      });
      return await editInPlace(
        { name: uploaded.name, data: uploaded.buffer },
        edits,
        insert,
        params
      );
    }
    const stored = version || (await chatFileToEdit(params));
    if (/\.docx$/i.test(stored.name) && !(await readSource(stored.data))) {
      return await editInPlace(stored, edits, insert, params);
    }
    const { name, args } = await editableSourceOf(params, {
      tool: CREATE_DOCX_TOOL.id,
      extension: /\.docx$/i,
      what: 'Word document'
    });
    const next = applySettings(args, params.set, DOCX_SETTINGS);
    // Changing one field keeps the others.
    if (next.fields && next.fields !== args.fields) {
      next.fields = { ...args.fields, ...givenFieldsOf(next.fields) };
    }
    if (edits.length) {
      next.markdown = applyTextEdits(String(next.markdown || ''), edits, {
        readHint:
          'read it with chat_artifacts_read, which returns the Markdown the document was made from'
      });
    }
    for (const [index, item] of insert.entries()) {
      if (item.after || item.before) {
        throw new GeneratedFileError(
          `insert[${index}]: "${name}" was made from Markdown. Add content in the middle with "edits": replace the paragraph next to it by itself plus the new Markdown. No change was made.`,
          'invalid'
        );
      }
      next.markdown = `${next.markdown || ''}\n\n${item.newPage ? '\\pagebreak\n\n' : ''}${item.markdown}`;
    }
    if (JSON.stringify(next) === JSON.stringify(args)) {
      throw new GeneratedFileError('The edits change nothing.', 'invalid');
    }
    const result = await runCreateDocx({
      ...next,
      filename: name,
      user: params.user,
      chatId: params.chatId,
      appConfig: params.appConfig
    });
    return editResultOf(result, edits.length + insert.length + (params.set ? 1 : 0));
  } catch (error) {
    return toolFailure(error, 'The Word document could not be changed.');
  }
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { parentPort } from 'node:worker_threads';

/**
 * Worker thread entry: render one document (see `renderService.js`).
 *
 * Runs off the main thread so a large or pathological layout cannot block the
 * server's event loop; the service terminates the worker when it runs past
 * its time budget. Each format's renderer is imported only when needed.
 */

const RENDERERS = {
  pdf: async ({ spec, assets }) => {
    const { renderPdfSpec } = await import('./pdf/renderPdf.js');
    const { buffer, pages, warnings } = await renderPdfSpec(spec, assets);
    return { buffer, meta: { pages }, warnings };
  },
  docx: async ({ spec, assets }) => {
    const { renderDocx } = await import('./docx/renderDocx.js');
    return renderDocx(spec, assets);
  },
  docxRestyle: async ({ spec, assets }) => {
    const { renderDocxRestyle } = await import('./docx/renderDocx.js');
    return renderDocxRestyle(spec, assets);
  },
  docxEdit: async ({ spec, assets }) => {
    const { renderDocxEdit } = await import('./docx/renderDocx.js');
    return renderDocxEdit(spec, assets);
  },
  pptx: async ({ spec, assets }) => {
    const { renderPptx } = await import('./pptx/renderPptx.js');
    return renderPptx(spec, assets);
  },
  pptxRestyle: async ({ spec, assets }) => {
    const { renderPptxRestyle } = await import('./pptx/renderPptx.js');
    return renderPptxRestyle(spec, assets);
  },
  webSlides: async ({ spec, assets }) => {
    const { renderWebSlides } = await import('./webSlides/renderWebSlides.js');
    return renderWebSlides(spec, assets);
  },
  xlsx: async ({ spec, assets }) => {
    const { renderXlsx } = await import('./xlsx/renderXlsx.js');
    return renderXlsx(spec, assets);
  },
  // The texts of an uploaded file, as JSON (`services/translation/documentEngine.js`).
  translationRead: async ({ spec, assets }) => {
    const { ADAPTERS } = await import('../translation/engine/adapters.js');
    const document = await ADAPTERS[spec.format].read(assets.file);
    return { buffer: Buffer.from(JSON.stringify(document)) };
  },
  translationBuild: async ({ spec, assets }) => {
    const { ADAPTERS } = await import('../translation/engine/adapters.js');
    const { buffer, findings } = await ADAPTERS[spec.format].build(
      assets.file,
      new Map(spec.translations),
      { language: spec.language, fonts: assets.fonts }
    );
    return { buffer, meta: { findings } };
  },
  translationPictures: async ({ spec, assets }) => {
    const { ADAPTERS } = await import('../translation/engine/adapters.js');
    return ADAPTERS[spec.format].copyForPictures(assets.file);
  }
};

parentPort.once('message', async ({ format, payload }) => {
  try {
    const render = RENDERERS[format];
    if (!render) throw new Error(`Unknown document format: ${format}`);
    const { buffer, meta, warnings } = await render(payload);
    // Transfer the bytes instead of copying them.
    const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).slice();
    parentPort.postMessage({ ok: true, bytes, meta, warnings }, [bytes.buffer]);
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      error: error?.message || String(error),
      ...(error?.name === 'TranslationError' ? { code: error.code } : {})
    });
  }
});

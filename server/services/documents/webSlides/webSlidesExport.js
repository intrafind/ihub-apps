// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { WEB_SLIDES_MEDIA_TYPE } from '../../../../shared/webSlides.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { buildContentDisposition } from '../../../utils/safeContentDisposition.js';
import { toDocumentServiceError } from '../documentHttpErrors.js';
import { safeFileName } from '../generatedFiles.js';

/**
 * Answer the download of a stored web deck as a PowerPoint file. The route has authorized the
 * caller for the artifact.
 *
 * @param {import('express').Response} res
 * @param {{ data: Buffer, mimeType: string, name?: string }} artifact
 */
export async function sendWebSlidesAsPptx(res, artifact) {
  if (artifact.mimeType !== WEB_SLIDES_MEDIA_TYPE) {
    throw new ServiceError('BAD_REQUEST', 'Only a web deck can be downloaded as PowerPoint.');
  }
  // The builder is loaded with the first export, like the tools load it.
  const { PPTX_MIME } = await import('../pptx/pptxTools.js');
  const { pptxOfWebSlides } = await import('./webSlidesTools.js');
  let file;
  try {
    file = await pptxOfWebSlides(artifact.data);
  } catch (error) {
    throw toDocumentServiceError(error);
  }
  const name = String(artifact.name || '').replace(/\.slides$/i, '');
  res.setHeader('Content-Type', PPTX_MIME);
  res.setHeader('Content-Length', String(file.length));
  // Built anew each time: the company template may have changed since.
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader(
    'Content-Disposition',
    buildContentDisposition(safeFileName(`${name}.pptx`, 'pptx'))
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(file);
}

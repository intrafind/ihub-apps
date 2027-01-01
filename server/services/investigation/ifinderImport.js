// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fetches documents from iFinder for a case, with the rights of the person who asks. Each comes as
 * the PDF iFinder makes of it, so its pages are the pages of that PDF. When that PDF cannot be read,
 * the text iFinder has is taken, without pages.
 *
 * @module services/investigation/ifinderImport
 */
import { ServiceError } from '../../utils/ServiceError.js';
import { checkIFinderGrant, IFINDER_NOT_GRANTED_MESSAGE } from '../integrations/ifinderGrant.js';
import { isIFinderConfigured } from '../integrations/ifinderConfig.js';
import { INVESTIGATION_LIMITS } from './investigationSettings.js';
import { readCaseFile } from './caseDocuments.js';

const MB = 1024 * 1024;
const PARALLEL = 3;

async function bufferOf(stream, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    // Leaving the loop closes the stream.
    if (size > maxBytes) {
      throw new ServiceError('INVESTIGATION_FILE_TOO_LARGE', 'The document is too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** What failed, without the words of iFinder: they can name the document. */
function codeOf(error) {
  if (error instanceof ServiceError) return error.code;
  if (typeof error?.code === 'string' && error.code.startsWith('INTEGRATION_')) return error.code;
  if (error?.status === 403) return 'FORBIDDEN';
  if (error?.status === 404) return 'INVESTIGATION_DOCUMENT_NOT_FOUND';
  return 'UPSTREAM_ERROR';
}

/**
 * @param {Object} user
 * @param {{ query?: string, searchProfile?: string, documentIds?: string[] }} request - The named
 *   documents, else the first hits of the search.
 * @param {Object} [options]
 * @param {Set<string>} [options.known] - iFinder ids the case has already.
 * @param {Object} [options.search] - `iFinderService`, for tests.
 * @param {Object} [options.files] - The `files` capability of iFinder, for tests.
 * @returns {Promise<{ documents: Object[], skipped: Array<{ name: string, code: string }> }>}
 */
export async function importFromIFinder(
  user,
  { query, searchProfile, documentIds },
  { known = new Set(), search, files } = {}
) {
  if (!checkIFinderGrant(user)) {
    throw new ServiceError('INTEGRATION_NOT_GRANTED', IFINDER_NOT_GRANTED_MESSAGE);
  }
  if (!search && !isIFinderConfigured()) {
    throw new ServiceError('INTEGRATION_NOT_CONFIGURED', 'iFinder is not set up here');
  }
  const service = search || (await import('../integrations/iFinderService.js')).default;
  const source =
    files || (await import('../integrations/protocols/native/connectors/ifinder/files.js')).default;

  let hits;
  if (documentIds?.length) hits = documentIds.map(id => ({ id }));
  else {
    try {
      const found = await service.search({
        query,
        // No run listens, so no progress; and the query of a case stays out of iFinder's query log.
        chatId: 'investigation-import',
        progress: false,
        queryLogging: false,
        user,
        searchProfile,
        maxResults: INVESTIGATION_LIMITS.importedPerRequest,
        returnFacets: []
      });
      hits = found.results || [];
    } catch (error) {
      throw new ServiceError('UPSTREAM_ERROR', 'iFinder could not be searched', { cause: error });
    }
  }

  const wanted = hits.filter(({ id }) => id && !known.has(String(id)));
  const results = new Array(wanted.length);
  let next = 0;
  const work = async () => {
    while (next < wanted.length) {
      const at = next;
      next += 1;
      results[at] = await fetchOne(wanted[at]);
    }
  };
  const fetchOne = async hit => {
    const ref = { id: String(hit.id), scope: searchProfile };
    try {
      const facts = hit.title ? hit : await source.metadata({ ref, user });
      const title = String([facts.title].flat()[0] || facts.filename || ref.id);
      const document = await readOne(source, ref, user, title);
      return { document: { ...document, origin: { type: 'ifinder', id: ref.id, searchProfile } } };
    } catch (error) {
      return { skipped: { name: ref.id, code: codeOf(error) } };
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  return {
    documents: results.map(({ document }) => document).filter(Boolean),
    skipped: results.map(({ skipped }) => skipped).filter(Boolean)
  };
}

/** What can be wrong with the PDF alone: a scan that nothing here may read, or a damaged file. */
const PDF_FAILURES = new Set([
  'INVESTIGATION_NO_TEXT',
  'INVESTIGATION_SCAN_CLOUD_REFUSED',
  'INVESTIGATION_FILE_UNREADABLE'
]);

/** Whether iFinder can still have the text, from its own index, when its PDF did not work. */
function mayHaveText(error) {
  if (error instanceof ServiceError) return PDF_FAILURES.has(error.code);
  // The conversion failed or took too long. Without a status the download broke off.
  return error?.noOriginal === true || !(error?.status < 500);
}

async function readOne(source, ref, user, title) {
  try {
    const { stream } = await source.content({ ref, user, format: 'pdf' });
    const data = await bufferOf(stream, INVESTIGATION_LIMITS.fileMB * MB);
    return {
      ...(await readCaseFile({ name: 'document.pdf', data, title }, { user })),
      fileName: title
    };
  } catch (error) {
    if (!mayHaveText(error)) throw error;
    try {
      return await readText(source, ref, user, title);
    } catch (textError) {
      // Why the PDF failed says more than that there is no text either.
      throw error?.noOriginal === true ? textError : error;
    }
  }
}

/** The text iFinder has of a document. It has no pages. */
async function readText(source, ref, user, title) {
  const { body, truncated } = await source.content({
    ref,
    user,
    format: 'text',
    maxTextLength: 10_000_000
  });
  const document = await readCaseFile(
    { name: 'document.txt', data: Buffer.from(body, 'utf8'), title },
    { user }
  );
  return { ...document, fileName: title, truncated: document.truncated || truncated === true };
}

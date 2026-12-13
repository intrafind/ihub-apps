// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of the batch add of project items (E5 `POST /api/projects/{id}/items`
 * and E6 `POST /api/admin/projects/{id}/items` with `{ items }`, plan 4.1–4.4,
 * slice S5) that do not touch the project: reading the body, and the existence
 * check of the documents in iFinder as the adder. `ProjectService.addItems`
 * puts them together and writes once.
 *
 * Why an existence check: the item's name is what other members of a shared
 * project see. Taking it from iFinder, asked with the adder's own rights,
 * means a name can never be forged, and that the adder could open every
 * document they link (plan 2.3, control C29). An id iFinder does not return
 * for the adder is skipped (`NOT_FOUND`), never stored.
 *
 * @module services/projects/batchAdd
 */
import { ServiceError } from '../../utils/ServiceError.js';
import { ifinderDocumentIdQuery, isIFinderDocumentId } from '../../utils/ifinderDocumentId.js';
import { ifinderAddItemsSchema } from '../../validators/projectSchema.js';
import { cleanItemInfo } from './itemInfo.js';

/** The one kind a batch takes in release 1 (decision 9 of plan 2.4). */
export const BATCH_ITEM_KIND = 'ifinder-document';

/** Most ids one existence search asks for (plan 4.5). */
export const EXISTENCE_CHECK_BATCH = 50;

/**
 * Existence searches of one batch that run at once: a full batch of 200 ids
 * is four searches, asked together so the batch stays within its budget
 * (3 s for 200, plan 4.5), and never more at once (control C30).
 */
export const EXISTENCE_CHECK_CONCURRENCY = 4;

/** The `chatId` the existence searches are tracked under (no chat; nothing is emitted). */
const EXISTENCE_CHECK_TRACKING_ID = 'project-batch-add';

/** The message of a refused batch. Names no value and no member. */
export const INVALID_BATCH_MESSAGE = 'Some entries of the batch are not valid; nothing was added';

/**
 * Whether a request body asks for a batch add: it has an `items` member. The
 * member's shape is checked by {@link parseBatch}, so a malformed batch is a
 * 400 and never taken for a single item.
 *
 * @param {unknown} body - `req.body`
 * @returns {boolean}
 *
 * @example
 * isBatchBody({ items: [] });              // true
 * isBatchBody({ kind: 'page', ref: {} });  // false
 */
export function isBatchBody(body) {
  return Boolean(body) && typeof body === 'object' && Object.hasOwn(body, 'items');
}

/**
 * One validation issue as the error middleware turns it into `errors[]`
 * (`pointer`, `code`, `message`). Zod's message for an unknown member names
 * the member; ours does not.
 */
function issueOf(path, code, message) {
  return {
    path,
    code,
    message: code === 'unrecognized_keys' ? 'Unknown member' : message
  };
}

/**
 * Read a batch body, all or nothing: every entry must be an
 * `ifinder-document` with a valid reference, or the whole batch is refused
 * with every issue at once (400 `VALIDATION_FAILED`, `errors[]` with pointers
 * such as `/items/3/ref/documentId`) and nothing is written. 1 to 200 entries;
 * a client-sent `name` (and every other member of an entry but `kind` and
 * `ref`) is ignored: the server names the item.
 *
 * @param {unknown} body - `req.body`
 * @param {{refSchema: import('zod').ZodType}} kind - The `ifinder-document` kind of the registry.
 * @returns {Array<{documentId: string, searchProfile?: string}>} the entries, in order
 * @throws {ServiceError} `VALIDATION_FAILED` with `details.issues`
 *
 * @example
 * parseBatch({ items: [{ kind: 'ifinder-document', ref: { documentId: 'doc-1' } }] }, kind);
 * // [{ documentId: 'doc-1' }]
 */
export function parseBatch(body, kind) {
  const envelope = ifinderAddItemsSchema.safeParse(body ?? {});
  if (!envelope.success) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BATCH_MESSAGE, {
      details: {
        issues: envelope.error.issues.map(issue => issueOf(issue.path, issue.code, issue.message))
      }
    });
  }
  const issues = [];
  const entries = [];
  envelope.data.items.forEach((entry, index) => {
    if (entry.kind !== BATCH_ITEM_KIND) {
      issues.push(
        issueOf(
          ['items', index, 'kind'],
          'KIND_NOT_ALLOWED',
          'A batch takes iFinder documents only'
        )
      );
      return;
    }
    const ref = kind.refSchema.safeParse(entry.ref);
    if (!ref.success) {
      // One issue per field: an empty id fails both its length and its
      // pattern, and the client needs to be told about the field once.
      const seen = new Set();
      for (const issue of ref.error.issues) {
        const field = issue.path.join('/');
        if (seen.has(field)) continue;
        seen.add(field);
        issues.push(issueOf(['items', index, 'ref', ...issue.path], issue.code, issue.message));
      }
      return;
    }
    entries.push(ref.data);
  });
  if (issues.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BATCH_MESSAGE, {
      details: { issues }
    });
  }
  return entries;
}

/** One trimmed value of an iFinder field, which may hold a list. */
function textOf(value) {
  const first = Array.isArray(value)
    ? value.find(entry => typeof entry === 'string' && entry.trim())
    : value;
  return typeof first === 'string' ? first.trim() : '';
}

/**
 * Run `work` over `inputs` with at most `limit` running at once; the results
 * keep the order of the inputs. The first failure rejects (the rest still
 * settle, their results dropped).
 *
 * @template I, R
 * @param {I[]} inputs
 * @param {number} limit
 * @param {(input: I) => Promise<R>} work
 * @returns {Promise<R[]>}
 */
async function boundedAll(inputs, limit, work) {
  const results = new Array(inputs.length);
  let next = 0;
  const lane = async () => {
    while (next < inputs.length) {
      const at = next++;
      // Sequential within a lane on purpose: the lanes are the parallelism, and
      // awaiting here is what keeps at most `limit` calls running at once.
      results[at] = await work(inputs[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, inputs.length) }, lane));
  return results;
}

/**
 * The documents among `documentIds` iFinder returns for the user, with the
 * name each is stored under: its title, else its file name, else its id. One
 * `_id` search per {@link EXISTENCE_CHECK_BATCH} ids, asked with the user's own
 * token in one search profile, without iFinder's query log, and with no
 * progress event (nobody waits in a chat).
 *
 * The query is `_id:"a" OR _id:"b" …`, the form iHub's other id lookups send
 * (the smart-collection titles and writer). The id rule (`utils/ifinderDocumentId.js`)
 * allows quotes and query syntax, so each id goes in quoted and escaped as
 * iFinder escapes it (`ifinderDocumentIdQuery`) and stays one literal; an id
 * the rule refuses is never sent and is not found.
 *
 * A hit is taken only for an id that was asked for: a search that returns
 * anything else cannot add or name a document.
 *
 * @param {Object} options
 * @param {{search: Function}} options.iFinderService - The iFinder service
 * @param {Object} options.user - The adder
 * @param {string[]} options.documentIds - Distinct ids, all following the id rule
 * @param {string} [options.searchProfile] - The profile the items will be read in;
 *   the user's default when omitted
 * @param {AbortSignal} [options.signal] - The client's signal: a client that
 *   went away stops the searches
 * @returns {Promise<Map<string, {name: string, title?: string}>>} by document id
 * @throws {Error} whatever the search throws (an `IFinderError`)
 *
 * @example
 * const found = await findDocuments({ iFinderService, user, documentIds: ['doc-1'] });
 * found.get('doc-1'); // { name: 'Lease agreement', title: 'Lease agreement' }
 */
export async function findDocuments({ iFinderService, user, documentIds, searchProfile, signal }) {
  const askable = documentIds.filter(id => isIFinderDocumentId(id));
  const chunks = [];
  for (let start = 0; start < askable.length; start += EXISTENCE_CHECK_BATCH) {
    chunks.push(askable.slice(start, start + EXISTENCE_CHECK_BATCH));
  }
  const found = new Map();
  const answers = await boundedAll(chunks, EXISTENCE_CHECK_CONCURRENCY, chunk =>
    iFinderService.search({
      query: chunk.map(id => ifinderDocumentIdQuery(id)).join(' OR '),
      chatId: EXISTENCE_CHECK_TRACKING_ID,
      user,
      maxResults: chunk.length,
      ...(searchProfile ? { searchProfile } : {}),
      returnFields: ['id', 'title', 'file.name'],
      returnFacets: [],
      queryLogging: false,
      progress: false,
      signal
    })
  );
  answers.forEach((answer, at) => {
    const asked = new Set(chunks[at]);
    for (const hit of answer?.results || []) {
      const id = hit?.id === undefined || hit?.id === null ? '' : String(hit.id);
      if (!asked.has(id) || found.has(id)) continue;
      const { title } = cleanItemInfo({ title: textOf(hit.title) });
      const fileName = textOf(hit.filename);
      found.set(id, {
        name: (title || fileName || id).slice(0, 300),
        ...(title ? { title } : {})
      });
    }
  });
  return found;
}

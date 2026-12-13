// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `project` source provider: a project item's text and details, for
 * the reader's own membership (#1036, spec 2 §5.1). Serves the sources the
 * knowledge tools report (`ref: { id: itemId, scope: projectId }`).
 *
 *  - `format=text` streams the item's text, which gives Download for free.
 *  - `format=original` and `format=pdf` answer `410 ORIGINAL_DISCARDED` for
 *    text items (the iHub tier keeps no originals; the client falls back to
 *    a text preview); a link item's reader is sent to its source — the web
 *    page, the iHub page, or the iFinder document through the iFinder
 *    provider with the reader's own credentials; a document linked from
 *    another project is served from there, for the reader's membership there.
 *
 * @module services/sources/providers/project
 */
import configCache from '../../../configCache.js';
import { callerContext, permissionsFor } from '../../../middleware/projectAccess.js';
import { logAudit } from '../../AuditLogService.js';
import { auditItemName } from '../../projects/projectAudit.js';
import { projectName } from '../../projects/projectView.js';
import { getItemText } from '../../knowledge/ItemTextService.js';
import { KnowledgeError, docOf } from '../../knowledge/types.js';
import { getProjectRepository } from '../../projects/ProjectRepository.js';
import { loadProjectFor } from '../../projects/projectLoader.js';
import { PROJECT_ITEM_KIND, mayNameItem } from '../../projects/projectItemLinks.js';
import { isProjectsConfigured, isUserProjectsConfigured } from '../../projects/projectSettings.js';
import { getSourceProvider, hasSourceProvider, sourceProviderError } from '../providers.js';
import {
  IFINDER_NOT_GRANTED_MESSAGE,
  isIFinderItem,
  mayUseIFinder
} from '../../integrations/ifinderGrant.js';

async function load({ ref, user }) {
  const projectId = ref?.scope;
  const itemId = ref?.id;
  if (!projectId || !itemId)
    throw sourceProviderError(400, 'A project item reference needs id and scope');
  // A citation of a smart collection (iFinder tier) is resolved from iFinder
  // with the reader's own rights, like any other project of theirs.
  const { project } = await loadProjectFor(user, projectId, {
    repository: getProjectRepository()
  });
  const permissions = permissionsFor(project, user, callerContext(user));
  if (!project || !permissions.canUse) throw sourceProviderError(404, 'Document not found');
  // Every project's documents are dark while the master switch is off, and
  // a user project's while its own feature is off too, here as in the scope
  // of a turn.
  const features = configCache.getFeatures();
  if (
    !isProjectsConfigured(features) ||
    (project.ownership === 'user' && !isUserProjectsConfigured(features))
  ) {
    throw sourceProviderError(404, 'Document not found');
  }
  const item = (project.items || []).find(entry => entry.id === itemId);
  if (!item) throw sourceProviderError(404, 'Document not found');
  return { project, item };
}

/**
 * The refusal of a reader whose groups do not grant iFinder: 403
 * `INTEGRATION_NOT_GRANTED`, with a message that names nothing of the item.
 * The files route answers with that code (`failureOf` keeps a registry code
 * of the same status).
 *
 * @returns {Error} with `status` 403 and `code` `INTEGRATION_NOT_GRANTED`
 */
function notGrantedError() {
  const error = sourceProviderError(403, IFINDER_NOT_GRANTED_MESSAGE);
  error.code = 'INTEGRATION_NOT_GRANTED';
  return error;
}

/**
 * Refuse an iFinder item to a reader whose groups do not grant iFinder, before
 * any iFinder call and before anything of the item (its name, its details) is
 * read: 403 `INTEGRATION_NOT_GRANTED`. The same rule as the knowledge
 * provider's: such an item is unavailable and unnamed (slice S1a). Records no
 * security event: it is a read (`mayUseIFinder`).
 *
 * @param {Object} item
 * @param {Object} user
 * @throws {Error} with `status` 403 and `code` `INTEGRATION_NOT_GRANTED`
 */
function assertIFinderGranted(item, user) {
  if (!isIFinderItem(item) || mayUseIFinder(user)) return;
  throw notGrantedError();
}

/**
 * {@link assertIFinderGranted} for the item a `project-item` link stands for.
 * A link stores the name of its original (`resolveProjectItemLink`), so a link
 * to an iFinder document is named after the document: a reader whose groups do
 * not grant iFinder is refused before that name is read, as the text and the
 * original of the same link are refused through the original's grant.
 *
 * Decision (fail closed): when the original cannot be loaded for such a reader
 * (its project gone, or one they may not open), its kind cannot be checked, as
 * the link does not record it, so the link is refused the same way rather than
 * named. A refusal is how this provider treats every item it may not name; a
 * listing shows the same link without its name (`withheldDocOf`,
 * `LocalKnowledgeProvider`). The answer is the same whether the original is an
 * iFinder document or could not be checked, so it tells the reader nothing
 * about the original, and the grant is the only thing that would change it: a
 * granted reader gets the link's details as before.
 *
 * @param {Object} project - The project holding the link.
 * @param {Object} item - Any item; only a `project-item` link is checked.
 * @param {Object} user - The reader.
 * @returns {Promise<void>}
 * @throws {Error} with `status` 403 and `code` `INTEGRATION_NOT_GRANTED`
 */
async function assertLinkTargetGranted(project, item, user) {
  if (item.kind !== PROJECT_ITEM_KIND) return;
  if (!(await mayNameItem(project, item, user))) throw notGrantedError();
}

function safeName(name, extension) {
  const base = String(name || 'document')
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
  return `${base || 'document'}.${extension}`;
}

/**
 * @param {{ref: {id: string, scope?: string}, user: Object, format?: 'original'|'pdf'|'text',
 *   followed?: boolean}} request - `followed`: reached through a linked document.
 */
async function content({ ref, user, format = 'original', followed = false }) {
  const { project, item } = await load({ ref, user });
  assertIFinderGranted(item, user);
  if (format !== 'text') return originalContent(project, item, { user, format, followed });
  return textContent(project, item, user);
}

/**
 * The original of an item (`format=original` or `pdf`): a link item's through
 * {@link linkContent}; every other item keeps only its extracted text, so it
 * answers `410 ORIGINAL_DISCARDED`.
 *
 * @param {Object} project - The project holding the item.
 * @param {Object} item - The item.
 * @param {{user: Object, format: string, followed: boolean}} options
 * @returns {Promise<Object>} The original, as the source provider contract hands it over.
 * @throws {Error} with `status` 410 and `code` `ORIGINAL_DISCARDED`
 */
async function originalContent(project, item, { user, format, followed }) {
  if (item.storage === 'link') return linkContent(project, item, { user, format, followed });
  const error = sourceProviderError(410, 'Only the extracted text of this document is kept');
  error.code = 'ORIGINAL_DISCARDED';
  throw error;
}

/**
 * The item's extracted text as a `text/plain` download (`format=text`), with
 * the read recorded in the audit log when reads are logged.
 *
 * @param {Object} project - The project holding the item.
 * @param {Object} item - The item.
 * @param {Object} user - The reader.
 * @returns {Promise<{contentType: string, fileName: string, body: string}>}
 * @throws {Error} the source provider error of a {@link KnowledgeError}
 *   ({@link sourceErrorOf}); any other error as it is
 */
async function textContent(project, item, user) {
  try {
    const { text } = await getItemText(project, item, { user, purpose: 'ui' });
    auditCitationRead(project, item, user);
    return {
      contentType: 'text/plain; charset=utf-8',
      fileName: safeName(item.name, 'txt'),
      body: text
    };
  } catch (error) {
    throw error instanceof KnowledgeError ? sourceErrorOf(error) : error;
  }
}

/**
 * The same read event the item-text route writes (`audit.logReads`): a
 * citation's preview or download is a read of the document too. Nothing is
 * written while reads are not logged.
 *
 * @param {Object} project - The project holding the item.
 * @param {Object} item - The item read.
 * @param {Object} user - The reader.
 */
function auditCitationRead(project, item, user) {
  if (configCache.getPlatform()?.audit?.logReads !== true) return;
  logAudit({
    actor: user,
    action: 'read',
    resource: 'projectItem',
    resourceId: project.id,
    source: 'sources',
    summary: `Read ${item.kind} item "${auditItemName(item, item.id)}" (${item.text?.format || 'link'}) of project "${projectName(project)}" through a citation`
  });
}

/** The source provider status of a {@link KnowledgeError} code that is not `notGranted`. */
const STATUS_BY_KNOWLEDGE_CODE = new Map([
  ['SOURCE_FORBIDDEN', 403],
  ['ITEM_NOT_READY', 409]
]);

/**
 * The source provider error for a {@link KnowledgeError} raised while reading
 * an item's text. The original of a link is an iFinder item and the reader's
 * groups do not grant iFinder: the same 403 and code as a direct iFinder item
 * ({@link notGrantedError}). Otherwise `SOURCE_FORBIDDEN` is 403,
 * `ITEM_NOT_READY` 409 and every other code 404, with the error's message.
 *
 * @param {KnowledgeError} error
 * @returns {Error} with `status`
 */
function sourceErrorOf(error) {
  if (error.notGranted === true) return notGrantedError();
  return sourceProviderError(STATUS_BY_KNOWLEDGE_CODE.get(error.code) ?? 404, error.message);
}

/**
 * The original of a link item, by its kind: an iFinder document through the
 * iFinder provider (the reader's credentials, the same formats). An iHub
 * page has no file to hand over: the preview and the download fall back to
 * the extracted text (410, like a discarded upload), and the card's URL opens
 * the page where it lives. (A web page is a stored snapshot, #3622: its
 * original is discarded like an upload's.)
 */
async function linkContent(project, item, { user, format, followed = false }) {
  // A document linked from another project: its original, for this reader.
  // One hop only, as for its text: a link to a link (or to itself) is not
  // followed, so a stored cycle cannot loop.
  if (item.kind === PROJECT_ITEM_KIND) {
    if (followed || !item.ref?.projectId || !item.ref?.itemId) {
      throw sourceProviderError(404, 'Document not found');
    }
    return content({
      ref: { id: item.ref.itemId, scope: item.ref.projectId },
      user,
      format,
      followed: true
    });
  }
  if (item.kind === 'ifinder-document' && item.ref?.documentId && hasSourceProvider('ifinder')) {
    const ifinder = await getSourceProvider('ifinder');
    return ifinder.content({
      ref: {
        id: item.ref.documentId,
        ...(item.ref.searchProfile ? { scope: item.ref.searchProfile } : {})
      },
      user,
      format
    });
  }
  const error = sourceProviderError(410, 'Only the extracted text of this document is kept');
  error.code = 'ORIGINAL_DISCARDED';
  throw error;
}

/**
 * The iFinder provider's details of an iFinder document item, or `{}`.
 *
 * @param {Object} item
 * @param {Object} user
 * @returns {Promise<Object>}
 */
async function ifinderDetails(item, user) {
  if (item.kind !== 'ifinder-document' || !item.ref?.documentId) return {};
  if (!hasSourceProvider('ifinder') || !mayUseIFinder(user)) return {};
  try {
    const ifinder = await getSourceProvider('ifinder');
    const details = await ifinder.metadata({
      ref: {
        id: item.ref.documentId,
        ...(item.ref.searchProfile ? { scope: item.ref.searchProfile } : {})
      },
      user
    });
    const { title: _title, ...rest } = details || {};
    return Object.fromEntries(Object.entries(rest).filter(([, value]) => value != null));
  } catch {
    return {};
  }
}

/**
 * @param {{ref: {id: string, scope?: string}, user: Object}} request
 */
async function metadata({ ref, user }) {
  const { project, item } = await load({ ref, user });
  assertIFinderGranted(item, user);
  await assertLinkTargetGranted(project, item, user);
  const doc = docOf(project, item);
  // An iFinder document's own details (file, author, path, its deep link) come
  // from iFinder with the reader's rights, as for a citation of it in a chat.
  // Best effort: without them the item's details still answer.
  const ifinder = await ifinderDetails(item, user);
  return {
    ...ifinder,
    title: item.name,
    filename: ifinder.filename || item.name,
    project: {
      id: project.id,
      name: typeof project.name === 'string' ? project.name : project.name?.en || project.id
    },
    kind: item.kind,
    status: item.status,
    pinned: item.pinned === true,
    provenance: item.provenance || null,
    snapshotAt: item.snapshotAt || null,
    chars: doc.chars,
    tokens: doc.tokens,
    originalBytes: item.text?.original?.bytes ?? null,
    contentType: item.text?.original?.contentType || null,
    url: doc.url,
    updatedAt: doc.updatedAt
  };
}

export default { id: 'project', content, metadata };
export { content, metadata };

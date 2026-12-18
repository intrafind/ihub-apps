// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Edit in draw.io: a `.drawio` file of a chat, edited in the draw.io editor,
 * saved back as a new version next to the original.
 *
 * Artifacts never change once written, so an edit is a new file on the same
 * answer: `plan.drawio` stays, `plan v2.drawio` is listed right after it. The
 * new file records where it came from (`origin: { type: 'edited', from }`,
 * `from` the first version's id), which is how later versions find their
 * place and their number.
 *
 * @module services/artifacts/diagramRevisions
 */
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import {
  isDiagramFile,
  isDiagramXml,
  nextDiagramVersionName
} from '../../../shared/diagramFiles.js';
import { messageOfArtifact, versionsOfArtifact } from '../chat/ChatRepository.js';

/** Names tried before a save that keeps losing the race to another one gives up. */
const MAX_NAME_ATTEMPTS = 3;

/** Removes a stored version that could not be attached; logged when it stays. */
async function discard(store, scope, artifactId) {
  const removed = await store.deleteMany(scope, [artifactId]).catch(() => 0);
  if (removed === 0) {
    logger.warn('Could not remove an edited diagram that was not attached', {
      component: 'DiagramRevisions',
      artifactId
    });
  }
}

/**
 * Save an edited diagram as a new version of a chat file.
 *
 * @param {Object} params
 * @param {import('../chat/ChatRepository.js').ChatRepository} params.repository
 * @param {string} params.chatId
 * @param {string} params.artifactId - The file that was opened in the editor.
 * @param {unknown} params.text - The diagram as the editor saved it.
 * @param {{enabled?: boolean, maxBytes?: number,
 *   diagramEditor?: {enabled?: boolean}}} params.policy - Artifact policy
 * @param {(outcome: string, bytes?: number) => void} [params.count] - Counts the outcome
 * @returns {Promise<Object>} The new version's descriptor
 * @throws {ServiceError}
 */
export async function saveDiagramRevision({
  repository,
  chatId,
  artifactId,
  text,
  policy,
  count = () => {}
}) {
  if (policy?.enabled === false || policy?.diagramEditor?.enabled === false) {
    count('rejected_other');
    throw new ServiceError('FORBIDDEN', 'Editing diagrams in chats is turned off');
  }
  const { messages } = await repository.getMessages(chatId);
  const message = messageOfArtifact(messages, artifactId);
  const opened = message?.artifacts.find(artifact => artifact?.id === artifactId);
  if (!opened) {
    count('rejected_other');
    throw new ServiceError('NOT_FOUND', 'File not found');
  }
  if (!isDiagramFile(opened)) {
    count('rejected_mime');
    throw new ServiceError('UNSUPPORTED_MEDIA_TYPE', 'Only draw.io diagrams can be edited');
  }
  if (typeof text !== 'string' || !text.trim()) {
    count('rejected_empty');
    throw new ServiceError('BAD_REQUEST', 'The diagram is empty');
  }
  if (!isDiagramXml(text)) {
    count('rejected_mime');
    throw new ServiceError('BAD_REQUEST', 'This is not a draw.io diagram');
  }
  const data = Buffer.from(text, 'utf8');
  const maxBytes = Number(policy?.maxBytes) || 0;
  if (maxBytes > 0 && data.length > maxBytes) {
    count('rejected_size');
    throw new ServiceError('PAYLOAD_TOO_LARGE', 'The diagram is too large to save');
  }

  // Versions hang off the first one, whichever version was opened.
  const rootId = opened.origin?.type === 'edited' ? opened.origin.from : opened.id;
  const store = repository.artifactStore();
  const scope = repository.artifactScope(chatId);
  let versions = versionsOfArtifact(message, rootId);
  const root = versions.find(artifact => artifact.id === rootId) || opened;

  let descriptor = null;
  let attached = { attached: false, reason: 'name_taken' };
  // The name is picked from a read without the lock. A save that landed in
  // between took it: the lock refuses the duplicate, and the next try picks
  // the next number from what the lock saw.
  for (
    let attempt = 0;
    attempt < MAX_NAME_ATTEMPTS && attached.reason === 'name_taken';
    attempt += 1
  ) {
    const name = nextDiagramVersionName(
      root.name,
      versions.map(artifact => artifact.name)
    );
    descriptor = await store.put(scope, {
      kind: 'code',
      mimeType: opened.mimeType,
      data,
      name,
      origin: { type: 'edited', from: rootId }
    });
    if (!descriptor) {
      count('rejected_other');
      throw new ServiceError('SERVICE_UNAVAILABLE', 'Files cannot be saved right now');
    }
    try {
      attached = await repository.attachEditedArtifact(chatId, rootId, descriptor);
    } catch (error) {
      await discard(store, scope, descriptor.id);
      throw error;
    }
    if (!attached.attached) {
      await discard(store, scope, descriptor.id);
      if (attached.versions) versions = attached.versions;
    }
  }
  if (!attached.attached) {
    count(attached.reason === 'limit' ? 'rejected_quota' : 'rejected_other');
    const [code, detail] =
      attached.reason === 'limit'
        ? ['CONFLICT', 'This answer holds the most edited files it may']
        : attached.reason === 'name_taken'
          ? ['CONFLICT', 'Another save of this diagram is in progress; try again']
          : ['NOT_FOUND', 'The answer with this file is no longer in the chat'];
    throw new ServiceError(code, detail);
  }
  count('accepted', descriptor.bytes);
  return descriptor;
}

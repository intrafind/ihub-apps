// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The notes an agent keeps itself (`content.ownNotes`): facts and what it did
 * last, which the next chat starts from. They sit beside the owner's text in
 * the agent's memory (`agentMemory.js`) and never change it. How to work
 * better is not a note: that is a lesson (`learningJob.js`).
 *
 * The agent writes them with the tool `notes_write`, the whole notes each
 * time. Whether the write goes in at once or waits as a proposal for the
 * person who manages the memory is decided here, from the trusted run and
 * principal only:
 *
 * - a run that read content from outside iHub (its `taint`) only proposes,
 *   so injected text cannot settle in the memory;
 * - a colleague's chat on a memory shared by everyone only proposes, so one
 *   person's data does not reach everyone unseen;
 * - the owner's own chats, a member's chats on a memory of their own, and the
 *   runs of the agent's own identity write at once.
 *
 * @module services/agents/agentNotes
 */
import { randomBytes } from 'node:crypto';
import { stripHiddenCharacters } from '../../validators/userAppSchema.js';
import { hasOwnIdentity, identityIdOf } from './agentIdentity.js';
import {
  MAX_NOTES_CHARS,
  MAX_PROPOSALS,
  getAgentMemoryStore,
  isMemoryShared,
  memoryPlaceFor,
  notesOf,
  proposalsOf
} from './agentMemory.js';

/** Why a note waits for a person. */
export const PROPOSAL_REASONS = Object.freeze({
  untrusted: 'untrusted',
  shared: 'shared'
});

/** The longest reason the model gives for its notes, in characters. */
const MAX_SUMMARY_CHARS = 300;

/** Whether the agent keeps notes of its own. */
export function keepsOwnNotes(agent) {
  return agent?.content?.ownNotes === true;
}

function refuse(code, message) {
  return { error: true, code, message };
}

/**
 * Where a run's notes go and whether they go in at once.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} user - The run's principal.
 * @param {Object} permissions - `agentAccessFor(agent, user).permissions`.
 * @returns {{place: Object, direct: boolean}|null} Null when the principal may not use the agent.
 */
export function notesTargetFor(agent, user, permissions) {
  if (hasOwnIdentity(agent) && String(user?.id) === identityIdOf(agent.id)) {
    return { place: memoryPlaceFor(agent, { isOwner: false, userId: user.id }), direct: true };
  }
  if (!permissions?.isOwner && !permissions?.canUse) return null;
  const isOwner = permissions.isOwner === true;
  return {
    place: memoryPlaceFor(agent, { isOwner, userId: user.id }),
    // Read by others than the person in this chat: a person decides first.
    direct: isOwner || !isMemoryShared(agent)
  };
}

/** A new proposal id. */
function proposalId() {
  return `prp_${randomBytes(8).toString('hex')}`;
}

/**
 * Run a call of `notes_write`.
 *
 * @param {Object} params
 * @param {Object} params.agent - The stored agent of the chat.
 * @param {Object} params.user - The run's principal.
 * @param {Object} params.permissions - The principal's permissions on the agent.
 * @param {string} params.chatId - The chat the call runs in.
 * @param {string} params.notes - The whole notes, as the model wrote them.
 * @param {string} [params.summary] - What changed, in a sentence.
 * @param {boolean} params.tainted - Whether the run read content from outside.
 * @param {Object} [params.store] - The memory store (tests).
 * @returns {Promise<Object>} The tool's answer.
 */
export async function writeAgentNotes({
  agent,
  user,
  permissions,
  chatId,
  notes,
  summary,
  tainted,
  store = getAgentMemoryStore()
}) {
  if (!keepsOwnNotes(agent)) {
    return refuse('NOT_AVAILABLE', 'This agent does not keep notes of its own.');
  }
  if (typeof notes !== 'string') return refuse('INVALID', 'notes must be the whole notes as text.');
  const body = stripHiddenCharacters(notes).trim();
  if (body.length > MAX_NOTES_CHARS) {
    return refuse(
      'TOO_LONG',
      `Your notes may hold at most ${MAX_NOTES_CHARS} characters. Shorten them: keep what the next chat needs.`
    );
  }
  const target = notesTargetFor(agent, user, permissions);
  if (!target) return refuse('NOT_AVAILABLE', 'You may not keep notes for this agent.');
  if (!store.isAvailable()) return refuse('NOT_AVAILABLE', 'Notes cannot be stored right now.');
  const now = new Date().toISOString();

  if (target.direct && !tainted) {
    const memory = await store.changeAgentPart(
      agent.id,
      current => {
        const was = notesOf(current);
        if (was.body === body) return null;
        return { notes: { body, version: was.version + 1, updatedAt: now } };
      },
      target.place
    );
    return {
      saved: true,
      ...(memory ? { version: notesOf(memory).version } : { unchanged: true }),
      message: 'Saved. The next chat starts from these notes.'
    };
  }

  const proposal = {
    id: proposalId(),
    body,
    ...(typeof summary === 'string' && summary.trim()
      ? { summary: stripHiddenCharacters(summary).trim().slice(0, MAX_SUMMARY_CHARS) }
      : {}),
    reason: tainted ? PROPOSAL_REASONS.untrusted : PROPOSAL_REASONS.shared,
    proposedAt: now,
    chatId: String(chatId || ''),
    by: { id: String(user?.id ?? ''), name: String(user?.name || user?.username || user?.id || '') }
  };
  await store.changeAgentPart(
    agent.id,
    current => ({ proposals: [...proposalsOf(current), proposal].slice(-MAX_PROPOSALS) }),
    target.place
  );
  return {
    proposed: true,
    message: tainted
      ? 'Kept as a proposal: this run read content from outside, so a person decides before your notes change. Do not write them again in this run.'
      : 'Kept as a proposal: other people read this memory, so its owner decides before your notes change. Do not write them again in this run.'
  };
}

/**
 * Decide a proposal: approve it (its text, or the text the person edited,
 * becomes the notes) or reject it (it goes).
 *
 * @param {Object} params
 * @param {string} params.agentId
 * @param {Object} params.place - The memory's place (`memoryPlaceFor`).
 * @param {string} params.proposalId
 * @param {boolean} params.approve
 * @param {string} [params.body] - The edited text, on approval.
 * @param {Object} [params.store]
 * @returns {Promise<Object|null>} The memory after the decision, or null when there is no such proposal.
 */
export async function decideNotesProposal({
  agentId,
  place,
  proposalId: id,
  approve,
  body,
  store = getAgentMemoryStore()
}) {
  let found = false;
  const memory = await store.changeAgentPart(
    agentId,
    current => {
      const proposals = proposalsOf(current);
      const proposal = proposals.find(item => item.id === id);
      if (!proposal) return null;
      found = true;
      const rest = proposals.filter(item => item.id !== id);
      if (!approve) return { proposals: rest };
      const was = notesOf(current);
      return {
        proposals: rest,
        notes: {
          body: typeof body === 'string' ? body : proposal.body,
          version: was.version + 1,
          updatedAt: new Date().toISOString()
        }
      };
    },
    place
  );
  return found ? memory : null;
}

/**
 * Replace the agent's notes as the person who manages the memory: to correct
 * or clear what the agent kept.
 *
 * @param {Object} params
 * @param {string} params.agentId
 * @param {Object} params.place
 * @param {string} params.body
 * @param {number} [params.expectedVersion]
 * @param {Object} [params.store]
 * @returns {Promise<Object>} The memory after the change.
 * @throws {Error} code `VERSION_CONFLICT` when the notes moved on.
 */
export async function replaceAgentNotes({
  agentId,
  place,
  body,
  expectedVersion,
  store = getAgentMemoryStore()
}) {
  let conflict = false;
  const memory = await store.changeAgentPart(
    agentId,
    current => {
      const was = notesOf(current);
      if (expectedVersion !== undefined && expectedVersion !== was.version) {
        conflict = true;
        return null;
      }
      return { notes: { body, version: was.version + 1, updatedAt: new Date().toISOString() } };
    },
    place
  );
  if (conflict) {
    const error = new Error('The notes were changed in the meantime');
    error.code = 'VERSION_CONFLICT';
    throw error;
  }
  return memory;
}

/**
 * The agent's part of a memory in a response: its notes for everyone who
 * reads the memory, the proposals only for those who decide on them.
 *
 * @param {Object|null} memory - The stored memory.
 * @param {boolean} editable - Whether the caller manages this memory.
 * @returns {{notes: Object, proposals: Object[]}}
 */
export function agentPartView(memory, editable) {
  const notes = notesOf(memory);
  return {
    notes: { body: notes.body, version: notes.version, updatedAt: notes.updatedAt },
    proposals: editable
      ? proposalsOf(memory).map(proposal => ({
          id: proposal.id,
          body: proposal.body,
          ...(proposal.summary ? { summary: proposal.summary } : {}),
          reason: proposal.reason,
          proposedAt: proposal.proposedAt,
          chatId: proposal.chatId || null,
          by: proposal.by || null
        }))
      : []
  };
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/** The text that says how the agent works for somebody who does not own it. */
function noteKey(agent) {
  const sharedMemory = agent.memoryScope === 'shared';
  // Named in the chat access of its own identity, without using the agent.
  if (agent.access === 'chatAccess') return 'agents.identity.readerNote';
  if (agent.access === 'provided') {
    return sharedMemory ? 'agents.provided.noteShared' : 'agents.provided.note';
  }
  if (agent.suspended) return 'agents.sharing.suspended';
  return sharedMemory ? 'agents.sharing.memberNoteShared' : 'agents.sharing.memberNote';
}

/**
 * The note on the page of an agent that somebody else owns or provides.
 *
 * @param {Object} props
 * @param {Object} props.agent - The agent as the viewer reads it.
 */
export default function AgentMemberNote({ agent }) {
  const { t } = useTranslation();
  return (
    <p
      className="mt-4 rounded-xl border border-line bg-surface-muted px-4 py-3 text-sm text-fg-secondary"
      data-testid="agent-member-note"
    >
      {t(noteKey(agent))}
    </p>
  );
}

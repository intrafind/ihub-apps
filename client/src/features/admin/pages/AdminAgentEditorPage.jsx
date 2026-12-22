// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import AgentEditorPage from '../../agents/pages/AgentEditorPage';

/**
 * Admin → Agents → new or edit (`/admin/agents/new`,
 * `/admin/agents/:agentId/edit`): the agent form for a provided agent, with
 * who can use it and what they may change.
 */
export default function AdminAgentEditorPage() {
  return <AgentEditorPage provided />;
}

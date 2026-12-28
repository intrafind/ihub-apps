// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a sub-agent's report adds to the basis of the answer it reports to
 * (`run/ended.answerBasis`, `services/chat/answerBasis.js`).
 *
 * An answer written from the reports of sub-agents that searched the web rests
 * on the web, and on sub-agents: the chip names both. Without this the call of
 * `delegate` informed nothing the server could name, and such an answer was
 * named "Model knowledge".
 *
 * The kinds of source only: never a query, a title or an address.
 *
 * @module services/delegation/childBasis
 */

import { boundCarriedBasis } from '../chat/answerBasis.js';
import { MODEL_KNOWLEDGE_SOURCE } from '../../../shared/runEvents.js';

/** The knowledge source that stands for a report of a sub-agent. */
export const SUB_AGENT_KNOWLEDGE_SOURCE = 'subagent';

/**
 * The basis a reported sub-agent hands to its parent: what it used, bounded,
 * and the sub-agent itself.
 *
 * @param {{knowledgeSources?: string[], integrations?: string[]}|null|undefined} basis -
 *   the sub-agent's own (`ChildHost.completed`)
 * @returns {{knowledgeSources: string[], integrations: string[]}}
 */
export function reportedBasis(basis) {
  const { knowledgeSources, integrations } = boundCarriedBasis(basis);
  return {
    knowledgeSources: [
      ...knowledgeSources.filter(
        source => source !== MODEL_KNOWLEDGE_SOURCE && source !== SUB_AGENT_KNOWLEDGE_SOURCE
      ),
      SUB_AGENT_KNOWLEDGE_SOURCE
    ],
    integrations
  };
}

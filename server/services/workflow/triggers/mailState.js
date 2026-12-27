// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The first state of a mail trigger, for the trigger store (a save) and the
 * check (`mailCheck.js`, which describes the state).
 *
 * @module services/workflow/triggers/mailState
 */
import { OWN_MAILBOX } from '../../integrations/outlookMailConfig.js';

/** The integration and mailbox a trigger looks into, as one comparable text. */
export function mailSourceOf(trigger) {
  return `${trigger?.integration || ''}|${trigger?.mailbox || OWN_MAILBOX}`;
}

/** The state of a trigger that starts looking now. */
export function newMailCheck(trigger, now) {
  return {
    source: mailSourceOf(trigger),
    since: new Date(now).toISOString(),
    seen: [],
    failing: null,
    checkedAt: null,
    problem: null
  };
}

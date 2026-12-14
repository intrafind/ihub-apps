// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The levels of an app's `delegation` setting (#3196): how much a chat of the
 * app may hand to sub-agents. Shared by the app schema and the app editor;
 * what each level allows is decided on the server
 * (`server/services/delegation/delegationLevel.js`).
 *
 * @module shared/delegationLevels
 */

/** The levels, from none to most. */
export const DELEGATION_LEVELS = Object.freeze(['off', 'normal', 'extensive']);

/** The level of a definition that sets none. */
export const DEFAULT_DELEGATION_LEVEL = 'normal';

/**
 * A definition's level: its own when it is a known one, else the default.
 *
 * @param {Object|null|undefined} definition - An app (later also an agent or a workflow).
 * @returns {'off'|'normal'|'extensive'}
 */
export function delegationLevelOf(definition) {
  const level = definition?.delegation;
  return DELEGATION_LEVELS.includes(level) ? level : DEFAULT_DELEGATION_LEVEL;
}

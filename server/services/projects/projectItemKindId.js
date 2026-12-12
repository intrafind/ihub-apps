// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The kind id of a linked item: an item that points at an item of another
 * project. A module of its own, without imports, so that modules which only
 * name the kind (the audit summaries) do not load the link resolver and, with
 * it, the config cache.
 *
 * @module services/projects/projectItemKindId
 */

/** The kind id of a linked item. */
export const PROJECT_ITEM_KIND = 'project-item';

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Audit entries several project routes write alike.
 *
 * @module services/projects/projectAudit
 */
import { logAudit } from '../AuditLogService.js';
import { projectName } from './projectView.js';
import { getItemKind } from './kinds/registry.js';
import { PROJECT_ITEM_KIND } from './projectItemKindId.js';

/**
 * Item kinds whose name is, by default, made of what the item points at: a
 * saved iFinder search is named after its query, an iFinder document after
 * its id (when the adder named it nothing else) or its title, and a document
 * linked from another project (`project-item`) takes the name of the original,
 * which can be any of these. Such a name is search content, a document id or a
 * title the next reader may not be allowed to see, and stays out of the audit
 * log (plan 4.8: no document id on any audit entry; security review #5: no
 * titles).
 */
const CONTENT_NAMED_KINDS = new Set(['ifinder-query', 'ifinder-document', PROJECT_ITEM_KIND]);

/**
 * What an audit summary calls an item of a kind whose registered name is a
 * picker label rather than a thing: the link kind is offered as `From another
 * project`.
 */
const AUDIT_KIND_NAMES = Object.freeze({ [PROJECT_ITEM_KIND]: 'Linked document' });

/**
 * The name an audit summary calls an item by: its own name, or for a kind
 * named after its search terms or its document the kind's name
 * (`iFinder search`, `iFinder document`, `Linked document`). Never a document
 * id: an item of any kind whose name is its reference's `documentId` is called
 * by its kind too.
 *
 * @param {{kind?: string, name?: string, ref?: Object}|null|undefined} item
 * @param {string} [fallback] - Used when the item has no name (the iHub item id).
 * @returns {string}
 *
 * @example
 * auditItemName({ kind: 'ifinder-query', name: 'Vertrag Müller' });   // 'iFinder search'
 * auditItemName({ kind: 'ifinder-document', name: 'onedrive-d4HF' }); // 'iFinder document'
 * auditItemName({ kind: 'project-item', name: 'Vertrag Müller' });   // 'Linked document'
 * auditItemName({ kind: 'upload', name: 'report.pdf' });               // 'report.pdf'
 */
export function auditItemName(item, fallback = '') {
  const namedByReference =
    typeof item?.ref?.documentId === 'string' && item.name === item.ref.documentId;
  if (item && (CONTENT_NAMED_KINDS.has(item.kind) || namedByReference)) {
    if (Object.hasOwn(AUDIT_KIND_NAMES, item.kind)) return AUDIT_KIND_NAMES[item.kind];
    const name = getItemKind(item.kind)?.name;
    return (typeof name === 'string' ? name : name?.en) || item.kind || 'item';
  }
  return item?.name || fallback;
}

/**
 * Audit a change of an admin project's published switch as a share:
 * publishing widens who may use the project to everyone signed in, as the
 * catalog does for a user project. Every route that can change the switch
 * calls this (the admin PUT and PATCH, and `PATCH /api/projects/:id`).
 *
 * @param {import('express').Request} req
 * @param {Object|null} before - The project before the change.
 * @param {Object} project - The project after it.
 */
export function auditPublished(req, before, project) {
  if (project?.ownership !== 'admin') return;
  if ((before?.published === true) === (project?.published === true)) return;
  logAudit({
    req,
    action: 'share',
    resource: 'projectShare',
    resourceId: project.id,
    summary: `${project.published ? 'Published' : 'Unpublished'} admin project "${projectName(project)}"`
  });
}

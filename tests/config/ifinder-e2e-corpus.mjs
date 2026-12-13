// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The index of the iFinder stand-in of the real-server iFinder browser suite:
 * the contract corpus of the server tests (`contractCorpus()` of
 * `server/tests/helpers/ifinderSearchCorpus.js`, built from the S6a contract
 * fixtures: the profiles `contracts`, `offers` and `intranet`, 143 documents
 * for `rahmenvertrag`, the facets of page 1), with two changes:
 *
 * - the document {@link ADA_ONLY} has readers, Ada and the admin, so Bob's
 *   searches leave it out (per-user ACL on the token's `sub`, `ifinderStandIn.js`);
 * - `facetEntries` is set, so the stand-in lists the children of a folder
 *   (`action=getfacetentries`, slice S4b) and the browser shows its Folder
 *   group (S8). The corpus already lists `navigationTree` as hierarchical, and
 *   each document carries its path: SharePoint (99) › Einkauf (61) ›
 *   Verträge (9) › 2025 (4), and so on. Without it the stand-in answers
 *   "Invalid action", E4 fails and the browser hides the group.
 *
 * Imported by the stack script only (it pulls in server test helpers).
 */

import { contractCorpus } from '../../server/tests/helpers/ifinderSearchCorpus.js';
import { ADA, ADA_ONLY, ADMIN } from './ifinder-e2e-scenario.mjs';

/**
 * A fresh copy of the suite's index. Each call returns a new object, so a
 * spec that renames a document or changes its readers changes only the copy
 * the stand-in answers from until the next reset.
 *
 * @returns {Object} A result set for `startIFinderStandIn`.
 */
export function suiteCorpus() {
  const corpus = contractCorpus();
  const restricted = corpus.documents.find(document => document.id === ADA_ONLY.documentId);
  if (!restricted) throw new Error(`The contract corpus has no document ${ADA_ONLY.documentId}`);
  restricted.readers = [ADA.email, ADMIN.email];
  // The stand-in's defaults: up to 5000 children per folder, no date blocks.
  corpus.facetEntries = {};
  return corpus;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The index of the iFinder stand-in of the real-server iFinder browser suite:
 * the contract corpus of the server tests (`contractCorpus()` of
 * `server/tests/helpers/ifinderSearchCorpus.js`, built from the S6a contract
 * fixtures: the profiles `contracts`, `offers` and `intranet`, 143 documents
 * for `rahmenvertrag`, the facets of page 1), with one change: the document
 * {@link ADA_ONLY} has readers, Ada and the admin, so Bob's searches leave it
 * out (per-user ACL on the token's `sub`, `ifinderStandIn.js`).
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
  return corpus;
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import {
  fetchIntegrationFileMetadata,
  fetchIntegrationFilesProbe
} from '../../../api/endpoints/integrationFiles';
import {
  documentFailureKind,
  documentRefOf,
  pendingDocumentKey,
  pendingDocumentsOf,
  pendingOfKey
} from '../utils/pendingDocument';

/** The integration answered 404 because it has no details route, not because the document is gone. */
const NO_DETAILS_CODE = 'DOCUMENT_DETAILS_UNAVAILABLE';

/** Statuses of a document that is ruled out: it is not handed on. */
const UNREADABLE = new Set(['noAccess', 'notFound']);

/**
 * The status of the link as a whole from the statuses of its documents: `ready` when one of them is
 * there, `unverified` when none is ruled out but none could be checked, and when every one is ruled
 * out `noAccess` if one of them is not readable, else `notFound`.
 *
 * @param {string[]} statuses
 * @returns {string}
 */
function overallStatusOf(statuses) {
  if (statuses.includes('ready')) return 'ready';
  if (statuses.some(status => !UNREADABLE.has(status))) return 'unverified';
  return statuses.includes('noAccess') ? 'noAccess' : 'notFound';
}

/** Checks one document; its title when it is there. */
async function checkDocument({ integration, doc, signal }) {
  try {
    const details = await fetchIntegrationFileMetadata({
      integration,
      ref: documentRefOf(doc),
      signal
    });
    return { documentId: doc.documentId, status: 'ready', title: String(details?.title || '') };
  } catch (err) {
    const httpStatus = err?.response?.status;
    const failure = documentFailureKind(httpStatus);
    const noDetails = httpStatus === 404 && err?.response?.data?.code === NO_DETAILS_CODE;
    return {
      documentId: doc.documentId,
      status: noDetails || failure === 'failed' ? 'unverified' : failure,
      title: ''
    };
  }
}

/**
 * Checks, with the signed-in user's own rights, that the integration a link names can hand
 * documents to this user and that its documents exist and may be read, so the picker can say so
 * before an app is chosen instead of after.
 *
 * `status`, for the link as a whole:
 * - `none`        no pending document
 * - `checking`    the integration or a document has not answered yet
 * - `ready`       a document is there (`title` filled in when the link names just one)
 * - `unavailable` the integration is not installed, not configured or not granted (404/403 of the
 *                 probe): no document can come from it
 * - `noAccess`    no document is readable, and at least one is not readable (401/403)
 * - `notFound`    no document exists (404)
 * - `unverified`  the checks themselves failed (5xx, network) or the integration has no details
 *                 route: no document is ruled out, and the chat reports a real failure
 *
 * `readableIds` are the ids to hand on: every id while the checks run or when they could not tell,
 * else those not ruled out. `leftOut` counts the documents ruled out while others are handed on.
 *
 * `info` is the probe's answer (`{ id, definition, type, name }`) once the integration answered
 * (also while the document details are still loading), which is what an app's bindings are matched
 * against.
 *
 * @param {{documentIds: string[], integration: string, searchProfile?: string}|null} pending
 * @returns {{status: string, title: string, info: Object|null, readableIds: string[], leftOut: number}}
 */
export default function usePendingDocumentCheck(pending) {
  const key = pendingDocumentKey(pending);
  const [result, setResult] = useState({ key: null });
  useEffect(() => {
    if (!key) return undefined;
    // Everything the check needs is in the key, so it restarts only for another link, not for a
    // new object with the same documents.
    const current = pendingOfKey(key);
    const { integration } = current;
    const docs = pendingDocumentsOf(current);
    const controller = new AbortController();
    const { signal } = controller;
    const settle = (status, rest = {}) => {
      if (!signal.aborted) setResult({ key, status, title: '', info: null, checks: [], ...rest });
    };

    void (async () => {
      let info;
      try {
        info = await fetchIntegrationFilesProbe({ integration, signal });
      } catch (err) {
        const httpStatus = err?.response?.status;
        return settle(httpStatus === 404 || httpStatus === 403 ? 'unavailable' : 'unverified');
      }
      // The integration answered: the picker can narrow its apps by the binding now, without
      // waiting for the (slower) document details.
      if (!signal.aborted) setResult({ key, status: 'checking', title: '', info, checks: [] });
      const checks = await Promise.all(
        docs.map(doc => checkDocument({ integration, doc, signal }))
      );
      return settle(overallStatusOf(checks.map(check => check.status)), {
        info,
        title: checks.length === 1 ? checks[0].title : '',
        checks
      });
    })();

    return () => controller.abort();
  }, [key]);

  return useMemo(() => {
    const allIds = key ? pendingOfKey(key).documentIds : [];
    if (!key) return { status: 'none', title: '', info: null, readableIds: [], leftOut: 0 };
    // A result for a previous link is stale until the new check answers.
    if (result.key !== key) {
      return { status: 'checking', title: '', info: null, readableIds: allIds, leftOut: 0 };
    }
    const ruledOut = new Set(
      (result.checks || [])
        .filter(check => UNREADABLE.has(check.status))
        .map(check => check.documentId)
    );
    const readableIds = allIds.filter(id => !ruledOut.has(id));
    return {
      status: result.status,
      title: result.title || '',
      info: result.info || null,
      readableIds,
      leftOut: readableIds.length > 0 ? ruledOut.size : 0
    };
  }, [key, result]);
}

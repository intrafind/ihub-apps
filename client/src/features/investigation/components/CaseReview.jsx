// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { downloadReport, fetchCaseDocuments, fetchResult, fetchReview } from '../api';
import { changesLost, reviewSaved, useReview } from '../hooks/useReview';
import InvestigationWorkspace from '../InvestigationWorkspace';
import Spoken from './Spoken';

/** The result of a case in the workspace, with the review the server keeps. */
export default function CaseReview(props) {
  const { t } = useTranslation();
  const { id } = props.record;
  const [loaded, setLoaded] = useState(null);
  const [error, setError] = useState(null);
  const [conflict, setConflict] = useState(false);

  const openRef = useRef(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      await reviewSaved(id);
      const [documents, result, review] = await Promise.all([
        fetchCaseDocuments(id),
        fetchResult(id),
        fetchReview(id)
      ]);
      // Only a page that is still open can say it.
      if (!openRef.current) return;
      if (changesLost(id, review.revision)) setConflict(true);
      setLoaded(before => ({ documents, result, review, count: (before?.count || 0) + 1 }));
    } catch (failure) {
      setError(failure);
    }
  }, [id]);
  useEffect(() => {
    openRef.current = true;
    load();
    return () => {
      openRef.current = false;
    };
  }, [load]);

  if (error) {
    return (
      <div className="px-4 py-10 text-center text-sm text-danger">
        <Spoken onAppear className="mb-3">
          {apiErrorMessage(error, t)}
        </Spoken>
        <Button variant="secondary" onClick={load}>
          {t('common.retry', 'Retry')}
        </Button>
      </div>
    );
  }
  if (!loaded) return <LoadingSpinner message={t('common.loading', 'Loading...')} />;
  return (
    <LoadedReview
      key={loaded.count}
      {...props}
      {...loaded}
      conflict={conflict}
      onConflict={load}
      onConflictSeen={() => setConflict(false)}
    />
  );
}

function LoadedReview({
  record,
  documents,
  result,
  review: stored,
  conflict,
  onConflict,
  onConflictSeen,
  onRunAgain,
  running,
  runError,
  onShowDocuments
}) {
  const { t } = useTranslation();
  const { review, change, flush, state, error } = useReview(record.id, stored, { onConflict });
  const [exportError, setExportError] = useState(null);
  const caseInfo = useMemo(
    () => ({
      caseId: record.id,
      title: record.title,
      reference: record.reference,
      language: record.language
    }),
    [record.id, record.title, record.reference, record.language]
  );

  const exportReport = async () => {
    setExportError(null);
    // The server writes the file from the review it has.
    if (!(await flush())) return;
    try {
      if (!(await downloadReport(record.id)))
        setExportError(
          t('investigation.report.downloadFailed', 'The report could not be downloaded. Try again.')
        );
    } catch (failure) {
      setExportError(apiErrorMessage(failure, t));
    }
  };
  const runAgain = async () => {
    if (await flush()) onRunAgain();
  };
  const showDocuments = async () => {
    if (await flush()) onShowDocuments();
  };
  const problem = exportError || runError || (error && apiErrorMessage(error, t));
  const banner =
    'flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2 text-sm';

  return (
    <>
      {conflict && (
        <div className={`${banner} bg-warning-subtle text-fg`}>
          <Spoken onAppear as="span" className="min-w-0 flex-1 basis-60">
            {t(
              'investigation.review.conflict',
              'The review was changed somewhere else, so it was loaded again. Your last change was not saved: check it and make it again.'
            )}
          </Spoken>
          <Button size="sm" variant="secondary" onClick={onConflictSeen}>
            {t('common.close', 'Close')}
          </Button>
        </div>
      )}
      {problem && (
        <div className={`${banner} text-danger`}>
          <Spoken onAppear as="span" className="min-w-0 flex-1 basis-60">
            {problem}
          </Spoken>
          {state === 'failed' && (
            <Button size="sm" variant="secondary" onClick={flush}>
              {t('investigation.review.saveAgain', 'Save again')}
            </Button>
          )}
        </div>
      )}
      {record.isResultOutdated && (
        <div className={`${banner} bg-subtle text-fg`}>
          <span className="min-w-0 flex-1 basis-60">
            {t(
              'investigation.review.outdated',
              'The documents changed after this result was made. Read the case again to include them.'
            )}
          </span>
          <Button size="sm" loading={running} onClick={runAgain}>
            {t('investigation.setup.runAgain', 'Read the case again')}
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <InvestigationWorkspace
          caseInfo={caseInfo}
          documents={documents}
          result={result}
          review={review}
          onReviewChange={change}
          onExport={exportReport}
          toolbar={
            <>
              <span className="text-xs text-fg-tertiary">
                {state === 'saving' && t('investigation.review.saving', 'Saving…')}
                {state === 'saved' && t('investigation.review.saved', 'Saved')}
                {state === 'failed' && t('investigation.review.notSaved', 'Not saved')}
              </span>
              <Button size="sm" variant="ghost" onClick={showDocuments}>
                {t('investigation.review.documents', 'Documents and model')}
              </Button>
            </>
          }
        />
      </div>
    </>
  );
}

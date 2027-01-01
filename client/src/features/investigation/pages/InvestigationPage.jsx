// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import {
  deleteInvestigation,
  errorCodeOf,
  fetchInvestigation,
  runInvestigation,
  stopInvestigation
} from '../api';
import { isActive } from '../caseStatus';
import CaseReview from '../components/CaseReview';
import CaseSetup from '../components/CaseSetup';
import Spoken from '../components/Spoken';

const POLL_EVERY_MS = 5000;

/** `/investigations/:id`: a case from its documents to the reviewed report. */
export default function InvestigationPage() {
  const { id } = useParams();
  return <Case key={id} id={id} />;
}

function Case({ id }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const acknowledgement = useAiAcknowledgement();
  const [record, setRecord] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // Set once the person chose; until then a finished case opens with its result.
  const [chosenView, setChosenView] = useState(null);

  // Some fields come only with the case itself, not with the answer to an action.
  const merge = useCallback(next => setRecord(before => ({ ...before, ...next })), []);
  // Counts the actions: an answer asked for before one says how the case was, not how it is.
  const actionsRef = useRef(0);
  const committed = next => {
    actionsRef.current += 1;
    merge(next);
  };
  const reload = useCallback(async () => {
    const asked = actionsRef.current;
    try {
      const next = await fetchInvestigation(id);
      if (asked !== actionsRef.current) return;
      merge(next);
      setLoadError(null);
    } catch (failure) {
      setLoadError(failure);
    }
  }, [id, merge]);
  useEffect(() => {
    reload();
  }, [reload]);

  const active = isActive(record?.status);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(reload, POLL_EVERY_MS);
    return () => clearInterval(timer);
  }, [active, reload]);

  const act = async (name, request) => {
    setBusy(name);
    setActionError(null);
    try {
      return await request();
    } catch (failure) {
      setActionError(apiErrorMessage(failure, t));
      // It may have been started or stopped in another tab.
      if (failure?.response?.status === 409) await reload();
      return undefined;
    } finally {
      setBusy(null);
    }
  };
  const run = modelId =>
    act('run', async () => {
      const start = () => runInvestigation(id, modelId);
      const started = await (acknowledgement
        ? acknowledgement.runWithAcknowledgement(start)
        : start());
      if (!started) return;
      setChosenView(null);
      committed(started);
    });
  const stop = () => act('stop', async () => committed(await stopInvestigation(id)));
  const remove = async () => {
    const removed = await act('delete', async () => {
      await deleteInvestigation(id);
      return true;
    });
    if (removed) navigate('/investigations', { replace: true });
  };

  if (!record || errorCodeOf(loadError) === 'INVESTIGATION_NOT_FOUND') {
    if (!loadError) return <LoadingSpinner message={t('common.loading', 'Loading...')} />;
    return (
      <div className="px-4 py-10 text-center text-sm">
        <Spoken onAppear className="text-danger">
          {apiErrorMessage(loadError, t)}
        </Spoken>
        <Link to="/investigations" className="mt-3 inline-block text-link underline">
          {t('investigation.page.back', 'All cases')}
        </Link>
      </div>
    );
  }

  const finished = record.hasResult && !active;
  const view = finished ? chosenView || (record.status === 'done' ? 'review' : 'setup') : 'setup';
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col">
      {view === 'review' ? (
        <CaseReview
          key={record.finishedAt}
          record={record}
          onRunAgain={() => (record.modelId ? run(record.modelId) : setChosenView('setup'))}
          running={busy === 'run'}
          runError={actionError}
          onShowDocuments={() => setChosenView('setup')}
        />
      ) : (
        <CaseSetup
          record={record}
          active={active}
          busy={busy}
          error={actionError || (loadError && apiErrorMessage(loadError, t))}
          onChanged={reload}
          onRun={run}
          onStop={stop}
          onDelete={() => {
            setActionError(null);
            setDeleting(true);
          }}
          onShowResult={finished ? () => setChosenView('review') : null}
        />
      )}
      <ConfirmDialog
        isOpen={deleting}
        danger
        irreversible
        title={t('investigation.delete.title', {
          title: record.title,
          defaultValue: 'Delete case “{{title}}”?'
        })}
        message={t(
          'investigation.delete.message',
          'Its documents, the result and your review are deleted.'
        )}
        confirmLabel={t('investigation.delete.confirm', 'Delete case')}
        busy={busy === 'delete'}
        error={deleting ? actionError : null}
        onConfirm={remove}
        onDeny={() => setDeleting(false)}
      />
    </div>
  );
}

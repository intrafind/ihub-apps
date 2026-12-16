// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import {
  fetchUserWorkflow,
  fetchUserWorkflowShareTargets,
  updateUserWorkflowShares
} from '../../../api';
import PromptShareDialog from '../../prompts/components/PromptShareDialog';
import { userWorkflowErrorMessage } from '../utils/userWorkflowErrors';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * Who a personal workflow is shared with: the prompt share dialog with the
 * workflow API calls and texts. A list entry without its share list is loaded
 * first, so saving never drops existing shares.
 *
 * @param {Object} props
 * @param {Object} props.workflow - The list entry (`id`, `name`, optional `shares`).
 * @param {() => void} props.onClose
 * @param {(workflow: Object) => void} props.onSaved
 */
function UserWorkflowShareDialog({ workflow, onClose, onSaved }) {
  const { t, i18n } = useTranslation();
  const [loaded, setLoaded] = useState(() => (Array.isArray(workflow.shares) ? workflow : null));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (Array.isArray(workflow.shares)) return undefined;
    let active = true;
    fetchUserWorkflow(workflow.id)
      .then(detail => {
        if (active) setLoaded({ ...detail, shares: detail?.shares || [] });
      })
      .catch(err => {
        if (active) setError(userWorkflowErrorMessage(err, t));
      });
    return () => {
      active = false;
    };
  }, [workflow, t]);

  if (!loaded) {
    return (
      <Modal isOpen onClose={onClose} maxWidthClassName="max-w-xl">
        <div className="p-6">
          {error ? <p className="text-sm text-danger">{error}</p> : <LoadingSpinner />}
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm rounded-control border border-line-control text-fg hover:bg-subtle"
            >
              {t('common.close', 'Close')}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <PromptShareDialog
      // The dialog shows the name as text: a workflow's name is per language.
      prompt={{ ...loaded, name: getLocalizedContent(loaded.name, i18n.language) || loaded.id }}
      onClose={onClose}
      onSaved={onSaved}
      fetchTargets={fetchUserWorkflowShareTargets}
      saveShares={updateUserWorkflowShares}
      errorMessage={userWorkflowErrorMessage}
      labels={{
        title: t('workflows.personal.share.title', 'Share workflow'),
        private: t('workflows.personal.share.private', 'Only you — this workflow is private'),
        help: t(
          'workflows.personal.share.help',
          '“Can use” lets people run the workflow and copy it. “Can edit” also lets them change its steps.'
        )
      }}
    />
  );
}

export default UserWorkflowShareDialog;

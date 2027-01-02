// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import useWorkflowList from '../../../workflows/hooks/useWorkflowList';
import { HELP_CLASS, INPUT_CLASS } from '../formStyles';

/**
 * Which form a new chat of the app opens with: its own input fields, or the
 * form of a workflow the app offers in chats (`app.startForm.workflow`).
 *
 * @param {Object} props
 * @param {string[]} [props.workflowIds] - `app.workflows`
 * @param {string} [props.value]
 * @param {(id: string|undefined) => void} props.onChange
 */
export default function StartFormWorkflowField({ workflowIds = [], value, onChange }) {
  const { t, i18n } = useTranslation();
  const { workflows, error, refetch } = useWorkflowList();
  // The chosen workflow always stays visible: while the list loads, and when the
  // app no longer lists it, so that the admin sees it and can choose another form.
  const ids = workflowIds.filter(id => {
    const workflow = workflows.find(item => item.id === id);
    return id === value || workflow?.chatIntegration?.enabled === true;
  });
  const detached = Boolean(value) && !workflowIds.includes(value);
  if (detached) ids.push(value);
  const nameOf = id =>
    getLocalizedContent(workflows.find(item => item.id === id)?.name, i18n.language) || id;

  return (
    <div>
      <label
        htmlFor="app-start-form-workflow"
        className="block text-sm font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
      >
        {t('admin.apps.edit.startFormSource')}
      </label>
      <select
        id="app-start-form-workflow"
        value={value || ''}
        onChange={event => onChange(event.target.value || undefined)}
        aria-describedby="app-start-form-workflow-help"
        className={`${INPUT_CLASS} mt-1`}
      >
        <option value="">{t('admin.apps.edit.startFormOwn')}</option>
        {ids.map(id => (
          <option key={id} value={id}>
            {t(
              detached && id === value
                ? 'admin.apps.edit.startFormWorkflowDetached'
                : 'admin.apps.edit.startFormWorkflow',
              { name: nameOf(id) }
            )}
          </option>
        ))}
      </select>
      {error && (
        <p className="mt-1 text-sm text-danger">
          {t('admin.apps.edit.startFormWorkflowsFailed')}{' '}
          <button type="button" onClick={() => void refetch()} className="font-medium underline">
            {t('common.retry', 'Retry')}
          </button>
        </p>
      )}
      <p id="app-start-form-workflow-help" className={HELP_CLASS}>
        {t('admin.apps.edit.startFormSourceHelp')}
      </p>
    </div>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * Where a workflow starts from the Workflows page: in a chat of an app that
 * offers it, or on a run page of its own.
 *
 * @param {Object} props
 * @param {Array<Object>} props.apps - The apps whose chat can start it (`appsForWorkflow`), one
 *   at least
 * @param {'chat'|'run'} props.place
 * @param {string} props.appId
 * @param {(choice: {place: 'chat'|'run', appId: string}) => void} props.onChange
 */
export default function StartPlaceField({ apps, place, appId, onChange }) {
  const { t, i18n } = useTranslation();
  const nameOf = app => getLocalizedContent(app.name, i18n.language) || app.id;
  const option = (value, label) => (
    <label className="flex cursor-pointer items-start gap-2 text-sm text-fg-secondary-strong">
      <input
        type="radio"
        name="workflow-start-place"
        value={value}
        checked={place === value}
        onChange={() => onChange({ place: value, appId })}
        className="mt-0.5 h-4 w-4 flex-none text-indigo-600 focus:ring-indigo-500"
      />
      {label}
    </label>
  );

  return (
    <fieldset className="border-t border-line px-4 py-3" data-testid="workflow-start-place">
      <legend className="sr-only">{t('workflows.startModal.place')}</legend>
      <div className="flex flex-col gap-2">
        {option('chat', t('workflows.startModal.placeChat'))}
        {place === 'chat' && apps.length > 1 && (
          <label className="ml-6 flex items-center gap-2 text-sm text-fg-muted">
            {t('workflows.startModal.app')}
            <select
              value={appId}
              onChange={event => onChange({ place, appId: event.target.value })}
              className="min-w-0 flex-1 rounded-control border border-line-control bg-surface px-2 py-1 text-sm text-fg focus:outline-hidden focus:ring-2 focus:ring-focus"
            >
              {apps.map(app => (
                <option key={app.id} value={app.id}>
                  {nameOf(app)}
                </option>
              ))}
            </select>
          </label>
        )}
        {option('run', t('workflows.startModal.placeRun'))}
      </div>
    </fieldset>
  );
}

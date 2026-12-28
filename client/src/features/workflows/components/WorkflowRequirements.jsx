// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

const ICONS = { webSearch: 'globe', ifinder: 'document-search' };

/** What a requirement is called, or what is wrong with it. */
function requirementText(t, { kind, available }) {
  if (kind === 'webSearch') {
    return available
      ? t('workflows.requirements.webSearch', 'Uses web search')
      : t('workflows.requirements.webSearchMissing', 'Web search is not set up');
  }
  return available
    ? t('workflows.requirements.ifinder', 'Uses iFinder')
    : t('workflows.requirements.ifinderMissing', 'iFinder is not set up');
}

/**
 * What a workflow needs from the installation, as the server says it
 * (`requirements` of `GET /api/workflows`): plain when it is there, a warning
 * when it is not.
 *
 * @param {Object} props
 * @param {Array<{kind: string, available: boolean}>} [props.requirements]
 */
export default function WorkflowRequirements({ requirements }) {
  const { t } = useTranslation();
  const known = (requirements || []).filter(({ kind }) => ICONS[kind]);
  if (known.length === 0) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1" data-testid="workflow-requirements">
      {known.map(requirement => (
        <span
          key={requirement.kind}
          className={`inline-flex items-center gap-1 ${requirement.available ? '' : 'text-warning'}`}
        >
          <Icon
            name={requirement.available ? ICONS[requirement.kind] : 'exclamation-triangle'}
            size="xs"
            aria-hidden="true"
          />
          {requirementText(t, requirement)}
        </span>
      ))}
    </span>
  );
}

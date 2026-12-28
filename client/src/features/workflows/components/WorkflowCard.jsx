// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import AppCard from '../../../shared/components/AppCard';
import Icon from '../../../shared/components/Icon';
import { needsOf } from '../utils/workflowCatalog';
import WorkflowRequirements from './WorkflowRequirements';

/**
 * The card of a workflow on the Workflows page: the shared app card with the
 * workflow's name, two lines of description and what it asks for when it
 * starts ("Needs: Topic, Audience"). The whole card opens the start dialog.
 *
 * @param {Object} props
 * @param {Object} props.workflow - The workflow definition.
 * @param {(workflow: Object) => void} props.onStart - Opens the start dialog.
 * @param {(workflow: Object) => void} [props.onEdit] - Shows an edit button (admins).
 * @param {boolean} [props.isFavorite=false]
 * @param {(event: Event, id: string) => void} [props.onToggleFavorite] - Shows the star.
 * @param {boolean} [props.showKind=false] - Says "Workflow", for a list that also holds agents.
 */
function WorkflowCard({
  workflow,
  onStart,
  onEdit,
  isFavorite = false,
  onToggleFavorite,
  showKind = false
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;

  const { shown, more } = needsOf(workflow, language);
  let needs;
  if (shown.length > 0) {
    const list = more > 0 ? `${shown.join(', ')} +${more}` : shown.join(', ');
    needs = t('workflows.card.needs', 'Needs: {{inputs}}', { inputs: list });
  }

  const app = {
    id: workflow.id,
    name: workflow.name,
    description: workflow.description,
    icon: workflow.icon || 'workflow',
    color: workflow.color
  };

  const editLabel = t('workflows.card.edit', 'Edit workflow');

  return (
    <div data-testid="workflow-card" data-workflow-id={workflow.id} className="h-full">
      <AppCard
        app={app}
        language={language}
        onSelect={() => onStart(workflow)}
        kindLabel={
          (showKind || needs || workflow.requirements?.length > 0) && (
            <>
              {showKind && <span>{t('agentsAndWorkflows.kind.workflow', 'Workflow')}</span>}
              {showKind && needs && <span aria-hidden="true"> · </span>}
              {needs && <span>{needs}</span>}
              <WorkflowRequirements requirements={workflow.requirements} />
            </>
          )
        }
        isFavorite={isFavorite}
        onToggleFavorite={onToggleFavorite}
        className="h-full"
        actions={
          onEdit ? (
            <button
              type="button"
              onClick={() => onEdit(workflow)}
              aria-label={editLabel}
              title={editLabel}
              className="flex w-8 h-8 items-center justify-center rounded-lg text-fg-muted hover:bg-subtle hover:text-fg"
            >
              <Icon name="pencil" size="sm" />
            </button>
          ) : null
        }
      />
    </div>
  );
}

export default WorkflowCard;

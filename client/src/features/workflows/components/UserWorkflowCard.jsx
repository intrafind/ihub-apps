// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AppCard from '../../../shared/components/AppCard';
import Icon from '../../../shared/components/Icon';
import ActionMenu from '../../../shared/components/ActionMenu';

/**
 * The card of a workflow a person built: the shared app card with what it
 * does, how many steps it has, whose it is and who it is shared with. The whole
 * card runs it, or shows its steps to someone who may not run it. Actions
 * follow the `permissions` the server computed for the viewer.
 *
 * @param {Object} props
 * @param {Object} props.workflow - `UserWorkflowView` from `/api/user-workflows`.
 * @param {(workflow: Object) => void} props.onRun
 * @param {(workflow: Object) => void} props.onEdit
 * @param {(workflow: Object) => void} props.onShare
 * @param {(workflow: Object) => void} props.onDuplicate
 * @param {(workflow: Object) => void} props.onDelete
 * @param {boolean} [props.isFavorite=false]
 * @param {(event: Event, id: string) => void} [props.onToggleFavorite]
 * @param {boolean} [props.showKind=false] - Says "Workflow", for a list that also holds agents.
 */
function UserWorkflowCard({
  workflow,
  onRun,
  onEdit,
  onShare,
  onDuplicate,
  onDelete,
  isFavorite = false,
  onToggleFavorite,
  showKind = false
}) {
  const { t, i18n } = useTranslation();
  const permissions = workflow.permissions || {};
  const name = getLocalizedContent(workflow.name, i18n.language) || workflow.id;
  const shareCount = Array.isArray(workflow.shares) ? workflow.shares.length : 0;
  // The Start step is not a step the person wrote.
  const stepCount = Math.max(0, (workflow.stepCount || 0) - 1);

  let whose;
  if (permissions.suspended === 'ownerGone') {
    whose = t('workflows.personal.card.noOwner', 'No owner');
  } else if (workflow.scope === 'shared') {
    whose = t('workflows.personal.card.sharedBy', 'Shared by {{name}}', {
      name: workflow.ownerName || workflow.ownerId
    });
  } else if (shareCount > 0) {
    whose = t('workflows.personal.card.sharedWith', 'Shared with {{count}}', { count: shareCount });
  } else {
    whose = t('workflows.personal.card.private', 'Only you');
  }

  const menuItems = [
    permissions.canShare && {
      id: 'share',
      label: t('workflows.personal.actions.share', 'Share'),
      icon: 'share',
      onSelect: () => onShare(workflow)
    },
    permissions.canDuplicate && {
      id: 'duplicate',
      label: t('workflows.personal.actions.duplicate', 'Make a copy'),
      icon: 'document-duplicate',
      onSelect: () => onDuplicate(workflow)
    },
    permissions.canDelete && {
      id: 'delete',
      label: t('workflows.personal.actions.delete', 'Delete'),
      icon: 'trash',
      danger: true,
      onSelect: () => onDelete(workflow)
    }
  ].filter(Boolean);

  const editLabel = permissions.canEdit
    ? t('workflows.personal.actions.editNamed', 'Edit {{name}}', { name })
    : t('workflows.personal.actions.viewNamed', 'View steps of {{name}}', { name });
  const iconButton =
    'flex w-8 h-8 items-center justify-center rounded-lg text-fg-muted hover:bg-subtle hover:text-fg';

  return (
    <div data-testid="user-workflow-card" data-workflow-id={workflow.id} className="h-full">
      <AppCard
        app={{
          id: workflow.id,
          name: workflow.name,
          description: workflow.description,
          icon: workflow.icon || 'workflow',
          color: workflow.color
        }}
        onSelect={() => (permissions.canRun ? onRun(workflow) : onEdit(workflow))}
        isFavorite={isFavorite}
        onToggleFavorite={onToggleFavorite}
        className="h-full"
        kindLabel={
          <>
            {showKind && (
              <>
                <span>{t('agentsAndWorkflows.kind.workflow', 'Workflow')}</span>
                <span aria-hidden="true"> · </span>
              </>
            )}
            <span>
              {t('workflows.personal.card.steps', '{{count}} steps', { count: stepCount })}
            </span>
            <span aria-hidden="true"> · </span>
            <span>{whose}</span>
            {permissions.suspended && (
              <span className="mt-1 block text-warning">
                {permissions.suspended === 'ownerGone'
                  ? t(
                      'workflows.personal.card.ownerGone',
                      'The account of its owner was deleted, so it does not run any more. Make a copy to keep using it. It is deleted on {{date}}.',
                      {
                        date: new Date(workflow.deletesAt).toLocaleDateString(i18n.language, {
                          dateStyle: 'medium'
                        })
                      }
                    )
                  : t(
                      'workflows.personal.card.suspended',
                      'Paused: the owner can no longer share it'
                    )}
              </span>
            )}
          </>
        }
        actions={
          <>
            {(permissions.canEdit || permissions.canView) && (
              <button
                type="button"
                onClick={() => onEdit(workflow)}
                aria-label={editLabel}
                title={editLabel}
                className={iconButton}
              >
                <Icon name={permissions.canEdit ? 'pencil' : 'eye'} size="sm" />
              </button>
            )}
            <ActionMenu
              label={t('workflows.personal.actions.more', 'More actions for {{name}}', { name })}
              items={menuItems}
              buttonClassName={iconButton}
            />
          </>
        }
      />
    </div>
  );
}

export default UserWorkflowCard;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import ActionMenu from '../../../shared/components/ActionMenu';

/**
 * A personal workflow in the "My workflows" tab: its name, what it does, how
 * many steps it has, whose it is and who it is shared with. Actions follow
 * the `permissions` the server computed for the viewer.
 *
 * @param {Object} props
 * @param {Object} props.workflow - `UserWorkflowView` from `/api/user-workflows`.
 * @param {(workflow: Object) => void} props.onRun
 * @param {(workflow: Object) => void} props.onEdit
 * @param {(workflow: Object) => void} props.onShare
 * @param {(workflow: Object) => void} props.onDuplicate
 * @param {(workflow: Object) => void} props.onDelete
 */
function UserWorkflowCard({ workflow, onRun, onEdit, onShare, onDuplicate, onDelete }) {
  const { t, i18n } = useTranslation();
  const permissions = workflow.permissions || {};
  const name = getLocalizedContent(workflow.name, i18n.language) || workflow.id;
  const description = getLocalizedContent(workflow.description, i18n.language) || '';
  const shareCount = Array.isArray(workflow.shares) ? workflow.shares.length : 0;
  // The Start step is not a step the person wrote.
  const stepCount = Math.max(0, (workflow.stepCount || 0) - 1);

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

  return (
    <div
      className="bg-surface rounded-lg shadow-md border border-line border-l-4 border-l-indigo-500 flex flex-col"
      data-testid="user-workflow-card"
    >
      <div className="p-4 flex-1 flex flex-col">
        <div className="flex items-start gap-3 mb-2">
          <div
            className="shrink-0 w-10 h-10 bg-indigo-100 dark:bg-indigo-900/40 rounded-full flex items-center justify-center"
            aria-hidden="true"
          >
            <Icon name="workflow" className="text-indigo-600 dark:text-indigo-400 w-5 h-5" />
          </div>
          <h3 className="font-semibold text-base text-fg leading-snug flex-1 break-words">
            {name}
          </h3>
          <ActionMenu
            label={t('workflows.personal.actions.more', 'More actions for {{name}}', { name })}
            items={menuItems}
          />
        </div>

        {description && (
          <p className="text-fg-secondary text-sm mb-3 line-clamp-3">{description}</p>
        )}

        <ul className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
          <li>{t('workflows.personal.card.steps', '{{count}} steps', { count: stepCount })}</li>
          {workflow.scope === 'shared' ? (
            <li>
              {t('workflows.personal.card.sharedBy', 'Shared by {{name}}', {
                name: workflow.ownerName || workflow.ownerId
              })}
            </li>
          ) : (
            <li>
              {shareCount > 0
                ? t('workflows.personal.card.sharedWith', 'Shared with {{count}}', {
                    count: shareCount
                  })
                : t('workflows.personal.card.private', 'Only you')}
            </li>
          )}
          {permissions.suspended && (
            <li className="text-warning">
              {t('workflows.personal.card.suspended', 'Paused: the owner can no longer share it')}
            </li>
          )}
        </ul>
      </div>

      <div className="flex gap-2 border-t border-line px-4 py-3">
        {permissions.canRun && (
          <button
            type="button"
            onClick={() => onRun(workflow)}
            className="inline-flex items-center gap-1.5 rounded-control bg-action px-3 py-1.5 text-sm font-medium text-white hover:bg-action-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
            aria-label={t('workflows.personal.actions.runNamed', 'Run {{name}}', { name })}
          >
            <Icon name="play" className="w-4 h-4" aria-hidden="true" />
            {t('workflows.personal.actions.run', 'Run')}
          </button>
        )}
        {(permissions.canEdit || permissions.canView) && (
          <button
            type="button"
            onClick={() => onEdit(workflow)}
            className="inline-flex items-center gap-1.5 rounded-control border border-line-control px-3 py-1.5 text-sm text-fg hover:bg-subtle focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
            aria-label={
              permissions.canEdit
                ? t('workflows.personal.actions.editNamed', 'Edit {{name}}', { name })
                : t('workflows.personal.actions.viewNamed', 'View steps of {{name}}', { name })
            }
          >
            <Icon
              name={permissions.canEdit ? 'pencil' : 'eye'}
              className="w-4 h-4"
              aria-hidden="true"
            />
            {permissions.canEdit
              ? t('workflows.personal.actions.edit', 'Edit')
              : t('workflows.personal.actions.view', 'View steps')}
          </button>
        )}
      </div>
    </div>
  );
}

export default UserWorkflowCard;

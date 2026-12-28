// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/** One labelled row: a term and its values, or a dash. */
function UsesRow({ id, label, values }) {
  return (
    <div className="contents" data-testid={`workflow-uses-${id}`}>
      <dt className="text-admin-fg-muted dark:text-admin-fg-muted-dark">{label}</dt>
      <dd className="text-admin-fg dark:text-admin-fg-dark break-words">
        {values.length > 0 ? values.join(', ') : '—'}
      </dd>
    </div>
  );
}

/**
 * What a marketplace workflow reaches outside itself, shown before it is
 * installed: the actions and tools it calls, where it searches and which
 * results it writes. For a workflow on the old node types it says so and
 * lists the node types. Installing grants none of the actions: an action of
 * an integration that is not installed fails when its step runs.
 *
 * @param {Object} props
 * @param {Object|null} [props.uses] - The item's `workflowUses` (server-derived)
 * @returns {JSX.Element|null}
 */
export default function MarketplaceWorkflowUses({ uses }) {
  const { t } = useTranslation();
  if (!uses) return null;
  const legacy = uses.format === 'legacy';

  return (
    <section data-testid="workflow-uses-section">
      <h3 className="text-sm font-semibold text-admin-fg-body dark:text-admin-fg-body-dark mb-2">
        {t('admin.marketplace.workflowUses.title', 'What this workflow uses')}
      </h3>
      {legacy && (
        <p className="mb-2 rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">
          {t(
            'admin.marketplace.workflowUses.legacy',
            'This workflow uses the old node types and does not start in this version. After you install it, Convert to steps gives you a draft you can finish.'
          )}
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <UsesRow
          id="actions"
          label={t('admin.marketplace.workflowUses.actions', 'Actions and tools')}
          values={uses.actions || []}
        />
        {!legacy && (
          <UsesRow
            id="sources"
            label={t('admin.marketplace.workflowUses.sources', 'Searches in')}
            values={uses.sources || []}
          />
        )}
        {!legacy && (
          <UsesRow
            id="results"
            label={t('admin.marketplace.workflowUses.results', 'Writes results')}
            values={uses.results || []}
          />
        )}
        {legacy && (
          <UsesRow
            id="node-types"
            label={t('admin.marketplace.workflowUses.nodeTypes', 'Old node types')}
            values={uses.nodeTypes || []}
          />
        )}
      </dl>
      <p className="mt-2 text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark">
        {t(
          'admin.marketplace.workflowUses.noGrant',
          'Installing grants no integration. An action of an integration that is not installed here fails when its step runs.'
        )}
      </p>
    </section>
  );
}

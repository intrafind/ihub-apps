// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { fetchAdminLegacyWorkflows, getAdminApiErrorMessage } from '../../../api/adminApi';

/** The page of the workflow docs that explains the move. */
const LEGACY_DOCS_PATH = '/admin/docs/workflows.md#legacy-workflows';

/** The "Legacy" chip of a workflow on the old node types (the server sets `legacy`). */
export function LegacyChip({ t }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning"
      title={t(
        'admin.workflows.legacy.chipTitle',
        'Uses the old node types and stops running when the old workflow engine is removed'
      )}
    >
      {t('admin.workflows.legacy.chip', 'Legacy')}
    </span>
  );
}

/** "Shipped with iHub", "From the marketplace", "Built here". */
function OriginLabel({ origin, t }) {
  if (origin === 'default') return t('admin.workflows.legacy.originDefault', 'Shipped with iHub');
  if (origin === 'marketplace')
    return t('admin.workflows.legacy.originMarketplace', 'From the marketplace');
  return t('admin.workflows.legacy.originCustom', 'Built here');
}

/** What starts the workflow or points at it, as one short line each. */
function ReferenceLines({ references, t }) {
  const lines = [];
  if (references.schedules > 0)
    lines.push(
      t('admin.workflows.legacy.schedules', '{{count}} schedule(s)', {
        count: references.schedules
      })
    );
  if (references.webhooks > 0)
    lines.push(
      t('admin.workflows.legacy.webhooks', '{{count}} webhook(s)', { count: references.webhooks })
    );
  if (references.chatTool)
    lines.push(t('admin.workflows.legacy.chatTool', 'Offered to chat apps as a tool'));
  for (const app of references.apps || []) {
    let line;
    if (app.via.includes('tool')) {
      line = t('admin.workflows.legacy.appTool', 'Tool and @mention in app {{id}}', {
        id: app.id
      });
    } else if (app.via.includes('listed')) {
      line = t(
        'admin.workflows.legacy.appListed',
        'Listed in app {{id}}, not active: chat integration is off',
        { id: app.id }
      );
    } else {
      line = t('admin.workflows.legacy.appMention', 'Can be mentioned in app {{id}}', {
        id: app.id
      });
    }
    lines.push(line);
  }
  if (lines.length === 0) {
    return (
      <span className="text-admin-fg-muted dark:text-admin-fg-muted-dark">
        {t('admin.workflows.legacy.nothingPoints', 'Only started by hand')}
      </span>
    );
  }
  return (
    <ul className="space-y-0.5">
      {lines.map(line => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/**
 * The notice above the workflow list: how many workflows still use the old
 * node types, that they keep running for now and will stop when the old
 * engine is removed, and, on request, the list of them with what points at
 * each. Shows nothing when every workflow uses steps.
 *
 * @param {Object} props
 * @param {number} props.legacyCount - Legacy workflows in the admin list.
 */
export default function LegacyWorkflowsNotice({ legacyCount }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [inventory, setInventory] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  if (!legacyCount) return null;

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || inventory || loading) return;
    setLoading(true);
    setError(null);
    try {
      setInventory(await fetchAdminLegacyWorkflows());
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      className="mt-6 rounded-md border border-warning bg-warning-subtle p-4"
      aria-labelledby="legacy-workflows-heading"
    >
      <div className="flex items-start gap-3">
        <Icon name="exclamation-triangle" className="h-5 w-5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <h2
            id="legacy-workflows-heading"
            className="text-sm font-semibold text-admin-fg dark:text-admin-fg-dark"
          >
            {t('admin.workflows.legacy.title', '{{count}} workflow(s) use the old node types', {
              count: legacyCount
            })}
          </h2>
          <p className="mt-1 text-sm text-admin-fg-body dark:text-admin-fg-body-dark">
            {t(
              'admin.workflows.legacy.body',
              'They run as before for now. A later release removes the old workflow engine, and then they stop running. Rebuild each one with steps before that.'
            )}{' '}
            <Link to={LEGACY_DOCS_PATH} className="font-medium underline">
              {t('admin.workflows.legacy.learnMore', 'How to move a workflow')}
            </Link>
          </p>
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls="legacy-workflows-list"
            className="mt-3 inline-flex items-center gap-1 rounded-md border border-button-secondary-border bg-button-secondary px-3 py-1.5 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover focus:outline-hidden focus:ring-2 focus:ring-focus"
          >
            <Icon name={open ? 'chevron-up' : 'chevron-down'} className="h-4 w-4" />
            {open
              ? t('admin.workflows.legacy.hide', 'Hide the list')
              : t('admin.workflows.legacy.show', 'Show what uses them')}
          </button>
        </div>
      </div>

      {open && (
        <div id="legacy-workflows-list" className="mt-4">
          {loading && (
            <p className="text-sm text-admin-fg-muted dark:text-admin-fg-muted-dark">
              {t('common.loading', 'Loading...')}
            </p>
          )}
          {error && <p className="text-sm text-danger">{error}</p>}
          {inventory && (
            <div className="overflow-x-auto rounded-md border border-line bg-admin-inset dark:bg-admin-inset-dark">
              <table className="min-w-full text-left text-sm">
                <thead className="text-xs uppercase text-admin-fg-muted dark:text-admin-fg-muted-dark">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('admin.workflows.legacy.colWorkflow', 'Workflow')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('admin.workflows.legacy.colOrigin', 'Origin')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('admin.workflows.legacy.colNodeTypes', 'Old node types')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('admin.workflows.legacy.colReferences', 'Started by or used in')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-admin-divider dark:divide-admin-divider-dark text-admin-fg-body dark:text-admin-fg-body-dark">
                  {inventory.items.map(item => (
                    <tr key={item.file} className="align-top">
                      <td className="px-3 py-2">
                        <div className="font-medium text-admin-fg dark:text-admin-fg-dark">
                          {getLocalizedContent(item.name, i18n.language) || item.id || item.file}
                        </div>
                        <div className="text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark">
                          {item.id || item.file}
                        </div>
                        {item.format === 'broken' && (
                          <div className="mt-1 text-xs text-danger">
                            {t(
                              'admin.workflows.legacy.broken',
                              'Cannot run: the file is not a valid workflow.'
                            )}
                          </div>
                        )}
                        {item.enabled === false && (
                          <div className="mt-1 text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark">
                            {t('admin.workflows.disabled', 'Disabled')}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <OriginLabel origin={item.origin} t={t} />
                      </td>
                      <td className="px-3 py-2">
                        {item.nodeTypes.length > 0 ? item.nodeTypes.join(', ') : '—'}
                      </td>
                      <td className="px-3 py-2">
                        <ReferenceLines references={item.references} t={t} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

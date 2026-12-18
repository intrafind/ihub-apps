// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadGate from '../components/AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import LimitCategoryDrawer from '../components/limits/LimitCategoryDrawer';
import { limitCategories, limitFieldText } from '../components/limits/limitLabels';
import { formatInForce } from '../utils/limitValues';

/** The fields each summary card names, at most three; the rest are counted. */
const SUMMARY_FIELDS = {
  usage: ['usage.allModels.day', 'usage.allModels.week', 'usage.allModels.month'],
  storage: ['storage.maxUserBytes', 'storage.maxFileBytes', 'storage.maxServerBytes'],
  retention: ['retention.keptChats', 'retention.temporaryChats', 'retention.originalFiles'],
  runs: [
    'runs.interactive.maxWallClockMinutes',
    'runs.interactive.maxToolRounds',
    'runs.unattended.maxConcurrent'
  ]
};

/**
 * One category as a summary card: its title, what it covers, up to three
 * values in force, how many more it holds, and Edit.
 */
function LimitSummaryCard({ category, items, onEdit }) {
  const { t, i18n } = useTranslation();
  const byId = Object.fromEntries(items.map(item => [item.id, item]));
  const shown = SUMMARY_FIELDS[category.id].map(id => byId[id]).filter(Boolean);
  const more = items.length - shown.length;
  const titleId = `limits-card-${category.id}`;
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col rounded-lg border border-line bg-surface p-5 shadow-xs"
      data-testid={`limits-card-${category.id}`}
    >
      <div className="flex items-start gap-3">
        <Icon name={category.icon} className="mt-0.5 h-5 w-5 shrink-0 text-fg-muted" />
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-fg">
            {category.title}
          </h2>
          <p className="mt-1 text-sm text-fg-muted">{category.description}</p>
        </div>
      </div>
      <dl className="mt-4 space-y-1.5 text-sm">
        {shown.map(item => (
          <div key={item.id} className="flex flex-wrap justify-between gap-x-4">
            <dt className="text-fg-secondary">{limitFieldText(t, item.id).label}</dt>
            <dd className="font-medium text-fg">{formatInForce(item, t, i18n.language)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto flex items-center justify-between gap-3 pt-4">
        <span className="text-xs text-fg-muted">
          {more > 0
            ? t('admin.limits.moreSettings', '{{count}} more settings', { count: more })
            : ''}
        </span>
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          onClick={event => onEdit(category, event.currentTarget)}
          aria-describedby={titleId}
          data-testid={`limits-edit-${category.id}`}
        >
          {t('common.edit', 'Edit')}
        </button>
      </div>
    </section>
  );
}

/**
 * Admin → Platform → Limits & retention (`/admin/limits`): every
 * installation-wide limit and retention period in four categories (Usage,
 * Storage, Retention, Runs). Each card shows what is in force; Edit opens the
 * category's editor. Groups that change a category for their members are
 * listed under the cards, with a link to each group.
 */
function AdminLimitsPage() {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [saved, setSaved] = useState(null);

  const apply = useCallback(next => setData(next), []);
  const load = useAdminConfigLoad({
    sources: {
      limits: {
        load: async () => (await makeAdminApiCall('/admin/limits')).data,
        onLoad: apply
      }
    }
  });

  const categories = useMemo(() => limitCategories(t), [t]);
  const items = useMemo(() => data?.items || [], [data]);
  const itemsOf = useCallback(id => items.filter(item => item.category === id), [items]);
  const openItems = useMemo(() => (open ? itemsOf(open.id) : []), [open, itemsOf]);

  const categoryTitle = id => categories.find(category => category.id === id)?.title || id;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg">
          {t('admin.limits.title', 'Limits & retention')}
        </h1>
        <p className="mt-1 text-sm text-fg-muted">
          {t(
            'admin.limits.description',
            'Defaults for everyone: what one person may use and store, how long things are kept, and how long runs may take. Changes apply without a restart.'
          )}
        </p>
      </div>

      {saved && (
        <p className="mb-4 text-sm text-success" data-testid="limits-saved">
          {saved}
        </p>
      )}

      {load.status !== 'ready' ? (
        <AdminLoadGate load={load} resourceLabel={t('admin.limits.title', 'Limits & retention')}>
          {() => null}
        </AdminLoadGate>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            {categories.map(category => (
              <LimitSummaryCard
                key={category.id}
                category={category}
                items={itemsOf(category.id)}
                onEdit={next => {
                  setSaved(null);
                  setOpen(next);
                }}
              />
            ))}
          </div>

          <div className="mt-6 space-y-2 text-sm text-fg-muted">
            {data.groupOverrides?.length > 0 ? (
              <p data-testid="limits-group-overrides">
                {t('admin.limits.groupOverrides', 'Groups that change these for their members:')}{' '}
                {data.groupOverrides.map((group, index) => (
                  <span key={group.id}>
                    {index > 0 && ' · '}
                    <Link
                      to={`/admin/groups/${encodeURIComponent(group.id)}`}
                      className="text-link underline"
                    >
                      {group.name}
                    </Link>{' '}
                    ({group.categories.map(categoryTitle).join(', ')})
                  </span>
                ))}
              </p>
            ) : (
              <p>
                {t(
                  'admin.limits.noGroupOverrides',
                  'No group changes these. On its own page, a group can lower token budgets, file storage and run limits, and change retention, for its members.'
                )}
              </p>
            )}
            <p>
              {t(
                'admin.limits.monitorHint',
                'Who is close to a limit is shown under Usage Reports.'
              )}{' '}
              <Link to="/admin/usage?tab=limits" className="text-link underline">
                {t('admin.limits.monitorLink', 'See who is near a limit')}
              </Link>
            </p>
          </div>
        </>
      )}

      <LimitCategoryDrawer
        key={open?.id || 'closed'}
        category={open}
        items={openItems}
        onClose={() => setOpen(null)}
        onSaved={(next, category, { keepOpen = false } = {}) => {
          setData(next);
          if (keepOpen) return;
          setOpen(null);
          const text = t(
            'admin.limits.savedMessage',
            '{{category}} saved. It applies right away.',
            {
              category: category?.title || ''
            }
          );
          setSaved(text);
          announce(text);
        }}
      />
    </div>
  );
}

export default AdminLimitsPage;

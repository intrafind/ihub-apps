// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ActionMenu from '../../../shared/components/ActionMenu';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Switch from '../../../shared/components/Switch';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import {
  CALLOUT_CLASS,
  DANGER_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import {
  deleteGuardrail,
  fetchGuardrails,
  fetchGuardrailTemplates,
  saveGuardrail
} from '../../../api/guardrailsAdminApi';
import { fetchGuardrailSummary } from '../../../api/usageReportsAdminApi';
import { fetchLastEvalResults } from '../../../api/guardrailEvalAdminApi';
import LastEvaluationBadge from '../components/guardrails/LastEvaluationBadge';
import { canEvaluate } from '../components/guardrails/evalUi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';
import {
  ActionBadge,
  StageChips,
  appliesSummary,
  detectorSummary,
  guardrailName,
  isActing,
  modeSwitchText,
  peopleText
} from '../components/guardrails/guardrailUi';

/** Messages a guardrail fired on: blocked, warned, masked or recorded. */
const messagesOf = stats =>
  stats ? stats.blocked + stats.warned + (stats.masked || 0) + stats.observed : 0;

function BrowserBadge({ browser }) {
  const { t } = useTranslation();
  const mode = browser?.enabled ? browser.mode || 'test' : 'off';
  return (
    <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
      <Icon name="computer-desktop" size="sm" />
      {t(`admin.guardrails.browser.${mode}`, mode)}
    </span>
  );
}

/**
 * Admin → Guardrails (`/admin/guardrails`): the content guardrails, what each
 * checks and does, and how often it fired in the last 7 days. A guardrail
 * that only records shows what it would have blocked; switching one to warn
 * or block asks first, with those numbers.
 */
export default function AdminGuardrailsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [guardrails, setGuardrails] = useState(null);
  const [etag, setEtag] = useState(null);
  // null until the counts of 7 days are loaded, and when they cannot be.
  const [stats, setStats] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null);
  const announce = useAnnounce();
  /** Shows the outcome above the list and says it to a screen reader. */
  const setMessage = next => {
    setNotice(next);
    if (next?.text) announce(next.text);
  };
  // A confirmation keeps the revision it was opened on, so confirming it after
  // someone else changed the guardrails is refused instead of overwriting them.
  const [pending, setPending] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [busy, setBusy] = useState(null);
  // The newest evaluation result per guardrail: `null` when never evaluated.
  const [lastResults, setLastResults] = useState({});

  const load = useCallback(async () => {
    try {
      const { items, etag: revision } = await fetchGuardrails();
      setGuardrails(items);
      setEtag(revision);
      setLoadError(null);
      // A help, like the counts: the list works without it.
      void fetchLastEvalResults()
        .then(results =>
          // Never evaluated is `null`; a failed request leaves the badges out.
          setLastResults(Object.fromEntries(items.map(g => [g.id, results[g.id] ?? null])))
        )
        .catch(() => setLastResults({}));
    } catch (error) {
      setLoadError(getAdminApiErrorMessage(error));
    }
    // The counts are a help, the list works without them (usage tracking off).
    fetchGuardrailSummary({ range: '7d' })
      .then(summary =>
        // Not recording (usage tracking off): the counts are unknown, not zero.
        setStats(
          summary?.recording === false
            ? null
            : Object.fromEntries((summary?.byGuardrail || []).map(row => [row.key, row]))
        )
      )
      .catch(() => setStats(null));
  }, []);

  useEffect(() => {
    void load();
    fetchGuardrailTemplates()
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, [load]);

  const nameOf = guardrail => guardrailName(guardrail, i18n.language);
  const errorText = error =>
    error?.response?.status === 412
      ? t(
          'admin.guardrails.list.conflict',
          'Someone else changed the guardrails in the meantime. The list shows their version now; try again.'
        )
      : getAdminApiErrorMessage(error);

  const save = async (next, revision = etag) => {
    setBusy(next.id);
    try {
      // Every write changes the file's revision: keep the new one, so a
      // second change before the reload is not taken for someone else's.
      const { etag: saved } = await saveGuardrail(next.id, next, revision);
      if (saved) setEtag(saved);
      setMessage({
        type: 'success',
        text: t('admin.guardrails.list.saved', '"{{name}}" saved.', { name: nameOf(next) })
      });
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error) });
    } finally {
      // All switches stay off until the list shows the saved state.
      await load();
      setBusy(null);
    }
  };

  /** A change that starts warning or blocking asks first, with the hits of 7 days. */
  const change = (guardrail, changes) => {
    const next = { ...guardrail, ...changes };
    if (!isActing(guardrail) && isActing(next)) setPending({ guardrail: next, revision: etag });
    else void save(next);
  };

  const confirmDelete = async () => {
    const { guardrail, revision } = deleteTarget || {};
    setDeleteTarget(null);
    if (!guardrail) return;
    try {
      await deleteGuardrail(guardrail.id, revision);
      setMessage({
        type: 'success',
        text: t('admin.guardrails.list.deleted', '"{{name}}" deleted.', { name: nameOf(guardrail) })
      });
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error) });
    }
    await load();
  };

  const newItems = useMemo(
    () => [
      ...templates.map(template => ({
        id: template.templateId,
        label: guardrailName({ ...template.guardrail, id: template.templateId }, i18n.language),
        icon: 'document-duplicate',
        onSelect: () =>
          navigate('/admin/guardrails/new', { state: { template: template.guardrail } })
      })),
      {
        id: 'blank',
        label: t('admin.guardrails.list.blank', 'Start empty'),
        icon: 'plus',
        onSelect: () => navigate('/admin/guardrails/new')
      }
    ],
    [templates, i18n.language, navigate, t]
  );

  const pendingRow = pending && stats ? stats[pending.guardrail.id] : null;
  const pendingText = pending
    ? modeSwitchText({
        next: pending.guardrail,
        // No counts loaded: the dialog says the impact is unknown, not "nothing found".
        stats: stats && {
          events: messagesOf(pendingRow),
          people: pendingRow?.people || 0
        },
        t
      })
    : null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8" data-testid="admin-guardrails">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg-strong">
            {t('admin.guardrails.title', 'Guardrails')}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-fg-muted">
            {t(
              'admin.guardrails.subtitle',
              'Rules that check what people send to a model and what comes back: personal data, keys and passwords, words you name. A guardrail can only record what it finds, warn, or block. Matched text is never stored.'
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 self-start">
          <Link to="/admin/guardrails/evaluation" className={SECONDARY_BUTTON_CLASS}>
            <Icon name="beaker" size="sm" />
            {t('admin.guardrails.evaluation.title', 'Evaluation')}
          </Link>
          <Link to="/admin/guardrails/entity-models" className={SECONDARY_BUTTON_CLASS}>
            <Icon name="cpu-chip" size="sm" />
            {t('admin.guardrails.entityModels.title', 'Entity models')}
          </Link>
          <Link to="/admin/usage?tab=safety" className={SECONDARY_BUTTON_CLASS}>
            <Icon name="chart-bar" size="sm" />
            {t('admin.guardrails.list.safety', 'Safety report')}
          </Link>
          <ActionMenu
            label={t('admin.guardrails.list.add', 'New guardrail')}
            items={newItems}
            testId="guardrail-new"
            buttonClassName={PRIMARY_BUTTON_CLASS}
            buttonContent={
              <>
                <Icon name="plus" size="sm" />
                {t('admin.guardrails.list.add', 'New guardrail')}
                <Icon name="chevron-down" size="sm" />
              </>
            }
          />
        </div>
      </div>

      {notice && (
        <div
          className={`${notice.type === 'error' ? CALLOUT_CLASS.danger : CALLOUT_CLASS.success} mb-6`}
        >
          {notice.text}
        </div>
      )}

      {loadError ? (
        <AdminLoadError
          framed={false}
          title={t('admin.guardrails.list.loadError', 'The guardrails could not be loaded')}
          message={loadError}
          action={{ label: t('common.retry', 'Retry'), onClick: load }}
        />
      ) : guardrails === null ? (
        <AdminPageSkeleton rows={2} hasHeader={false} />
      ) : guardrails.length === 0 ? (
        <div className={CALLOUT_CLASS.info}>
          {t(
            'admin.guardrails.list.empty',
            'No guardrails yet. Start with a template under New guardrail.'
          )}
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {guardrails.map(guardrail => {
            const row = stats?.[guardrail.id];
            const messages = messagesOf(row);
            const enabled = guardrail.enabled !== false;
            return (
              <li
                key={guardrail.id}
                className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between"
                data-testid={`guardrail-row-${guardrail.id}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/admin/guardrails/${encodeURIComponent(guardrail.id)}`}
                      className="font-medium text-fg-strong hover:underline"
                    >
                      {nameOf(guardrail)}
                    </Link>
                    <span className="font-mono text-xs text-fg-muted">{guardrail.id}</span>
                    <ActionBadge action={guardrail.action} />
                    {!enabled && (
                      <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-fg-muted">
                        {t('admin.guardrails.list.off', 'Off')}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                    <StageChips stages={guardrail.stages} />
                    <span>{detectorSummary(guardrail, t)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{appliesSummary(guardrail.appliesTo, t)}</span>
                    <span aria-hidden="true">·</span>
                    <BrowserBadge browser={guardrail.browser} />
                  </div>
                  <p className="mt-1 text-xs text-fg-muted">
                    {messages > 0
                      ? t('admin.guardrails.list.hits', {
                          count: messages,
                          people: peopleText(row.people, t),
                          defaultValue: '{{count}} messages of {{people}} in 7 days'
                        })
                      : t('admin.guardrails.list.noHits', 'No hits in 7 days')}
                  </p>
                  {lastResults[guardrail.id] && (
                    <div className="mt-1">
                      <LastEvaluationBadge
                        guardrailId={guardrail.id}
                        result={lastResults[guardrail.id]}
                      />
                    </div>
                  )}
                  {enabled && guardrail.action === 'observe' && row?.observed > 0 && (
                    <p className="mt-1 text-xs text-warning">
                      {t('admin.guardrails.list.wouldHave', {
                        count: row.observed,
                        defaultValue: 'Recorded {{count}} messages in 7 days without acting.'
                      })}{' '}
                      <Link
                        to={`/admin/usage?tab=safety&f_guardrail=${encodeURIComponent(guardrail.id)}`}
                        className="underline hover:no-underline"
                      >
                        {t('admin.guardrails.list.reviewHits', 'Review hits')}
                      </Link>
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {!enabled && (
                    <button
                      type="button"
                      className={SECONDARY_BUTTON_CLASS}
                      disabled={busy !== null}
                      onClick={() => change(guardrail, { enabled: true, action: 'observe' })}
                    >
                      <Icon name="eye" size="sm" />
                      {t('admin.guardrails.list.turnOnObserve', 'Turn on in observe mode')}
                    </button>
                  )}
                  <Switch
                    size="sm"
                    checked={enabled}
                    disabled={busy !== null}
                    onChange={on => change(guardrail, { enabled: on })}
                    aria-label={t('admin.guardrails.list.toggle', 'Turn {{name}} on or off', {
                      name: nameOf(guardrail)
                    })}
                  />
                  <Link
                    to={`/admin/guardrails/${encodeURIComponent(guardrail.id)}`}
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    <Icon name="pencil" size="sm" />
                    {t('common.edit', 'Edit')}
                  </Link>
                  <button
                    type="button"
                    className={DANGER_BUTTON_CLASS}
                    onClick={() => setDeleteTarget({ guardrail, revision: etag })}
                    aria-label={t('admin.guardrails.list.deleteNamed', 'Delete {{name}}', {
                      name: nameOf(guardrail)
                    })}
                  >
                    <Icon name="trash" size="sm" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={pending !== null}
        title={pendingText?.title || ''}
        message={pendingText?.message}
        consequences={pendingText ? [pendingText.consequence] : []}
        details={
          pending ? (
            <LastEvaluationBadge
              guardrailId={pending.guardrail.id}
              result={lastResults[pending.guardrail.id]}
              variant="confirm"
              canEvaluate={canEvaluate(pending.guardrail)}
            />
          ) : null
        }
        confirmLabel={t('admin.guardrails.switch.confirm', 'Save and apply')}
        denyLabel={t('common.cancel', 'Cancel')}
        onConfirm={() => {
          const { guardrail, revision } = pending;
          setPending(null);
          void save(guardrail, revision);
        }}
        onDeny={() => setPending(null)}
      />
      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title={t('admin.guardrails.list.deleteTitle', 'Delete "{{name}}"?', {
          name: deleteTarget ? nameOf(deleteTarget.guardrail) : ''
        })}
        message={t(
          'admin.guardrails.list.deleteConfirm',
          'The guardrail stops checking at once. Its events stay in the Safety report.'
        )}
        confirmLabel={t('common.delete', 'Delete')}
        denyLabel={t('common.cancel', 'Cancel')}
        danger
        onConfirm={confirmDelete}
        onDeny={() => setDeleteTarget(null)}
      />
    </div>
  );
}

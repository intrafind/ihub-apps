// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Drawer from '../../../../shared/components/Drawer';
import ConfirmDialog from '../../../../shared/components/ConfirmDialog';
import { getAdminApiErrorMessage, makeAdminApiCall } from '../../../../api/adminApi';
import {
  fetchUsageLimitSettings,
  saveUsageLimitSettings
} from '../../../../api/usageLimitsAdminApi';
import { formatResetMoment } from '../../../../shared/utils/usageFormat';
import { useUnsavedChanges, deepEqual } from '../../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../UnsavedChangesDialog';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import {
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';
import { formOfItem, formatInForce, limitsPatch } from '../../utils/limitValues';
import LimitField from './LimitField';
import { limitBlockTitle, limitFieldText } from './limitLabels';

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** The reset schedule as the form holds it. */
function resetsForm(settings) {
  const resets = settings?.resets || {};
  return {
    dailyAt: resets.dailyAt || '00:00',
    weeklyOn: resets.weeklyOn || 'monday',
    weeklyAt: resets.weeklyAt || '00:00',
    monthlyAt: resets.monthlyAt || '00:00',
    timezone: resets.timezone || ''
  };
}

/** Items grouped by block, in catalog order. */
function blocksOf(items) {
  const blocks = [];
  for (const item of items) {
    let block = blocks.find(entry => entry.id === item.block);
    if (!block) {
      block = { id: item.block, items: [] };
      blocks.push(block);
    }
    block.items.push(item);
  }
  return blocks;
}

/**
 * The reset schedule of token budgets, edited inside the Usage editor. Saved
 * through `/api/admin/usage/limits/settings`, which also holds the budgets.
 */
function ResetScheduleFields({ settings, form, onChange }) {
  const { t, i18n } = useTranslation();
  const set = (key, value) => onChange({ ...form, [key]: value });
  return (
    <section aria-labelledby="limits-reset-schedule" className="space-y-3">
      <h3 id="limits-reset-schedule" className="text-sm font-semibold text-fg">
        {t('admin.usage.limits.schedule', 'Reset schedule')}
      </h3>
      <p className={HELP_CLASS}>
        {t(
          'admin.limits.resetsHint',
          'All token budgets reset at the same moments for everyone; monthly budgets on the 1st. A new schedule starts new windows right away.'
        )}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <label className={LABEL_CLASS}>
          {t('admin.usage.limits.dailyAt', 'Daily at')}
          <input
            type="time"
            className={`${INPUT_CLASS} mt-1`}
            value={form.dailyAt}
            onChange={event => set('dailyAt', event.target.value)}
          />
        </label>
        <label className={LABEL_CLASS}>
          {t('admin.usage.limits.monthlyAt', 'Monthly (1st) at')}
          <input
            type="time"
            className={`${INPUT_CLASS} mt-1`}
            value={form.monthlyAt}
            onChange={event => set('monthlyAt', event.target.value)}
          />
        </label>
        <label className={LABEL_CLASS}>
          {t('admin.usage.limits.weeklyOn', 'Weekly on')}
          <select
            className={`${INPUT_CLASS} mt-1`}
            value={form.weeklyOn}
            onChange={event => set('weeklyOn', event.target.value)}
          >
            {WEEKDAYS.map(day => (
              <option key={day} value={day}>
                {t(`admin.usage.limits.weekday.${day}`, day[0].toUpperCase() + day.slice(1))}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL_CLASS}>
          {t('admin.usage.limits.weeklyAt', 'Weekly at')}
          <input
            type="time"
            className={`${INPUT_CLASS} mt-1`}
            value={form.weeklyAt}
            onChange={event => set('weeklyAt', event.target.value)}
          />
        </label>
        <label className={`${LABEL_CLASS} col-span-2`}>
          {t('admin.usage.limits.timezone', 'Time zone')}
          <input
            type="text"
            className={`${INPUT_CLASS} mt-1`}
            value={form.timezone}
            placeholder={settings?.effectiveTimezone || ''}
            onChange={event => set('timezone', event.target.value)}
          />
        </label>
      </div>
      {settings?.nextResets && (
        <p className={HELP_CLASS} data-testid="limits-next-resets">
          {t(
            'admin.usage.limits.nextResets',
            'Next resets: daily {{day}}, weekly {{week}}, monthly {{month}}.',
            {
              day: formatResetMoment(settings.nextResets.day, t, i18n.language),
              week: formatResetMoment(settings.nextResets.week, t, i18n.language),
              month: formatResetMoment(settings.nextResets.month, t, i18n.language)
            }
          )}
        </p>
      )}
    </section>
  );
}

/** A field set elsewhere: its value and a link to its page, or where it is set. */
function ReadOnlyRow({ item }) {
  const { t, i18n } = useTranslation();
  const { label } = limitFieldText(t, item.id);
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
      <span className="text-fg">{label}</span>
      <span className="text-fg-muted">
        {formatInForce(item, t, i18n.language)}
        {' · '}
        {item.manageAt ? (
          <Link to={item.manageAt} className="text-link underline">
            {t('admin.limits.changeThere', 'Change')}
          </Link>
        ) : item.restartRequired ? (
          t('admin.limits.setInFileRestart', 'set in platform.json, needs a restart')
        ) : (
          t('admin.limits.setInFile', 'set in platform.json')
        )}
      </span>
    </div>
  );
}

/**
 * The editor of one category of Admin → Platform → Limits & retention: a
 * drawer (full height on phones) with the category's fields in blocks of a
 * few, rarely changed ones under "More". Saves only what changed, as one
 * PATCH of `/api/admin/limits`; the Usage editor also saves the reset
 * schedule. Closing with unsaved changes asks first. The page mounts it anew
 * for each category it opens (`key`), so it starts from what the server holds.
 *
 * @param {Object} props
 * @param {Object|null} props.category - `{ id, title, description }`, null when closed
 * @param {Array<Object>} props.items - The category's items of `/api/admin/limits`
 * @param {(data: Object, category: Object, options?: {keepOpen?: boolean}) => void} props.onSaved
 *   Called with the answer of the save; `keepOpen` when part of it is still to save
 * @param {() => void} props.onClose
 */
function LimitCategoryDrawer({ category, items, onSaved, onClose }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const isOpen = Boolean(category);
  const editable = useMemo(() => items.filter(item => !item.readOnly), [items]);
  const initial = useMemo(
    () => Object.fromEntries(editable.map(item => [item.id, formOfItem(item)])),
    [editable]
  );
  const [forms, setForms] = useState(initial);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const isUsage = category?.id === 'usage';
  const [resetSettings, setResetSettings] = useState(null);
  const [resets, setResets] = useState(null);

  useEffect(() => {
    if (!isOpen || !isUsage) return undefined;
    let cancelled = false;
    fetchUsageLimitSettings()
      .then(data => {
        if (cancelled) return;
        setResetSettings(data);
        setResets(resetsForm(data));
      })
      .catch(() => {
        if (!cancelled) setResetSettings(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, isUsage]);

  const pending = limitsPatch(editable, forms, initial);
  const resetsChanged =
    isUsage && resetSettings && resets && !deepEqual(resets, resetsForm(resetSettings));
  // A changed field counts even while it is wrong: Save then names the error.
  const dirty =
    Object.keys(pending.body).length > 0 ||
    Object.keys(pending.errors).length > 0 ||
    Boolean(resetsChanged);
  // The reset schedule counts too, so leaving the page asks before dropping it.
  const { blocker } = useUnsavedChanges(
    isOpen ? { forms: initial, resets: resetSettings ? resetsForm(resetSettings) : null } : null,
    isOpen ? { forms, resets: resetSettings ? resets : null } : null
  );

  const requestClose = () => {
    if (dirty && !saving) setConfirmClose(true);
    else onClose();
  };

  const save = async () => {
    const patch = limitsPatch(editable, forms, initial);
    setErrors(patch.errors);
    const missingTime =
      resetsChanged && ['dailyAt', 'weeklyAt', 'monthlyAt'].some(key => !resets[key]);
    if (Object.keys(patch.errors).length > 0 || missingTime) {
      const text = missingTime
        ? t('admin.limits.resets.timeRequired', 'Enter a time for every reset.')
        : t('admin.limits.fixErrors', 'Check the marked fields.');
      setMessage({ type: 'error', text });
      announce(text);
      return;
    }
    setSaving(true);
    setMessage(null);
    let data = null;
    try {
      if (Object.keys(patch.body).length > 0) {
        data = (await makeAdminApiCall('/admin/limits', { method: 'PATCH', body: patch.body }))
          .data;
      }
      if (resetsChanged) {
        // The settings endpoint also takes the budgets: send the ones in force now.
        const fresh = await fetchUsageLimitSettings();
        await saveUsageLimitSettings({
          allModels: fresh.allModels || {},
          resets: { ...resets, timezone: resets.timezone.trim() || null }
        });
      }
      if (!data) data = (await makeAdminApiCall('/admin/limits')).data;
      onSaved(data, category);
    } catch (error) {
      const reason = error?.response
        ? getAdminApiErrorMessage(error)
        : t('admin.limits.saveFailed', 'The limits could not be saved.');
      // The budgets were written before the schedule failed: show them as saved
      // and keep the drawer open with the schedule still to save.
      const text = data
        ? t(
            'admin.limits.resets.partlySaved',
            'Budgets saved. The reset schedule was not: {{reason}}',
            {
              reason
            }
          )
        : reason;
      if (data) onSaved(data, category, { keepOpen: true });
      setMessage({ type: 'error', text });
      announce(text);
    } finally {
      setSaving(false);
    }
  };

  const mainItems = items.filter(item => !item.advanced);
  const moreItems = items.filter(item => item.advanced);

  const renderBlocks = list =>
    blocksOf(list).map(block => (
      <section key={block.id} className="space-y-4" aria-labelledby={`limits-block-${block.id}`}>
        <h3 id={`limits-block-${block.id}`} className="text-sm font-semibold text-fg">
          {limitBlockTitle(t, block.id)}
        </h3>
        {block.items.map(item =>
          item.readOnly ? (
            <ReadOnlyRow key={item.id} item={item} />
          ) : (
            <LimitField
              key={item.id}
              item={item}
              form={forms[item.id] || formOfItem(item)}
              error={errors[item.id] || null}
              onChange={next => {
                setForms(prev => ({ ...prev, [item.id]: next }));
                setErrors(prev => {
                  if (!prev[item.id]) return prev;
                  const { [item.id]: _removed, ...rest } = prev;
                  return rest;
                });
              }}
            />
          )
        )}
      </section>
    ));

  return (
    <>
      <UnsavedChangesDialog blocker={blocker} />
      <Drawer
        isOpen={isOpen}
        onClose={requestClose}
        title={category?.title || ''}
        description={category?.description}
        size="md"
        bodyClassName="px-5 py-4"
        data-testid="limits-drawer"
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {message?.type === 'error' && (
              <p className="mr-auto text-sm text-danger">{message.text}</p>
            )}
            <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={requestClose}>
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={!dirty || saving}
              onClick={() => void save()}
              data-testid="limits-save"
            >
              {saving ? t('common.saving', 'Saving...') : t('common.save', 'Save')}
            </button>
          </div>
        }
      >
        {isOpen && (
          <form
            className="space-y-8"
            onSubmit={event => {
              event.preventDefault();
              if (dirty && !saving) void save();
            }}
          >
            {renderBlocks(mainItems)}
            {isUsage && resets && (
              <ResetScheduleFields settings={resetSettings} form={resets} onChange={setResets} />
            )}
            {isUsage && (
              <p className={HELP_CLASS}>
                {t(
                  'admin.limits.usageModelsHint',
                  'Each model can have its own budget per person, on the model page. Groups and people can only lower budgets.'
                )}{' '}
                <Link to="/admin/models" className="text-link underline">
                  {t('admin.nav.models', 'Models')}
                </Link>
              </p>
            )}
            {moreItems.length > 0 && (
              <details className="rounded-md border border-line p-3">
                <summary className="cursor-pointer text-sm font-medium text-fg">
                  {t('admin.limits.more', 'More')}
                </summary>
                <div className="mt-4 space-y-8">{renderBlocks(moreItems)}</div>
              </details>
            )}
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>
        )}
      </Drawer>
      <ConfirmDialog
        isOpen={confirmClose}
        onDeny={() => setConfirmClose(false)}
        onConfirm={() => {
          setConfirmClose(false);
          onClose();
        }}
        title={t('admin.limits.discardTitle', 'Discard your changes?')}
        message={t('admin.limits.discardMessage', 'The changes in this editor are not saved yet.')}
        confirmLabel={t('admin.limits.discard', 'Discard')}
        danger
        zIndexClassName="z-[60]"
      />
    </>
  );
}

export default LimitCategoryDrawer;

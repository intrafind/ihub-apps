// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createAnnouncement,
  deleteAnnouncement,
  fetchAdminAnnouncements,
  saveAnnouncementSettings,
  updateAnnouncement
} from '../../../api';
import { fetchAdminGroups } from '../../../api/adminApi';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { localized } from '../../notifications/notificationFormat';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { fieldErrorsOf } from '../utils/announcementFieldErrors';

const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'de', label: 'Deutsch' }
];
const INPUT =
  'mt-1 block w-full rounded-md border border-line-control bg-bg px-3 py-2 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';
const LABEL = 'block text-sm font-medium text-fg';
const BUTTON_PRIMARY =
  'inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2';
const BUTTON_SECONDARY =
  'inline-flex items-center gap-1.5 rounded-md border border-line-control bg-bg px-3 py-2 text-sm font-semibold text-fg hover:bg-sunken-hover disabled:opacity-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';

/** A time for a `datetime-local` input, in the browser's time zone. */
function toLocalInput(iso) {
  const date = new Date(iso || '');
  if (!Number.isFinite(date.getTime())) return '';
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value) {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** An empty form: info, for everyone, from now for a week. */
function emptyForm() {
  const now = Date.now();
  return {
    id: null,
    level: 'info',
    title: { en: '', de: '' },
    text: { en: '', de: '' },
    linkUrl: '',
    linkLabel: { en: '', de: '' },
    everyone: true,
    groups: [],
    startsAt: toLocalInput(new Date(now).toISOString()),
    endsAt: toLocalInput(new Date(now + 7 * 86_400_000).toISOString())
  };
}

function formOf(item) {
  return {
    id: item.id,
    level: item.level,
    title: { en: item.title?.en || '', de: item.title?.de || '' },
    text: { en: item.text?.en || '', de: item.text?.de || '' },
    linkUrl: item.link?.url || '',
    linkLabel: { en: item.link?.label?.en || '', de: item.link?.label?.de || '' },
    everyone: item.audience?.everyone === true,
    groups: item.audience?.groups || [],
    startsAt: toLocalInput(item.startsAt),
    endsAt: toLocalInput(item.endsAt),
    // The stored times, to the millisecond: the fields show only minutes.
    storedStartsAt: item.startsAt || null,
    storedEndsAt: item.endsAt || null
  };
}

/** The time of a field: the stored one while the field still shows it, so saving keeps it. */
function timeOf(value, stored) {
  if (stored && value === toLocalInput(stored)) return stored;
  return fromLocalInput(value);
}

/** Only the languages that have a text; null when none has. */
function texts(values) {
  const out = {};
  for (const { id } of LANGUAGES) if (values[id]?.trim()) out[id] = values[id].trim();
  return Object.keys(out).length > 0 ? out : null;
}

function bodyOf(form) {
  const label = texts(form.linkLabel);
  return {
    level: form.level,
    title: texts(form.title),
    text: texts(form.text) || {},
    link: form.linkUrl.trim() ? { url: form.linkUrl.trim(), ...(label ? { label } : {}) } : null,
    audience: form.everyone ? { everyone: true } : { groups: form.groups },
    // Cleared while changing one: it shows from now (left out, the server
    // would keep the stored start).
    startsAt:
      timeOf(form.startsAt, form.storedStartsAt) ||
      (form.id ? new Date().toISOString() : undefined),
    endsAt: timeOf(form.endsAt, form.storedEndsAt)
  };
}

/**
 * The form to write or change an announcement: kind, title and text per
 * language, an optional link, who sees it, from when and until when.
 */
function AnnouncementForm({
  form,
  setForm,
  groups,
  groupsError,
  onRetryGroups,
  saving,
  error,
  fieldErrors,
  onSave,
  onCancel
}) {
  const { t } = useTranslation();

  const [language, setLanguage] = useState('en');
  const baseId = useId();
  const ids = {
    title: `${baseId}-title`,
    text: `${baseId}-text`,
    url: `${baseId}-url`,
    label: `${baseId}-label`,
    from: `${baseId}-from`,
    until: `${baseId}-until`,
    heading: `${baseId}-heading`
  };
  const errors = fieldErrors || {};
  // A refused field says why under itself and is linked to that text.
  const invalid = field =>
    errors[field] ? { 'aria-invalid': true, 'aria-describedby': `${baseId}-${field}-error` } : {};
  const fieldError = field =>
    errors[field] ? (
      <p
        id={`${baseId}-${field}-error`}
        className="mt-1 text-xs text-danger-strong"
        data-testid={`announcement-${field}-error`}
      >
        {errors[field]}
      </p>
    ) : null;
  const set = patch => setForm(current => ({ ...current, ...patch }));
  const setText = (field, value) =>
    setForm(current => ({ ...current, [field]: { ...current[field], [language]: value } }));

  return (
    <section
      aria-labelledby={ids.heading}
      className="mt-6 rounded-lg border border-line bg-bg p-5"
      data-testid="announcement-form"
    >
      <h2 id={ids.heading} className="text-lg font-semibold text-fg">
        {form.id
          ? t('admin.announcements.edit', 'Change announcement')
          : t('admin.announcements.new', 'New announcement')}
      </h2>
      <form
        className="mt-4 space-y-4"
        onSubmit={event => {
          event.preventDefault();
          onSave();
        }}
      >
        {/* While saving nothing changes, so what is saved is what is shown. */}
        <fieldset disabled={saving} className="m-0 min-w-0 space-y-4 border-0 p-0">
          <fieldset>
            <legend className={LABEL}>{t('admin.announcements.kind', 'Kind')}</legend>
            <div className="mt-1 flex flex-wrap gap-4 text-sm">
              {[
                [
                  'maintenance',
                  t(
                    'admin.announcements.kinds.maintenance',
                    'Maintenance (banner above every page)'
                  )
                ],
                ['info', t('admin.announcements.kinds.info', 'Info (in the notifications)')]
              ].map(([level, label]) => (
                <label key={level} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="announcement-level"
                    value={level}
                    checked={form.level === level}
                    onChange={() => set({ level })}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <div
              role="tablist"
              aria-label={t('admin.announcements.language', 'Language')}
              className="flex gap-1 border-b border-line"
            >
              {LANGUAGES.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={language === entry.id}
                  onClick={() => setLanguage(entry.id)}
                  className={`-mb-px border-b-2 px-3 py-1.5 text-sm font-semibold ${
                    language === entry.id
                      ? 'border-primary text-fg'
                      : 'border-transparent text-fg-secondary'
                  }`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <div className="mt-3 space-y-3" role="tabpanel">
              <div>
                <label htmlFor={ids.title} className={LABEL}>
                  {t('admin.announcements.title', 'Title (optional)')}
                </label>
                <input
                  id={ids.title}
                  className={INPUT}
                  maxLength={120}
                  value={form.title[language]}
                  onChange={event => setText('title', event.target.value)}
                />
              </div>
              <div>
                <label htmlFor={ids.text} className={LABEL}>
                  {t('admin.announcements.text', 'Text')}
                </label>
                <textarea
                  id={ids.text}
                  className={INPUT}
                  rows={3}
                  maxLength={500}
                  value={form.text[language]}
                  onChange={event => setText('text', event.target.value)}
                  {...invalid('text')}
                />
                {fieldError('text')}
                <p className="mt-1 text-xs text-fg-tertiary">
                  {t(
                    'admin.announcements.textHint',
                    'Write it in English, German or both. People see their language, or the other one.'
                  )}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={ids.url} className={LABEL}>
                    {t('admin.announcements.linkUrl', 'Link (optional)')}
                  </label>
                  <input
                    id={ids.url}
                    className={INPUT}
                    placeholder={t(
                      'admin.announcements.linkPlaceholder',
                      '/pages/maintenance or https://…'
                    )}
                    value={form.linkUrl}
                    onChange={event => set({ linkUrl: event.target.value })}
                    {...invalid('url')}
                  />
                  {fieldError('url')}
                </div>
                <div>
                  <label htmlFor={ids.label} className={LABEL}>
                    {t('admin.announcements.linkLabel', 'Link text')}
                  </label>
                  <input
                    id={ids.label}
                    className={INPUT}
                    value={form.linkLabel[language]}
                    onChange={event => setText('linkLabel', event.target.value)}
                  />
                </div>
              </div>
            </div>
          </div>

          <fieldset>
            <legend className={LABEL}>{t('admin.announcements.audience', 'Who sees it')}</legend>
            <div className="mt-1 space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="announcement-audience"
                  checked={form.everyone}
                  onChange={() => set({ everyone: true })}
                />
                {t('admin.announcements.everyone', 'Everyone who signs in')}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="announcement-audience"
                  checked={!form.everyone}
                  onChange={() => set({ everyone: false })}
                />
                {t('admin.announcements.someGroups', 'Only these groups')}
              </label>
              {!form.everyone && groupsError && (
                <div
                  className="ms-6 flex flex-wrap items-center gap-2 text-danger-strong"
                  data-testid="announcement-groups-error"
                >
                  {t('admin.announcements.groupsError', 'The groups could not be loaded.')}
                  <button
                    type="button"
                    onClick={onRetryGroups}
                    className="font-semibold underline underline-offset-2 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm"
                  >
                    {t('admin.announcements.retry', 'Try again')}
                  </button>
                </div>
              )}
              {!form.everyone && (
                <div className="ms-6 flex flex-wrap gap-x-4 gap-y-1">
                  {groups.map(group => (
                    <label key={group.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={form.groups.includes(group.id)}
                        onChange={event =>
                          set({
                            groups: event.target.checked
                              ? [...form.groups, group.id]
                              : form.groups.filter(id => id !== group.id)
                          })
                        }
                      />
                      {group.name}
                    </label>
                  ))}
                </div>
              )}
              {!form.everyone && fieldError('groups')}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={ids.from} className={LABEL}>
                {t('admin.announcements.from', 'Show from')}
              </label>
              <input
                id={ids.from}
                type="datetime-local"
                className={INPUT}
                value={form.startsAt}
                onChange={event => set({ startsAt: event.target.value })}
                {...invalid('from')}
              />
              {fieldError('from')}
            </div>
            <div>
              <label htmlFor={ids.until} className={LABEL}>
                {t('admin.announcements.until', 'Until')}
              </label>
              <input
                id={ids.until}
                type="datetime-local"
                required
                className={INPUT}
                value={form.endsAt}
                onChange={event => set({ endsAt: event.target.value })}
                {...invalid('until')}
              />
              {fieldError('until')}
            </div>
          </div>

          {error && (
            <p className="text-sm text-danger-strong" data-testid="announcement-form-error">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button type="submit" className={BUTTON_PRIMARY} disabled={saving}>
              {form.id
                ? t('admin.announcements.save', 'Save')
                : t('admin.announcements.publish', 'Publish')}
            </button>
            <button type="button" className={BUTTON_SECONDARY} onClick={onCancel}>
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}

/**
 * Admin → Announcements: news and maintenance notices for everyone or some
 * groups, with how many people read them (from 5 on, never who), and whether
 * iFinder's announcements show in iHub.
 *
 * @returns {JSX.Element}
 */
export default function AdminAnnouncementsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const { refreshConfig } = usePlatformConfig() || {};
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [groups, setGroups] = useState([]);
  const [groupsError, setGroupsError] = useState(false);
  const [form, setForm] = useState(null);
  // The form as it was opened: leaving with changes to it asks first.
  const [openedForm, setOpenedForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [settingError, setSettingError] = useState(null);
  const ifinderHeadingId = useId();
  const listHeadingId = useId();
  const announce = useAnnounce();
  const { blocker, markSaved, isDirty } = useUnsavedChanges(form ? openedForm : null, form);
  // Another announcement to open while this one has changes: asked first.
  const [pendingOpen, setPendingOpen] = useState(null);
  const sessionRef = useRef(0);
  const loadSeqRef = useRef(0);
  // The language the page shows now: an answer read in another one is dropped.
  const languageRef = useRef(language);
  useEffect(() => {
    languageRef.current = language;
  }, [language]);
  const [listError, setListError] = useState(null);
  // Errors show under their control and are said once through the page's one live region.
  const fail = (setError, text) => {
    setError(text);
    announce(text);
  };
  const replaceForm = next => {
    // Each opening is its own editing session: a new form equal to the one
    // saved last is still unsaved.
    sessionRef.current += 1;
    const opened = { ...next, session: sessionRef.current };
    setOpenedForm(opened);
    setForm(opened);
    setFormError(null);
    setFieldErrors(null);
  };
  const openForm = next => {
    if (form && isDirty) setPendingOpen(next);
    else replaceForm(next);
  };

  const load = useCallback(async () => {
    // Only the newest read is used: an older answer never replaces a newer list.
    loadSeqRef.current += 1;
    const seq = loadSeqRef.current;
    try {
      const next = await fetchAdminAnnouncements(language);
      if (seq !== loadSeqRef.current || language !== languageRef.current) return;
      setData(next);
      setLoadError(null);
    } catch (error) {
      if (seq !== loadSeqRef.current) return;
      const text = apiErrorMessage(
        error?.originalError || error,
        t,
        t('admin.announcements.loadError', 'Announcements could not be loaded.')
      );
      setLoadError(text);
      announce(text);
    }
  }, [t, announce, language]);

  const loadGroups = useCallback(() => {
    fetchAdminGroups()
      .then(file => {
        // Named in a language the page no longer shows: the newer read follows.
        if (language !== languageRef.current) return;
        setGroupsError(false);
        setGroups(
          Object.entries(file?.groups || {}).map(([id, group]) => ({
            id,
            name: localized(group?.name, language) || group?.name || id
          }))
        );
      })
      .catch(() => {
        // Not an empty list: the admin is told and can try again.
        setGroups([]);
        setGroupsError(true);
        announce(t('admin.announcements.groupsError', 'The groups could not be loaded.'));
      });
  }, [language, announce, t]);

  useEffect(() => {
    load();
    loadGroups();
  }, [load, loadGroups]);

  const save = async () => {
    setSaving(true);
    setFormError(null);
    setFieldErrors(null);
    try {
      const body = bodyOf(form);
      if (form.id) await updateAnnouncement(form.id, body);
      else await createAnnouncement(body);
      markSaved();
      setForm(null);
      await load();
    } catch (error) {
      setFieldErrors(fieldErrorsOf(error, t));
      fail(
        setFormError,
        apiErrorMessage(
          error?.originalError || error,
          t,
          t('admin.announcements.saveError', 'The announcement could not be saved.')
        )
      );
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const id = deleting?.id;
    setDeleting(null);
    if (!id) return;
    setListError(null);
    try {
      await deleteAnnouncement(id);
    } catch (error) {
      fail(
        setListError,
        apiErrorMessage(
          error?.originalError || error,
          t,
          t('admin.announcements.deleteError', 'The announcement could not be deleted.')
        )
      );
    }
    await load();
  };

  const toggleIFinder = async showIFinder => {
    setSettingError(null);
    try {
      await saveAnnouncementSettings({ showIFinder });
      await refreshConfig?.();
      await load();
    } catch (error) {
      fail(
        setSettingError,
        apiErrorMessage(
          error?.originalError || error,
          t,
          t('admin.announcements.settingError', 'The setting could not be saved.')
        )
      );
    }
  };

  const statusLabel = {
    scheduled: t('admin.announcements.status.scheduled', 'Scheduled'),
    active: t('admin.announcements.status.active', 'Shown now'),
    ended: t('admin.announcements.status.ended', 'Ended')
  };
  const dateTime = iso => {
    try {
      return new Date(iso).toLocaleString(language || [], {
        dateStyle: 'medium',
        timeStyle: 'short'
      });
    } catch {
      return iso;
    }
  };
  const count = value =>
    value == null ? (
      <span title={t('admin.announcements.fewer', 'Fewer than 5 people')}>
        {t('admin.announcements.fewerShort', 'under 5')}
      </span>
    ) : (
      value
    );
  const audienceOf = item =>
    item.audience?.everyone
      ? t('admin.announcements.everyoneShort', 'Everyone')
      : (item.audience?.groups || [])
          .map(id => groups.find(group => group.id === id)?.name || id)
          .join(', ');

  const items = data?.items || [];
  const ifinder = data?.ifinder;

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 max-w-6xl">
      <AdminBreadcrumb
        crumbs={[
          { label: t('admin.nav.overview', 'Overview'), href: '/admin' },
          { label: t('admin.nav.announcements', 'Announcements') }
        ]}
      />
      <div className="mt-2 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold text-fg">
            {t('admin.nav.announcements', 'Announcements')}
          </h1>
          <p className="mt-1 text-sm text-fg-secondary">
            {t(
              'admin.announcements.intro',
              'Tell everyone, or some groups, about news and maintenance. Info shows in the notifications; maintenance also as a banner above every page until people hide it.'
            )}
          </p>
        </div>
        {!form && (
          <button
            type="button"
            className={BUTTON_PRIMARY}
            onClick={() => openForm(emptyForm())}
            disabled={saving}
            data-testid="announcement-new"
          >
            <Icon name="plus" size="sm" />
            {t('admin.announcements.new', 'New announcement')}
          </button>
        )}
      </div>

      {form && (
        <AnnouncementForm
          form={form}
          setForm={setForm}
          groups={groups}
          groupsError={groupsError}
          onRetryGroups={loadGroups}
          saving={saving}
          error={formError}
          fieldErrors={fieldErrors}
          onSave={save}
          onCancel={() => {
            setForm(null);
            setFormError(null);
            setFieldErrors(null);
          }}
        />
      )}

      {loadError && <p className="mt-6 text-sm text-danger-strong">{loadError}</p>}

      <section aria-labelledby={listHeadingId} className="mt-8">
        <h2 id={listHeadingId} className="text-lg font-semibold text-fg">
          {t('admin.announcements.fromIHub', 'From iHub')}
        </h2>
        {listError && (
          <p className="mt-2 text-sm text-danger-strong" data-testid="announcements-list-error">
            {listError}
          </p>
        )}
        {!data ? (
          // Before the first answer: loading, or nothing beside the load error above.
          !loadError && (
            <p className="mt-2 text-sm text-fg-tertiary" data-testid="announcements-loading">
              {t('admin.announcements.loading', 'Loading announcements…')}
            </p>
          )
        ) : items.length === 0 ? (
          <p className="mt-2 text-sm text-fg-tertiary" data-testid="announcements-empty">
            {t('admin.announcements.empty', 'No announcements yet.')}
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-lg border border-line">
            <table
              className="min-w-full divide-y divide-line text-sm"
              data-testid="announcements-table"
            >
              <thead className="bg-sunken text-left text-xs font-semibold uppercase tracking-wide text-fg-tertiary">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    {t('admin.announcements.columns.announcement', 'Announcement')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('admin.announcements.columns.kind', 'Kind')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('admin.announcements.columns.audience', 'Audience')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('admin.announcements.columns.shown', 'Shown')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('admin.announcements.columns.read', 'Read')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('admin.announcements.columns.hidden', 'Hidden')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">
                      {t('admin.announcements.columns.actions', 'Actions')}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line bg-bg">
                {items.map(item => {
                  const title = localized(item.title, language) || localized(item.text, language);
                  return (
                    <tr key={item.id}>
                      <td className="px-3 py-2.5 max-w-xs">
                        <div className="font-medium text-fg truncate">{title}</div>
                        <div className="text-xs text-fg-tertiary">{statusLabel[item.status]}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        {item.level === 'maintenance'
                          ? t('admin.announcements.kinds.maintenanceShort', 'Maintenance')
                          : t('admin.announcements.kinds.infoShort', 'Info')}
                      </td>
                      <td className="px-3 py-2.5">{audienceOf(item)}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-xs">
                        {dateTime(item.startsAt)} –<br />
                        {dateTime(item.endsAt)}
                      </td>
                      <td className="px-3 py-2.5">{count(item.readCount)}</td>
                      <td className="px-3 py-2.5">{count(item.hiddenCount)}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-right">
                        <button
                          type="button"
                          className="rounded-md px-2 py-1 font-semibold text-primary-fg hover:bg-sunken-hover"
                          onClick={() => openForm(formOf(item))}
                          disabled={saving}
                          aria-label={t('admin.announcements.editOne', 'Change "{{title}}"', {
                            title
                          })}
                        >
                          {t('admin.announcements.editShort', 'Change')}
                        </button>
                        <button
                          type="button"
                          className="rounded-md px-2 py-1 font-semibold text-danger-strong hover:bg-sunken-hover"
                          onClick={() => setDeleting({ id: item.id, title })}
                          aria-label={t('admin.announcements.deleteOne', 'Delete "{{title}}"', {
                            title
                          })}
                        >
                          {t('admin.announcements.deleteShort', 'Delete')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-fg-tertiary">
          {t(
            'admin.announcements.countsNote',
            'Counts show from 5 people on, and never who read or hid an announcement.'
          )}
        </p>
      </section>

      {ifinder?.configured && (
        <section
          aria-labelledby={ifinderHeadingId}
          className="mt-8"
          data-testid="announcements-ifinder"
        >
          <h2 id={ifinderHeadingId} className="text-lg font-semibold text-fg">
            {t('admin.announcements.fromIFinder', 'From iFinder')}
          </h2>
          <label className="mt-2 flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={Boolean(ifinder.enabled)}
              onChange={event => toggleIFinder(event.target.checked)}
              data-testid="announcements-ifinder-toggle"
            />
            {t('admin.announcements.showIFinder', "Show iFinder's announcements in iHub")}
          </label>
          <p className="mt-1 text-xs text-fg-tertiary">
            {t(
              'admin.announcements.ifinderHint',
              'iFinder admins write them in iFinder. People see them in both products, and reading one in iHub reads it in iFinder too.'
            )}
          </p>
          {settingError && <p className="mt-2 text-sm text-danger-strong">{settingError}</p>}
          {ifinder.enabled && (ifinder.items || []).length > 0 && (
            <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-bg text-sm">
              {ifinder.items.map(item => (
                <li key={item.id} className="px-3 py-2.5">
                  <div className="font-medium text-fg">
                    {localized(item.title, language) || localized(item.text, language)}
                  </div>
                  <div className="text-xs text-fg-tertiary">
                    {t('admin.announcements.until', 'Until')}{' '}
                    {item.endsAt ? dateTime(item.endsAt) : '–'}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <UnsavedChangesDialog blocker={blocker} />
      <ConfirmDialog
        isOpen={Boolean(pendingOpen)}
        title={t('admin.announcements.discardTitle', 'Discard your changes?')}
        message={t(
          'admin.announcements.discardMessage',
          'The announcement you are changing has changes that are not saved.'
        )}
        confirmLabel={t('admin.announcements.discard', 'Discard')}
        danger
        onConfirm={() => {
          replaceForm(pendingOpen);
          setPendingOpen(null);
        }}
        onDeny={() => setPendingOpen(null)}
      />
      <ConfirmDialog
        isOpen={Boolean(deleting)}
        title={t('admin.announcements.deleteTitle', 'Delete "{{title}}"?', {
          title: deleting?.title || ''
        })}
        message={t(
          'admin.announcements.deleteMessage',
          'It disappears for everyone at once. To stop showing it but keep it, set its end to now.'
        )}
        confirmLabel={t('admin.announcements.deleteShort', 'Delete')}
        danger
        onConfirm={remove}
        onDeny={() => setDeleting(null)}
      />
    </div>
  );
}

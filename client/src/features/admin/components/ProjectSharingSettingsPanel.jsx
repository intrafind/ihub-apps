// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  fetchProjectSettings,
  getAdminApiErrorMessage,
  saveProjectSettings
} from '../../../api/adminApi';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import ProjectAppSelect from '../../projects/components/ProjectAppSelect';
import { knowledgeModeDescription, knowledgeModeLabel } from '../../projects/utils/knowledgeModes';
import { KNOWLEDGE_MODES } from '../../../../../shared/knowledgeModes.js';
import { LIMIT_FIELDS, LIMIT_LABELS, limitInputsOf, parseLimits } from '../utils/projectLimits';
import {
  FETCH_CONCURRENCY_RANGE,
  parseRefreshTtl,
  parseWholeNumber,
  REFRESH_MODES,
  REFRESH_WAIT_RANGE,
  parseRefreshIdleDays,
  refreshModeLabel,
  refreshTtlChoices,
  refreshTtlLabel
} from '../../projects/utils/refreshTtl';

import {
  cacheSettingsPatch,
  HEAP_SHARE_PERCENT_RANGE,
  INDEX_CACHE_ENTRIES_RANGE,
  parsePercentShare,
  shareToPercentText
} from '../utils/cacheSettings';
import {
  LOAD_ALL_CAP_RANGE,
  loadAllCapPatch,
  loadAllCapText,
  parseLoadAllCap
} from '../utils/loadAllCap';
import {
  EXCERPT_PLACEMENTS,
  EXCERPT_SCORE_PERCENT_RANGE,
  EXCERPT_SECTIONS_RANGE,
  EXCERPT_UNITS,
  excerptsPatch
} from '../utils/excerptSettings';
import { useSaveSection } from './SaveSections';

const NUMBER_INPUT_CLASS =
  'block w-32 rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2';

/**
 * A whole-number setting with its label and help text.
 *
 * @param {Object} props
 * @param {string} props.id
 * @param {string} props.label
 * @param {string} props.help
 * @param {number} props.value
 * @param {{min: number, max: number}} props.range
 * @param {(value: string) => void} props.onChange
 */
function NumberSetting({ id, label, help, value, range, onChange }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 dark:text-gray-300">
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={range.min}
        max={range.max}
        step={1}
        value={value}
        onChange={e => onChange(e.target.value)}
        aria-describedby={`${id}-help`}
        className={NUMBER_INPUT_CLASS}
      />
      <p id={`${id}-help`} className="text-xs text-gray-500 dark:text-gray-400">
        {help}
      </p>
    </div>
  );
}

const TIER_POLICIES = [
  {
    value: 'ihub',
    label: ['admin.projects.tierPolicy.ihub', '$t(product.nameShort) projects only'],
    help: [
      'admin.projects.tierPolicy.ihubHelp',
      'iFinder smart collections are not offered. This is the default.'
    ]
  },
  {
    value: 'both',
    label: [
      'admin.projects.tierPolicy.both',
      '$t(product.nameShort) projects and iFinder smart collections'
    ],
    help: [
      'admin.projects.tierPolicy.bothHelp',
      'Users add their iFinder smart collections to their projects from the catalog, and choose the tier when they create a project.'
    ]
  },
  {
    value: 'ifinder',
    label: ['admin.projects.tierPolicy.ifinder', 'iFinder smart collections preferred'],
    help: [
      'admin.projects.tierPolicy.ifinderHelp',
      'Smart collections can be added like under "both". Local projects stay usable and can still be created.'
    ]
  }
];

/**
 * Platform settings of user projects: who users may share their projects with
 * (`platform.projects.sharing`: specific users, groups, everyone signed in and
 * the catalog of published projects) and the tier policy
 * (`platform.projects.tierPolicy`: whether iFinder smart collections can be
 * added), the default app of project chats (`platform.projects.defaultAppId`),
 * the limits of the local tier (`platform.projects.limits`) and the load-all cap
 * (`platform.projects.loadAllMaxTokens`, empty for none). Every change
 * applies at once, without a restart. Full admins only: for anyone else the panel is not shown.
 *
 * @returns {JSX.Element|null}
 */
function shareInputsOf(settings) {
  return {
    index: shareToPercentText(settings?.indexCache?.maxHeapShare),
    text: shareToPercentText(settings?.textCache?.maxHeapShare)
  };
}

function ProjectSharingSettingsPanel() {
  const [initial, setInitial] = useState(null);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    let active = true;
    fetchProjectSettings()
      .then(settings => {
        if (active) setInitial(settings);
      })
      .catch(err => {
        if (!active) return;
        if (err?.response?.status === 403 || err?.response?.status === 401) setForbidden(true);
        else setLoadError(getAdminApiErrorMessage(err));
      });
    return () => {
      active = false;
    };
  }, []);

  if (forbidden) return null;
  if (!initial) {
    return loadError ? (
      <p role="alert" className="mb-6 text-sm text-red-600 dark:text-red-400">
        {loadError}
      </p>
    ) : null;
  }
  return <ProjectSharingSettingsForm initial={initial} />;
}

/**
 * The loaded settings. It registers with the page's save bar: there is no Save button of its
 * own, and nothing is registered (so no bar) before the settings loaded.
 *
 * @param {Object} props
 * @param {Object} props.initial - The settings as the server returned them
 */
function ProjectSharingSettingsForm({ initial }) {
  const { t } = useTranslation();
  const [stored, setStored] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [limitInputs, setLimitInputs] = useState(() => limitInputsOf(initial.limits));
  // The heap shares of the caches, as typed (percent; empty: built-in budget).
  const [shareInputs, setShareInputs] = useState(() => shareInputsOf(initial));
  // The load-all cap, as typed (tokens; empty: no cap).
  const [capInput, setCapInput] = useState(() => loadAllCapText(initial.loadAllMaxTokens));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);
  // The default app reaches the chat composers through the platform config.
  const { refreshConfig } = usePlatformConfig() || {};

  const ceiling = stored.maxFilesCeiling;
  const limits = parseLimits(limitInputs, stored.limits || {}, ceiling);
  const limitsChanged = LIMIT_FIELDS.some(
    ({ key }) => limits.invalid.includes(key) || limits.values[key] !== stored.limits?.[key]
  );
  const indexShare = parsePercentShare(shareInputs.index);
  const textShare = parsePercentShare(shareInputs.text);
  const sharesChanged =
    (indexShare.valid ? indexShare.share : undefined) !==
      (stored.indexCache?.maxHeapShare ?? null) ||
    (textShare.valid ? textShare.share : undefined) !== (stored.textCache?.maxHeapShare ?? null);
  const sharesInvalid = !indexShare.valid || !textShare.valid;
  const cap = parseLoadAllCap(capInput);
  const capChanged =
    !cap.valid || Object.keys(loadAllCapPatch(cap, stored.loadAllMaxTokens)).length;
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(stored) ||
    limitsChanged ||
    sharesChanged ||
    Boolean(capChanged);
  const updateLimit = (key, text) => {
    setLimitInputs(previous => ({ ...previous, [key]: text }));
    setSaved(false);
  };
  const update = patch => {
    setDraft(previous => ({ ...previous, sharing: { ...previous.sharing, ...patch } }));
    setSaved(false);
  };
  const updateTierPolicy = tierPolicy => {
    setDraft(previous => ({ ...previous, tierPolicy }));
    setSaved(false);
  };
  const updateDefaultApp = defaultAppId => {
    setDraft(previous => ({ ...previous, defaultAppId }));
    setSaved(false);
  };
  const toggleKnowledgeMode = (mode, on) => {
    setDraft(previous => {
      const current = new Set(previous.knowledgeModes || KNOWLEDGE_MODES);
      if (on) current.add(mode);
      else current.delete(mode);
      // `auto` is always offered: it is where a project lands when its mode is switched off.
      current.add('auto');
      return { ...previous, knowledgeModes: KNOWLEDGE_MODES.filter(entry => current.has(entry)) };
    });
    setSaved(false);
  };
  const updateRefreshTtl = value => {
    const refreshTtl = parseRefreshTtl(value);
    if (refreshTtl === null) return;
    setDraft(previous => ({ ...previous, refreshTtl }));
    setSaved(false);
  };

  const updateRefreshMode = value => {
    if (!REFRESH_MODES.includes(value)) return;
    setDraft(previous => ({ ...previous, refreshMode: value }));
    setSaved(false);
  };
  const updateRefreshIdleDays = value => {
    // An emptied field is no number: 0 would silently turn the idle rule off.
    const days = parseRefreshIdleDays(value);
    if (days === null) return;
    setDraft(previous => ({ ...previous, refreshIdleDays: days }));
    setSaved(false);
  };

  const updateRefreshWait = value => {
    const seconds = parseWholeNumber(value, REFRESH_WAIT_RANGE.min, REFRESH_WAIT_RANGE.max);
    if (seconds === null) return;
    setDraft(previous => ({ ...previous, refreshWaitSeconds: seconds }));
    setSaved(false);
  };
  const updateExcerpts = patch => {
    setDraft(previous => ({ ...previous, excerpts: { ...previous.excerpts, ...patch } }));
    setSaved(false);
  };
  const updateExcerptNumber = (range, value, patchOf) => {
    const number = parseWholeNumber(value, range.min, range.max);
    if (number !== null) updateExcerpts(patchOf(number));
  };
  const updateCapInput = text => {
    setCapInput(text);
    setSaved(false);
  };
  const updateShareInput = (key, text) => {
    setShareInputs(previous => ({ ...previous, [key]: text }));
    setSaved(false);
  };
  const updateIndexEntries = value => {
    const maxEntries = parseWholeNumber(
      value,
      INDEX_CACHE_ENTRIES_RANGE.min,
      INDEX_CACHE_ENTRIES_RANGE.max
    );
    if (maxEntries === null) return;
    setDraft(previous => ({ ...previous, indexCache: { ...previous.indexCache, maxEntries } }));
    setSaved(false);
  };
  const updateIngest = (key, range, value) => {
    const number = parseWholeNumber(value, range.min, range.max);
    if (number === null) return;
    setDraft(previous => ({ ...previous, ingest: { ...previous.ingest, [key]: number } }));
    setSaved(false);
  };

  const save = async () => {
    // The old Save button was disabled for these; the bar's Save says why it refuses.
    if (limits.invalid.length > 0 || sharesInvalid || !cap.valid) {
      setError(
        t(
          'admin.projects.sharing.invalidInput',
          'Fix the highlighted fields first (a number in the allowed range, or empty).'
        )
      );
      return false;
    }
    setSaving(true);
    setError(null);
    try {
      const {
        sharing,
        tierPolicy,
        defaultAppId,
        refreshTtl,
        refreshMode,
        refreshIdleDays,
        refreshWaitSeconds,
        ingest,
        indexCache,
        knowledgeModes
      } = draft;
      const ingestChanged = JSON.stringify(ingest) !== JSON.stringify(stored.ingest);
      const modesChanged =
        Array.isArray(knowledgeModes) &&
        JSON.stringify(knowledgeModes) !== JSON.stringify(stored.knowledgeModes);
      const settings = await saveProjectSettings({
        sharing,
        tierPolicy,
        defaultAppId,
        ...(modesChanged ? { knowledgeModes } : {}),
        ...(refreshTtl !== undefined && refreshTtl !== stored.refreshTtl ? { refreshTtl } : {}),
        ...(refreshMode !== undefined && refreshMode !== stored.refreshMode ? { refreshMode } : {}),
        ...(refreshIdleDays !== undefined && refreshIdleDays !== stored.refreshIdleDays
          ? { refreshIdleDays }
          : {}),
        ...(refreshWaitSeconds !== undefined && refreshWaitSeconds !== stored.refreshWaitSeconds
          ? { refreshWaitSeconds }
          : {}),
        ...(ingest && ingestChanged ? { ingest } : {}),
        ...cacheSettingsPatch({ draftIndex: indexCache, stored, indexShare, textShare }),
        // An emptied field sends null: the server removes the key, it never stores 0.
        ...loadAllCapPatch(cap, stored.loadAllMaxTokens),
        ...excerptsPatch(draft.excerpts, stored.excerpts),
        ...(limitsChanged ? { limits: limits.values } : {})
      });
      // The default app and the limits reach the project pages through the platform config.
      if (
        settings?.defaultAppId !== stored?.defaultAppId ||
        settings?.refreshMode !== stored?.refreshMode ||
        limitsChanged ||
        modesChanged
      ) {
        refreshConfig?.();
      }
      setStored(settings);
      setDraft(settings);
      setLimitInputs(limitInputsOf(settings.limits));
      setShareInputs(shareInputsOf(settings));
      setCapInput(loadAllCapText(settings.loadAllMaxTokens));
      setSaved(true);
      return true;
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Back to what is stored: the draft, the limit and share inputs as typed, the messages.
  const discard = () => {
    setDraft(stored);
    setLimitInputs(limitInputsOf(stored.limits));
    setShareInputs(shareInputsOf(stored));
    setCapInput(loadAllCapText(stored.loadAllMaxTokens));
    setSaved(false);
    setError(null);
  };

  useSaveSection('project-sharing', { dirty, saving, error, save, discard });

  const toggle = (key, label, help) => (
    <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
      <input
        type="checkbox"
        className="mt-0.5 h-4 w-4 rounded border-gray-300 text-indigo-600"
        checked={draft.sharing[key] === true}
        onChange={e => update({ [key]: e.target.checked })}
      />
      <span>
        {label}
        {help && <span className="block text-xs text-gray-500 dark:text-gray-400">{help}</span>}
      </span>
    </label>
  );

  return (
    <details className="mb-6 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-gray-900 dark:text-gray-100">
        {t('admin.projects.settings.title', 'Project settings')}
      </summary>
      <div className="px-4 pb-4 space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('admin.projects.tierPolicy.legend', 'Where users find their projects')}
          </legend>
          {TIER_POLICIES.map(({ value, label, help }) => (
            <label
              key={value}
              className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300"
            >
              <input
                type="radio"
                name="project-tier-policy"
                className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600"
                checked={draft.tierPolicy === value}
                onChange={() => updateTierPolicy(value)}
              />
              <span>
                {t(label[0], label[1])}
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  {t(help[0], help[1])}
                </span>
              </span>
            </label>
          ))}
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {t(
              'admin.projects.tierPolicy.requirements',
              'Smart collections also need iFinder configured (Integrations → iFinder), a user with the fi_smartcollections role and iFinder 6.8 or later. Use the iFinder integration test to check them.'
            )}
          </p>
        </fieldset>
        <div className="space-y-1">
          <label
            htmlFor="project-settings-default-app"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            {t('admin.projects.defaultApp.label', 'Default app for project chats')}
          </label>
          <ProjectAppSelect
            id="project-settings-default-app"
            value={draft.defaultAppId || ''}
            onChange={updateDefaultApp}
            noneLabel={t('admin.projects.defaultApp.none', "Start page's default chat app")}
            className="block w-full max-w-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {t(
              'admin.projects.defaultApp.help',
              'A chat in a project starts in the default app of the project; when the project has none, or the user cannot use it, it starts in this app. Left empty, it starts in the default chat app chosen for the start page, if it allows projects, else in the first app that allows projects.'
            )}
          </p>
        </div>
        {draft.refreshTtl !== undefined && (
          <div className="space-y-1">
            <label
              htmlFor="project-settings-refresh-ttl"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              {t('admin.projects.refreshTtl.label', 'Refresh files and web pages after')}
            </label>
            <select
              id="project-settings-refresh-ttl"
              value={String(draft.refreshTtl)}
              onChange={e => updateRefreshTtl(e.target.value)}
              className="block w-full max-w-sm rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2"
            >
              {refreshTtlChoices(draft.refreshTtl).map(ttl => (
                <option key={ttl} value={String(ttl)}>
                  {refreshTtlLabel(ttl, t)}
                </option>
              ))}
            </select>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {t(
                'admin.projects.refreshTtl.help',
                'Files and web pages from websites are fetched again after this time; an unchanged one keeps its text. Projects and items can set their own.'
              )}
            </p>
          </div>
        )}
        {draft.refreshMode !== undefined && (
          <div className="space-y-1">
            <label
              htmlFor="project-settings-refresh-mode"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              {t('admin.projects.refreshMode.label', 'Refresh outdated files and web pages')}
            </label>
            <select
              id="project-settings-refresh-mode"
              value={draft.refreshMode}
              onChange={e => updateRefreshMode(e.target.value)}
              aria-describedby="project-settings-refresh-mode-help"
              className="block w-full max-w-sm rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2"
            >
              {REFRESH_MODES.map(mode => (
                <option key={mode} value={mode}>
                  {refreshModeLabel(mode, t)}
                </option>
              ))}
            </select>
            <p
              id="project-settings-refresh-mode-help"
              className="text-xs text-gray-500 dark:text-gray-400"
            >
              {t(
                'admin.projects.refreshMode.help',
                'Always: refreshed in the background, used or not. Automatically: refreshed in the background while a project is used. When the project is used: outdated ones are not refreshed in the background; using the project (a chat, a search, an app or a workflow reading it, attaching it to a chat; not opening it) refreshes what is outdated, and answers use the stored text until then. Projects and items can set their own.'
              )}
            </p>
          </div>
        )}
        {/* Shown in every mode: a project or an item may set "Automatically" itself. */}
        {draft.refreshIdleDays !== undefined && (
          <div className="space-y-1">
            <label
              htmlFor="project-settings-refresh-idle-days"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              {t(
                'admin.projects.refreshIdleDays.label',
                'Refresh only when used after (days without use)'
              )}
            </label>
            <input
              id="project-settings-refresh-idle-days"
              type="number"
              min={0}
              max={3650}
              step={1}
              value={draft.refreshIdleDays}
              onChange={e => updateRefreshIdleDays(e.target.value)}
              aria-describedby="project-settings-refresh-idle-days-help"
              className="block w-32 rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2"
            />
            <p
              id="project-settings-refresh-idle-days-help"
              className="text-xs text-gray-500 dark:text-gray-400"
            >
              {t(
                'admin.projects.refreshIdleDays.help',
                'For "Automatically, while the project is used": a project nobody used for this many days is no longer refreshed in the background, only when it is used again. 0 always refreshes in the background.'
              )}
            </p>
          </div>
        )}
        {draft.refreshWaitSeconds !== undefined && (
          <NumberSetting
            id="project-settings-refresh-wait"
            label={t(
              'admin.projects.refreshWait.label',
              'Wait for outdated documents before answering (seconds)'
            )}
            help={t(
              'admin.projects.refreshWait.help',
              'Before a chat or a workflow reads a project, its outdated files and web pages are refreshed and waited for up to this long. What is not done by then is read as stored and keeps refreshing. 0 answers at once from what is stored.'
            )}
            value={draft.refreshWaitSeconds}
            range={REFRESH_WAIT_RANGE}
            onChange={updateRefreshWait}
          />
        )}
        {draft.ingest && (
          <NumberSetting
            id="project-settings-fetch-concurrency"
            label={t(
              'admin.projects.fetchConcurrency.label',
              'Files and web pages checked at once'
            )}
            help={t(
              'admin.projects.fetchConcurrency.help',
              'Per server process. Checking whether a file or page changed takes little memory; what changed is then read into text one file at a time per server process.'
            )}
            value={draft.ingest.fetchConcurrency}
            range={FETCH_CONCURRENCY_RANGE}
            onChange={value => updateIngest('fetchConcurrency', FETCH_CONCURRENCY_RANGE, value)}
          />
        )}
        {draft.indexCache && (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('admin.projects.caches.legend', 'Memory of project search')}
            </legend>
            <NumberSetting
              id="project-settings-index-entries"
              label={t('admin.projects.caches.indexEntries.label', 'Search indexes kept in memory')}
              help={t(
                'admin.projects.caches.indexEntries.help',
                'Per server process, one per project. A project whose index is not in memory is indexed again on its next question, which takes 60 to 90 ms of processing time for a large project. Raise it when many projects are in use at the same time.'
              )}
              value={draft.indexCache.maxEntries}
              range={INDEX_CACHE_ENTRIES_RANGE}
              onChange={updateIndexEntries}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                ['index', 'indexShare', 'Memory share of the search indexes (%)'],
                ['text', 'textShare', 'Memory share of the cached document texts (%)']
              ].map(([key, name, fallback]) => {
                const id = `project-settings-${key}-share`;
                const invalid = !(key === 'index' ? indexShare : textShare).valid;
                return (
                  <div key={key} className="space-y-1">
                    <label htmlFor={id} className="block text-sm text-gray-700 dark:text-gray-300">
                      {t(`admin.projects.caches.${name}.label`, fallback)}
                    </label>
                    <input
                      id={id}
                      type="number"
                      inputMode="decimal"
                      min={HEAP_SHARE_PERCENT_RANGE.min}
                      max={HEAP_SHARE_PERCENT_RANGE.max}
                      step="any"
                      placeholder={t('admin.projects.caches.builtIn', 'Built-in')}
                      value={shareInputs[key]}
                      onChange={e => updateShareInput(key, e.target.value)}
                      aria-invalid={invalid || undefined}
                      aria-describedby={`${id}-help`}
                      className="block w-full max-w-[12rem] rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2 aria-[invalid=true]:border-red-500"
                    />
                    <p id={`${id}-help`} className="text-xs text-gray-500 dark:text-gray-400">
                      {invalid && (
                        <span className="block text-red-600 dark:text-red-400">
                          {t('admin.projects.caches.invalid', 'Enter 1 to 50, or leave empty.')}
                        </span>
                      )}
                      {t(
                        `admin.projects.caches.${name}.help`,
                        key === 'index'
                          ? "Share of the server process's memory the indexes may use. Empty: 10 %, at most about 135 MB."
                          : "Share of the server process's memory the decrypted texts may use. Empty: 6 %, at most 96 MB."
                      )}
                    </p>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {t(
                'admin.projects.caches.hint',
                'Each server process (worker) holds its own copy, so memory grows with the number of workers. A share you enter replaces the built-in maximum. Check the cache metrics before raising it.'
              )}
            </p>
          </fieldset>
        )}
        {stored.loadAllMaxTokens !== undefined && (
          <div className="space-y-1">
            <label
              htmlFor="project-settings-load-all-cap"
              className="block text-sm font-medium text-fg-secondary"
            >
              {t('admin.projects.loadAllCap.label', 'Most tokens loaded in full per request')}
            </label>
            <input
              id="project-settings-load-all-cap"
              type="number"
              inputMode="numeric"
              min={LOAD_ALL_CAP_RANGE.min}
              step={1}
              placeholder={t('admin.projects.loadAllCap.none', 'No limit')}
              value={capInput}
              onChange={e => updateCapInput(e.target.value)}
              aria-invalid={!cap.valid || undefined}
              aria-describedby="project-settings-load-all-cap-help"
              className="block w-full max-w-[12rem] rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-control text-sm text-fg px-3 py-2 aria-[invalid=true]:border-danger"
            />
            <p id="project-settings-load-all-cap-help" className="text-xs text-fg-muted">
              {!cap.valid && (
                <span className="block text-danger">
                  {t(
                    'admin.projects.loadAllCap.invalid',
                    'Enter a whole number above 0, or leave empty.'
                  )}
                </span>
              )}
              {t(
                'admin.projects.loadAllCap.help',
                'Projects in "Read everything" or "Automatic" mode are loaded in full up to 40 % of the model\'s context window. Empty: no limit. A number caps it for every model, for example 50000 to save cost. A model without a known context window loads up to 50,000 tokens.'
              )}
            </p>
          </div>
        )}
        {draft.excerpts && (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-fg-secondary mb-1">
              {t('admin.projects.excerpts.legend', 'Sections of searched projects in the prompt')}
            </legend>
            <div className="space-y-1">
              <label
                htmlFor="project-settings-excerpt-placement"
                className="block text-sm font-medium text-fg-secondary"
              >
                {t('admin.projects.excerpts.placement.label', 'Where the sections go')}
              </label>
              <select
                id="project-settings-excerpt-placement"
                value={draft.excerpts.placement}
                onChange={e => updateExcerpts({ placement: e.target.value })}
                aria-describedby="project-settings-excerpt-placement-help"
                className="block w-full max-w-md rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-control text-sm text-fg px-3 py-2"
              >
                {EXCERPT_PLACEMENTS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {t(`admin.projects.excerpts.placement.${value}`, label)}
                  </option>
                ))}
              </select>
              <p id="project-settings-excerpt-placement-help" className="text-xs text-fg-muted">
                {t(
                  'admin.projects.excerpts.placement.help',
                  'When a project is too large to load in full, each question brings its best matching sections. Next to the question: the start of the prompt stays the same from turn to turn, so a model server with a prompt cache reads only what is new and serves more users. In the system prompt: every question changes the start of the prompt.'
                )}
              </p>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="project-settings-excerpt-unit"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                {t('admin.projects.excerpts.unit.label', 'What is sent of a section')}
              </label>
              <select
                id="project-settings-excerpt-unit"
                value={draft.excerpts.unit}
                onChange={e => updateExcerpts({ unit: e.target.value })}
                aria-describedby="project-settings-excerpt-unit-help"
                className="block w-full max-w-md rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-control text-sm text-fg px-3 py-2"
              >
                {EXCERPT_UNITS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {t(`admin.projects.excerpts.unit.${value}`, label)}
                  </option>
                ))}
              </select>
              <p id="project-settings-excerpt-unit-help" className="text-xs text-fg-muted">
                {t(
                  'admin.projects.excerpts.unit.help',
                  'Whole sections: a long section is sent in full, up to 6,000 characters a part. Matching paragraphs: only the paragraphs around the match, so a question is cheaper; the numbers below then count paragraph groups of about 1,200 characters. Set 24 and 40 % with it.'
                )}
              </p>
            </div>
            <NumberSetting
              id="project-settings-excerpt-sections"
              label={t('admin.projects.excerpts.maxSections.label', 'Most sections per question')}
              help={t(
                'admin.projects.excerpts.maxSections.help',
                'Per project. Fewer sections make a question cheaper, but a low number loses answers: prefer the minimum match below.'
              )}
              value={draft.excerpts.maxSections}
              range={EXCERPT_SECTIONS_RANGE}
              onChange={value =>
                updateExcerptNumber(EXCERPT_SECTIONS_RANGE, value, maxSections => ({ maxSections }))
              }
            />
            <NumberSetting
              id="project-settings-excerpt-score"
              label={t(
                'admin.projects.excerpts.minScore.label',
                'Minimum match (% of the best section)'
              )}
              help={t(
                'admin.projects.excerpts.minScore.help',
                'A section that matches the question less well than this share of the best one is left out. A higher number sends less text when one section clearly matches best.'
              )}
              value={Math.round(draft.excerpts.minRelativeScore * 100)}
              range={EXCERPT_SCORE_PERCENT_RANGE}
              onChange={value =>
                updateExcerptNumber(EXCERPT_SCORE_PERCENT_RANGE, value, percent => ({
                  minRelativeScore: percent / 100
                }))
              }
            />
          </fieldset>
        )}
        {Array.isArray(draft.knowledgeModes) && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('admin.projects.knowledgeModes.legend', 'Knowledge modes users may choose')}
            </legend>
            {KNOWLEDGE_MODES.map(mode => (
              <label
                key={mode}
                className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300"
              >
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={draft.knowledgeModes.includes(mode)}
                  disabled={mode === 'auto'}
                  onChange={e => toggleKnowledgeMode(mode, e.target.checked)}
                />
                <span>
                  {knowledgeModeLabel(t, mode)}
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    {knowledgeModeDescription(t, mode)}
                  </span>
                </span>
              </label>
            ))}
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {t(
                'admin.projects.knowledgeModes.help',
                'Switch off a mode, for example full context to save cost. A project or chat that uses it falls back to automatic; the links of apps and workflows keep the mode an administrator set.'
              )}
            </p>
          </fieldset>
        )}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('admin.projects.sharing.legend', 'Users may share their projects with')}
          </legend>
          {toggle('allowUsers', t('admin.projects.sharing.allowUsers', 'Specific users'))}
          {toggle('allowGroups', t('admin.projects.sharing.allowGroups', 'Groups'))}
          {toggle(
            'allowEveryone',
            t('admin.projects.sharing.allowEveryone', 'Everyone signed in'),
            t(
              'admin.projects.sharing.allowEveryoneHelp',
              'The project appears for every user, marked "Global".'
            )
          )}
          {toggle(
            'allowCatalog',
            t('admin.projects.sharing.allowCatalog', 'The project catalog'),
            t(
              'admin.projects.sharing.allowCatalogHelp',
              'Owners and editors publish a project; every user can browse the catalog and add it to their projects. Turning this off hides published projects again.'
            )
          )}
        </fieldset>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {t(
            'admin.projects.sharing.permissionHint',
            'Users also need the "projectSharing" permission of their group.'
          )}
        </p>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('admin.projects.limits.legend', 'Limits of user projects')}
          </legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {LIMIT_FIELDS.map(({ key, min, max, decimals }) => {
              const id = `project-settings-limit-${key}`;
              const invalid = limits.invalid.includes(key);
              return (
                <div key={key} className="space-y-1">
                  <label htmlFor={id} className="block text-sm text-gray-700 dark:text-gray-300">
                    {t(`admin.projects.limits.${key}`, LIMIT_LABELS[key][0])}
                  </label>
                  <input
                    id={id}
                    type="number"
                    inputMode={decimals ? 'decimal' : 'numeric'}
                    min={min}
                    max={key === 'maxFiles' ? ceiling : max}
                    step={decimals ? 'any' : 1}
                    value={limitInputs[key] ?? ''}
                    onChange={e => updateLimit(key, e.target.value)}
                    aria-invalid={invalid || undefined}
                    aria-describedby={`${id}-help`}
                    className="block w-full max-w-[12rem] rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-gray-100 px-3 py-2 aria-[invalid=true]:border-red-500"
                  />
                  <p id={`${id}-help`} className="text-xs text-gray-500 dark:text-gray-400">
                    {invalid && (
                      <span className="block text-red-600 dark:text-red-400">
                        {t('admin.projects.limits.invalid', 'Enter a number in the allowed range.')}
                      </span>
                    )}
                    {t(`admin.projects.limits.${key}Help`, LIMIT_LABELS[key][1], {
                      max: key === 'maxFiles' ? ceiling : max
                    })}
                  </p>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {t(
              'admin.projects.limits.applyHint',
              'Changes apply at once. Lowering a limit removes nothing; it only refuses what would go past it.'
            )}
          </p>
        </fieldset>
        {/* The save error is shown by the page's bar; Save and Discard live there too. */}
        {saved && !dirty && (
          <p className="text-sm text-right text-green-700 dark:text-green-400">
            {t('admin.projects.sharing.saved', 'Saved')}
          </p>
        )}
      </div>
    </details>
  );
}

export default ProjectSharingSettingsPanel;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import DynamicLanguageEditor from '../../../shared/components/DynamicLanguageEditor';
import Icon from '../../../shared/components/Icon';
import ReorderableList from '../components/ReorderableList';
import ResourceSelector from '../components/ResourceSelector';
import { makeAdminApiCall, getAdminApiErrorMessage, fetchAdminApps } from '../../../api/adminApi';
import AdminLoadGate from '../components/AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import AdminSaveBar from '../components/AdminSaveBar';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useSavedBaseline } from '../hooks/useSavedBaseline';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { writeClipboardText } from '../../../shared/utils/clipboard';

/** The values the task pane's landing view accepts; mirrored in server/utils/officeStartPage.js. */
const START_PAGE_CHOICES = new Set(['start', 'apps']);

/**
 * What the answer button in the task pane does by default; mirrored in
 * server/utils/officeMailActions.js. `auto` follows the open item — reply all
 * in the reading pane, insert while the user is composing.
 */
const MAIL_ACTION_CHOICES = ['auto', 'answerAll', 'answer', 'forward', 'new', 'insert'];
const DEFAULT_MAIL_ACTION = 'auto';

/**
 * Office.js delivery modes, in the order they are offered. Kept beside the
 * component so the radio list stays declarative; the ids match
 * `OFFICE_JS_MODES` in server/utils/officeJsSource.js.
 */
const OFFICE_JS_MODES = [
  {
    id: 'cdn',
    labelKey: 'admin.officeIntegration.officeJsModeCdn',
    labelFallback: 'Microsoft CDN (recommended)',
    descKey: 'admin.officeIntegration.officeJsModeCdnDesc',
    descFallback:
      'Clients load Office.js straight from Microsoft. Always current, and the only option Microsoft AppSource accepts.'
  },
  {
    id: 'proxy',
    labelKey: 'admin.officeIntegration.officeJsModeProxy',
    labelFallback: 'Proxy through this server',
    descKey: 'admin.officeIntegration.officeJsModeProxyDesc',
    descFallback:
      'This server fetches Office.js from the CDN and caches it. Clients never contact Microsoft \u2014 only this server needs outbound access, and the cached copy stays up to date.'
  },
  {
    id: 'custom',
    labelKey: 'admin.officeIntegration.officeJsModeCustom',
    labelFallback: 'Custom CDN or mirror',
    descKey: 'admin.officeIntegration.officeJsModeCustomDesc',
    descFallback:
      'Load from a URL you control \u2014 a corporate CDN or an artifact proxy mirroring the Microsoft CDN. Neither clients nor this server need access to Microsoft.'
  },
  {
    id: 'bundled',
    labelKey: 'admin.officeIntegration.officeJsModeBundled',
    labelFallback: 'Bundled copy (offline)',
    descKey: 'admin.officeIntegration.officeJsModeBundledDesc',
    descFallback:
      'Serve the copy shipped with this release. Needs no network at all, but never receives updates.'
  }
];

/**
 * One reachability verdict. Kept deliberately small: the operator needs to see
 * which URLs work, not a diagnostic report — the server's status code or error
 * rides along in the title attribute for when they do.
 */
function ReachBadge({ state, label, detail }) {
  const tone =
    state === 'ok'
      ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300'
      : state === 'blocked'
        ? 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300'
        : state === 'opaque' || state === 'error'
          ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300'
          : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300';
  // Never colour alone: the mark carries the state too.
  const mark =
    state === 'ok'
      ? '\u2713'
      : state === 'blocked'
        ? '\u2717'
        : state === 'opaque' || state === 'error'
          ? '?'
          : '\u2026';
  return (
    <span
      className={`inline-block rounded px-1.5 py-0.5 text-[0.6875rem] font-medium ${tone}`}
      title={detail || undefined}
    >
      {mark} {label}
      {detail ? <span className="sr-only"> — {detail}</span> : null}
    </span>
  );
}

/**
 * Which apps the add-in offers. `all` is no restriction — each user sees the
 * apps their groups allow; `limited` narrows that to `appIds`. The server keeps
 * this as `allowedApps` on the add-in's OAuth client (`['*']` for `all`); see
 * server/utils/officeAppAccess.js.
 */
const APP_ACCESS_MODES = new Set(['all', 'limited']);
const DEFAULT_APP_ACCESS = { mode: 'all', appIds: [] };

const readAppAccess = value => ({
  mode: APP_ACCESS_MODES.has(value?.mode) ? value.mode : 'all',
  appIds: Array.isArray(value?.appIds)
    ? value.appIds.filter(id => typeof id === 'string' && id.length > 0)
    : []
});

/** What is sent to the server: the wildcard for `all`, the ids otherwise. */
const appAccessToAllowedApps = access => (access.mode === 'all' ? ['*'] : access.appIds);

// Order does not matter to the server, so it must not make a form look edited.
const sameAllowedApps = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const DEFAULT_START_PAGE = { defaultPage: 'start', defaultAppId: '', featuredAppIds: [] };

// Only the known fields, each well-formed, whatever the server sent.
const readStartPage = value => ({
  defaultPage: START_PAGE_CHOICES.has(value?.defaultPage) ? value.defaultPage : 'start',
  defaultAppId: typeof value?.defaultAppId === 'string' ? value.defaultAppId : '',
  featuredAppIds: Array.isArray(value?.featuredAppIds)
    ? value.featuredAppIds.filter(id => typeof id === 'string' && id.length > 0)
    : []
});

function AdminOfficeIntegrationPage() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState(false);
  const [confirmingRegenerate, setConfirmingRegenerate] = useState(false);
  const [message, setMessage] = useState(null);
  // Why the last save failed, shown next to the save bar (the banner above may be off screen).
  const [saveError, setSaveError] = useState(null);
  const [status, setStatus] = useState(null);

  const [displayName, setDisplayName] = useState({});
  const [description, setDescription] = useState({});
  const [starterPrompts, setStarterPrompts] = useState([]);
  // Where the add-in loads Office.js from. Office.js derives the base path for
  // every other file it needs from this one URL, so a proxy or a custom CDN
  // serves the whole library — see server/utils/officeJsSource.js.
  const [officeJsMode, setOfficeJsMode] = useState('cdn');
  const [officeJsCdnUrl, setOfficeJsCdnUrl] = useState('');
  const [officeJsCustomUrl, setOfficeJsCustomUrl] = useState('');
  const [officeJsResolvedUrl, setOfficeJsResolvedUrl] = useState('');
  const [officeJsResolvedMode, setOfficeJsResolvedMode] = useState('');
  const [officeJsPresets, setOfficeJsPresets] = useState([]);
  // Reachability per URL, keyed by URL: { server, browser } where each is
  // 'checking' | 'ok' | 'blocked', plus the server's status/error detail.
  const [officeJsReach, setOfficeJsReach] = useState({});
  const [officeJsTesting, setOfficeJsTesting] = useState(false);
  // The task pane's landing view: which view opens after sign-in, the app
  // whose chat input the start page shows, and the curated app shortcuts.
  const [startPage, setStartPage] = useState(DEFAULT_START_PAGE);
  // Which apps the add-in offers. Stored on the add-in's OAuth client, where the
  // server enforces it, but edited here next to the start page it narrows.
  // `savedAppAccess` is what is live now; `appAccess` is the form.
  const [appAccess, setAppAccess] = useState(DEFAULT_APP_ACCESS);
  const [savedAppAccess, setSavedAppAccess] = useState(DEFAULT_APP_ACCESS);
  // What the answer button under each assistant reply does by default. Users
  // may override it per device in the pane's Settings dialog (issue #2446).
  const [defaultMailAction, setDefaultMailAction] = useState(DEFAULT_MAIL_ACTION);
  // Every configured app (admin endpoint), for the two app pickers below.
  const [apps, setApps] = useState([]);
  const [appsLoading, setAppsLoading] = useState(true);
  // Unsaved-changes guard over the form fields: the baseline is captured after
  // every successful load (also the reload after Save), so a just-loaded page is
  // never dirty.
  const editedValues = useMemo(
    () => ({
      displayName,
      description,
      starterPrompts,
      officeJsMode,
      officeJsCdnUrl,
      officeJsCustomUrl,
      startPage,
      appAccess,
      defaultMailAction
    }),
    [
      displayName,
      description,
      starterPrompts,
      officeJsMode,
      officeJsCdnUrl,
      officeJsCustomUrl,
      startPage,
      appAccess,
      defaultMailAction
    ]
  );
  const { baseline, captureBaseline } = useSavedBaseline(editedValues);
  const { isDirty, blocker } = useUnsavedChanges(baseline, editedValues);

  // Stable client-side ids are used as React keys while the prompt list is edited.
  // They are stripped before persisting so the server never sees them.
  const emptyPrompt = () => ({
    _id: crypto.randomUUID(),
    title: {},
    message: {}
  });

  // Keep only `{ [lang]: string }` entries so corrupted server data can't break
  // React rendering further down the tree.
  const sanitizeLocalized = (value = {}) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out = {};
    for (const [lang, val] of Object.entries(value)) {
      if (typeof val === 'string') out[lang] = val;
    }
    return out;
  };

  const fetchStatus = async () =>
    (await makeAdminApiCall('/admin/office-integration/status', { method: 'GET' })).data;

  /** Put a loaded status into the form state. */
  const applyStatus = data => {
    setStatus(data);
    setDisplayName(sanitizeLocalized(data.displayName));
    setDescription(sanitizeLocalized(data.description));
    setOfficeJsMode(data.officeJsMode || 'cdn');
    setOfficeJsCdnUrl(data.officeJsCdnUrl || '');
    setOfficeJsCustomUrl(data.officeJsCustomUrl || '');
    setOfficeJsResolvedUrl(data.officeJsResolvedUrl || '');
    setOfficeJsResolvedMode(data.officeJsResolvedMode || '');
    setOfficeJsPresets(Array.isArray(data.officeJsCdnPresets) ? data.officeJsCdnPresets : []);
    setStartPage(readStartPage(data.startPage));
    // Null when there is no OAuth client to read; the card says so.
    const access = data.appAccess ? readAppAccess(data.appAccess) : DEFAULT_APP_ACCESS;
    setAppAccess(access);
    setSavedAppAccess(access);
    setDefaultMailAction(
      MAIL_ACTION_CHOICES.includes(data.defaultMailAction)
        ? data.defaultMailAction
        : DEFAULT_MAIL_ACTION
    );
    setStarterPrompts(
      Array.isArray(data.starterPrompts)
        ? data.starterPrompts.map(p => ({
            _id: crypto.randomUUID(),
            title: sanitizeLocalized(p?.title),
            message: sanitizeLocalized(p?.message)
          }))
        : []
    );
    // The loaded values are the unsaved-changes baseline (also after a reload).
    captureBaseline();
  };

  // Reload after Enable/Disable or a save; the first load goes through the gate below.
  const loadStatus = async () => {
    try {
      setLoading(true);
      applyStatus(await fetchStatus());
    } catch (_err) {
      setMessage({
        type: 'error',
        text: t('admin.officeIntegration.loadError', 'Failed to load Office Integration status')
      });
    } finally {
      setLoading(false);
    }
  };

  // No form, Enable or Save until the status loaded: saving after a failed
  // load would store empty prompts and defaults over the real ones (IN-B6).
  const load = useAdminConfigLoad({
    sources: { status: { load: fetchStatus, onLoad: applyStatus } }
  });
  const ready = load.status === 'ready';

  useEffect(() => {
    let mounted = true;
    fetchAdminApps()
      .then(data => {
        const list = Array.isArray(data) ? data : Array.isArray(data?.apps) ? data.apps : [];
        if (mounted) setApps(list);
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setAppsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // The start page needs a chat to send the message to — iframe/redirect
  // apps cannot be its default app. Any app may be a shortcut.
  const chatApps = useMemo(() => apps.filter(app => (app.type || 'chat') === 'chat'), [apps]);

  const appLabel = app =>
    `${getLocalizedContent(app.name, currentLanguage) || app.id}${
      app.enabled === false ? ` (${t('admin.officeIntegration.disabledApp', 'disabled')})` : ''
    }`;

  const updateStartPage = patch => setStartPage(prev => ({ ...prev, ...patch }));

  // The picker's entries. Ids that no longer match an app stay in the list and
  // stay removable — the server enforces the list as stored, so a stale id is
  // not something the admin may be unable to see.
  const appAccessResources = useMemo(() => {
    const known = apps.map(app => ({
      id: app.id,
      name: `${getLocalizedContent(app.name, currentLanguage) || app.id}${
        app.enabled === false ? ` (${t('admin.officeIntegration.disabledApp', 'disabled')})` : ''
      }`
    }));
    const stale = appsLoading
      ? []
      : appAccess.appIds
          .filter(id => !apps.some(app => app.id === id))
          .map(id => ({
            id,
            name: `${id} (${t('admin.officeIntegration.unknownApp', 'not found')})`
          }));
    return [...known, ...stale];
  }, [apps, appsLoading, appAccess.appIds, currentLanguage, t]);

  // There is only something to save (or to refuse) once the admin has changed it.
  const appAccessDirty =
    !!status?.appAccess &&
    !sameAllowedApps(appAccessToAllowedApps(appAccess), appAccessToAllowedApps(savedAppAccess));
  const appAccessEmpty = appAccess.mode === 'limited' && appAccess.appIds.length === 0;

  // Start-page apps the allow-list would hide: the pane skips an app the user
  // may not open, so a default the list leaves out silently never appears.
  const startPageAppsOutsideList =
    status?.appAccess && appAccess.mode === 'limited'
      ? [...new Set([startPage.defaultAppId, ...startPage.featuredAppIds])].filter(
          id => id && !appAccess.appIds.includes(id)
        )
      : [];
  const startPageAppName = id => {
    const app = apps.find(entry => entry.id === id);
    return (app && getLocalizedContent(app.name, currentLanguage)) || id;
  };

  const mailActionLabels = {
    auto: t(
      'admin.officeIntegration.mailActionAuto',
      'Automatic \u2014 reply all in the reading pane, insert while composing'
    ),
    answerAll: t('admin.officeIntegration.mailActionAnswerAll', 'Reply all'),
    answer: t('admin.officeIntegration.mailActionAnswer', 'Reply to sender'),
    forward: t('admin.officeIntegration.mailActionForward', 'Forward'),
    new: t('admin.officeIntegration.mailActionNew', 'New email'),
    insert: t('admin.officeIntegration.mailActionInsert', 'Insert into the open draft')
  };

  // Keep ids that no longer resolve to an app in the list so they stay
  // removable instead of silently occupying a slot.
  const featuredItems = startPage.featuredAppIds.map(id => ({
    id,
    app: apps.find(app => app.id === id) || null
  }));
  const addableApps = apps.filter(app => !startPage.featuredAppIds.includes(app.id));
  const featuredLabel = item =>
    item.app ? getLocalizedContent(item.app.name, currentLanguage) || item.id : item.id;
  const addFeaturedApp = id => {
    if (!id || startPage.featuredAppIds.includes(id)) return;
    updateStartPage({ featuredAppIds: [...startPage.featuredAppIds, id] });
  };
  const removeFeaturedApp = id => {
    updateStartPage({ featuredAppIds: startPage.featuredAppIds.filter(entry => entry !== id) });
  };

  const handleToggle = async () => {
    if (!ready) return;
    if (!status) return;
    const action = status.enabled ? '_disable' : '_enable';
    try {
      setToggling(true);
      setMessage(null);
      await makeAdminApiCall(`/admin/office-integration/${action}`, { method: 'POST' });
      await loadStatus();
      setMessage({
        type: 'success',
        text: status.enabled
          ? t('admin.officeIntegration.disabled', 'Office Integration disabled')
          : t(
              'admin.officeIntegration.enabled',
              'Office Integration enabled successfully. OAuth client has been created.'
            )
      });
    } catch (_err) {
      setMessage({
        type: 'error',
        text: t('admin.officeIntegration.toggleError', 'Failed to update Office Integration')
      });
    } finally {
      setToggling(false);
    }
  };

  /** "Generate new ID" asks first (ConfirmDialog); the dialog calls this. */
  const handleRegenerateAddinId = async () => {
    setConfirmingRegenerate(false);
    if (!ready) return;
    try {
      setRegeneratingId(true);
      setMessage(null);
      const res = await makeAdminApiCall('/admin/office-integration/regenerate-addin-id', {
        method: 'POST'
      });
      // From the response, not a status reload: with several server workers the
      // reload can hit one that has not picked up the new platform.json yet.
      setStatus(prev => ({ ...prev, addinId: res.data.addinId, addinIdIsShared: false }));
      setMessage({
        type: 'success',
        text: t(
          'admin.officeIntegration.regenerateAddinIdDone',
          'New add-in ID generated. Download the manifest and deploy it again.'
        )
      });
    } catch (err) {
      setMessage({
        type: 'error',
        text: `${t('admin.officeIntegration.regenerateAddinIdError', 'Failed to generate a new add-in ID')}: ${getAdminApiErrorMessage(err)}`
      });
    } finally {
      setRegeneratingId(false);
    }
  };

  // Drop empty/whitespace-only locales and ensure only string values are sent.
  const trimLocalized = (value = {}) => {
    const out = {};
    for (const [lang, val] of Object.entries(value || {})) {
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed.length > 0) out[lang] = trimmed;
      }
    }
    return out;
  };

  /**
   * Can the operator's *browser* load this URL?
   *
   * This is the question that matters for the `cdn` and `custom` modes, where
   * the Office client fetches Office.js itself and this server never does. The
   * admin's browser sits on the same corporate network as the Outlook clients,
   * so it is the closest available stand-in.
   *
   * `no-cors` keeps the check working against a mirror that sends no CORS
   * headers: the response is opaque, but resolving at all means it loaded.
   * Nothing is executed — loading Office.js for real would strip
   * `history.pushState` from this page.
   */
  const probeFromBrowser = async url => {
    // A CORS fetch first, because it yields a real status. Every Office.js CDN
    // Microsoft documents sends `access-control-allow-origin: *`, so this is
    // the normal path and it can tell 200 apart from a 404 or — the case that
    // matters on the networks this feature targets — an intercepting proxy's
    // HTTP block page.
    try {
      const response = await fetch(url, { mode: 'cors', cache: 'no-store' });
      return { state: response.ok ? 'ok' : 'blocked', detail: `HTTP ${response.status}` };
    } catch {
      // No CORS headers (a mirror, typically). `no-cors` still tells us whether
      // the request left the building, but the response is opaque: status is 0
      // even on success, so a 404 or a block page is indistinguishable from a
      // hit. Report that as its own weaker state rather than a tick.
      try {
        await fetch(url, { mode: 'no-cors', cache: 'no-store' });
        return { state: 'opaque' };
      } catch {
        return { state: 'blocked' };
      }
    }
  };

  const handleTestOfficeJs = async () => {
    // Whatever is on screen: every preset, plus the custom URL when that mode
    // is selected, so one click answers "which of these can we actually use?".
    // In custom mode the URL the admin actually cares about is their own, so
    // it is probed and rendered alongside the presets. In the other modes it is
    // not in play — probing it would waste a request and, worse, a half-typed
    // value would fail validation and fail the whole batch.
    const urls = [
      ...new Set(
        [
          ...officeJsPresets.map(p => p.url),
          officeJsMode === 'custom' ? officeJsCustomUrl.trim() : ''
        ].filter(Boolean)
      )
    ];
    if (urls.length === 0) return;

    setOfficeJsTesting(true);
    setOfficeJsReach(
      Object.fromEntries(urls.map(u => [u, { server: 'checking', browser: 'checking' }]))
    );

    // The two halves answer different questions, so neither waits on the other.
    const serverCheck = makeAdminApiCall('/admin/office-integration/office-js/_test', {
      method: 'POST',
      body: { urls }
    })
      .then(res => {
        setOfficeJsReach(prev => {
          const next = { ...prev };
          for (const r of res.data?.items || []) {
            next[r.url] = {
              ...next[r.url],
              server: r.reachable ? 'ok' : 'blocked',
              serverDetail: r.error || (r.status ? `HTTP ${r.status}` : undefined)
            };
          }
          return next;
        });
      })
      .catch(err => {
        // The check itself failed (validation, expired session, 500). That is
        // not evidence the CDN is unreachable, so it gets its own state rather
        // than painting every row as blocked.
        const detail = getAdminApiErrorMessage(err);
        setOfficeJsReach(prev =>
          Object.fromEntries(
            Object.entries(prev).map(([u, v]) => [
              u,
              { ...v, server: 'error', serverDetail: detail }
            ])
          )
        );
      });

    const browserChecks = urls.map(async url => {
      const { state, detail } = await probeFromBrowser(url);
      setOfficeJsReach(prev => ({
        ...prev,
        [url]: { ...prev[url], browser: state, browserDetail: detail }
      }));
    });

    await Promise.allSettled([serverCheck, ...browserChecks]);
    setOfficeJsTesting(false);
  };

  // What the reachability list renders. In custom mode the admin's own URL is
  // listed first, because it is the one their deployment actually uses — a
  // result for four Microsoft CDNs and none for their mirror answers the wrong
  // question.
  const officeJsTestTargets =
    officeJsMode === 'custom' && officeJsCustomUrl.trim()
      ? [{ id: '__custom', url: officeJsCustomUrl.trim(), isCustom: true }, ...officeJsPresets]
      : officeJsPresets;

  const handleSaveConfig = async () => {
    if (!ready) return;
    // An empty "limited" list would be stored as no restriction at all, the
    // opposite of what choosing "only selected apps" means — so it is refused
    // here, and by the server, rather than saved.
    if (appAccessDirty && appAccessEmpty) {
      const text = t(
        'admin.officeIntegration.allowedAppsEmptyError',
        'Select at least one app, or choose "All apps the user can access". An empty list would mean no restriction.'
      );
      setMessage({ type: 'error', text });
      setSaveError(text);
      return;
    }

    try {
      setSaving(true);
      setMessage(null);
      setSaveError(null);

      // Strip the client-only `_id` — the server must never see or persist it.
      const cleanedPrompts = starterPrompts
        .map(p => ({
          title: trimLocalized(p?.title),
          message: trimLocalized(p?.message)
        }))
        .filter(p => Object.keys(p.title).length > 0 && Object.keys(p.message).length > 0);

      await makeAdminApiCall('/admin/office-integration/config', {
        method: 'PUT',
        body: {
          displayName: trimLocalized(displayName),
          description: trimLocalized(description),
          starterPrompts: cleanedPrompts,
          officeJsMode,
          // An empty field would fail validation and 400 the WHOLE save,
          // losing unrelated edits — and the field is hidden in bundled/custom
          // mode, so the admin could not even see what was rejected. Omitting
          // the key leaves the stored value untouched.
          ...(officeJsCdnUrl.trim() ? { officeJsCdnUrl: officeJsCdnUrl.trim() } : {}),
          officeJsCustomUrl: officeJsCustomUrl.trim(),
          startPage: {
            defaultPage: startPage.defaultPage,
            // '' means "automatic"; the server stores no id for it.
            defaultAppId: startPage.defaultAppId || '',
            featuredAppIds: startPage.featuredAppIds
          },
          defaultMailAction,
          // Only when edited: the list lives on the OAuth client, which an admin
          // may also have changed there, and a save of unrelated fields must not
          // overwrite it.
          ...(appAccessDirty ? { allowedApps: appAccessToAllowedApps(appAccess) } : {})
        }
      });
      await loadStatus();
      setMessage({
        type: 'success',
        text: t('admin.officeIntegration.saved', 'Configuration saved')
      });
      setTimeout(() => setMessage(null), 3000);
    } catch (err) {
      // The server names the offending field; the generic string does not.
      const text =
        getAdminApiErrorMessage(err) ||
        t('admin.officeIntegration.saveError', 'Failed to save configuration');
      setMessage({ type: 'error', text });
      setSaveError(text);
    } finally {
      setSaving(false);
    }
  };

  // Back to the loaded values: every field the save bar's Save would send, the allowed apps
  // included.
  const handleDiscard = () => {
    if (!baseline) return;
    setDisplayName(baseline.displayName);
    setDescription(baseline.description);
    setStarterPrompts(baseline.starterPrompts);
    setOfficeJsMode(baseline.officeJsMode);
    setOfficeJsCdnUrl(baseline.officeJsCdnUrl);
    setOfficeJsCustomUrl(baseline.officeJsCustomUrl);
    setStartPage(baseline.startPage);
    setAppAccess(baseline.appAccess);
    setDefaultMailAction(baseline.defaultMailAction);
    setMessage(null);
    setSaveError(null);
  };

  const handlePromptChange = (index, field, value) => {
    setStarterPrompts(prev => {
      const next = [...prev];
      const current = next[index] || emptyPrompt();
      next[index] = {
        ...current,
        [field]: value
      };
      return next;
    });
  };

  const handleAddPrompt = () => {
    setStarterPrompts(prev => [...prev, emptyPrompt()]);
  };

  const handleRemovePrompt = index => {
    setStarterPrompts(prev => prev.filter((_, i) => i !== index));
  };

  const handleMovePrompt = (index, direction) => {
    setStarterPrompts(prev => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const selectClass =
    'block w-full rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 dark:text-gray-100 px-3 py-2 text-sm focus:outline-hidden focus:ring-2 focus:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed';
  const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';
  const helpClass = 'mt-2 text-xs text-gray-500 dark:text-gray-400';

  const manifestUrl = status?.manifestUrl || buildApiUrl('integrations/office-addin/manifest.xml');
  const manifestApiPath = buildApiUrl('integrations/office-addin/manifest.xml');

  const handleDownloadManifest = async () => {
    try {
      const res = await fetch(manifestApiPath);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'manifest.xml';
      a.click();
      URL.revokeObjectURL(url);
    } catch (_err) {
      setMessage({
        type: 'error',
        text: t('admin.officeIntegration.downloadError', 'Failed to download manifest')
      });
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <div className="bg-white dark:bg-gray-800 shadow-xs border-b border-gray-200 dark:border-gray-700">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">
            {t('admin.officeIntegration.title', 'Office Integration')}
          </h1>
          <p className="text-gray-600 dark:text-gray-400 mt-2">
            {t(
              'admin.officeIntegration.description',
              'Configure the Outlook add-in and manage manifest deployment'
            )}
          </p>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        {message && (
          <div
            className={`rounded-lg px-4 py-3 text-sm ${
              message.type === 'error'
                ? 'bg-red-50 text-red-700 border border-red-200 dark:bg-red-900/20 dark:text-red-400'
                : 'bg-green-50 text-green-700 border border-green-200 dark:bg-green-900/20 dark:text-green-400'
            }`}
          >
            {message.text}
          </div>
        )}

        {!ready ? (
          <AdminLoadGate
            load={load}
            resourceLabel={t('admin.officeIntegration.resource', 'Office integration settings')}
          />
        ) : loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="w-8 h-8 border-4 border-gray-200 border-t-indigo-600 rounded-full animate-spin" />
          </div>
        ) : (
          <>
            {/* Enable / Disable */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                    {t('admin.officeIntegration.statusTitle', 'Integration Status')}
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                    {status?.enabled
                      ? t(
                          'admin.officeIntegration.statusEnabled',
                          'The Outlook add-in is enabled and available to users.'
                        )
                      : t(
                          'admin.officeIntegration.statusDisabled',
                          'Enable to auto-create an OAuth client and activate the add-in.'
                        )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleToggle}
                  disabled={toggling}
                  className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-60 ${
                    status?.enabled
                      ? 'bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-900/30 dark:text-red-400'
                      : 'bg-indigo-600 text-white hover:bg-indigo-700'
                  }`}
                >
                  {toggling
                    ? '…'
                    : status?.enabled
                      ? t('admin.officeIntegration.disable', 'Disable')
                      : t('admin.officeIntegration.enable', 'Enable')}
                </button>
              </div>

              {status?.enabled && status?.oauthClientId && (
                <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700 text-sm text-gray-600 dark:text-gray-400">
                  <span className="font-medium text-gray-700 dark:text-gray-300">
                    {t('admin.integrationPages.oauthClientId', 'OAuth Client ID:')}
                  </span>{' '}
                  <code className="font-mono text-xs bg-gray-100 dark:bg-gray-700 px-2 py-0.5 rounded-sm">
                    {status.oauthClientId}
                  </code>
                  {' — '}
                  <Link
                    to={`/admin/oauth/clients/${status.oauthClientId}`}
                    className="text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    {t('admin.officeIntegration.viewClient', 'View OAuth Client')}
                  </Link>
                </div>
              )}
            </div>

            {/* Manifest */}
            {status?.enabled && (
              <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                  {t('admin.officeIntegration.manifestTitle', 'Office Manifest')}
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  {t(
                    'admin.officeIntegration.manifestDesc',
                    'Deploy this manifest in Microsoft 365 Admin Center to make the add-in available to your organization.'
                  )}
                </p>
                <div className="flex items-center gap-3">
                  <input
                    type="text"
                    readOnly
                    value={manifestUrl}
                    className="flex-1 rounded-lg border border-admin-control-border dark:border-admin-control-border-dark bg-gray-50 dark:bg-gray-700 px-3 py-2 text-sm font-mono text-gray-700 dark:text-gray-300 focus:outline-hidden"
                    onClick={e => e.target.select()}
                  />
                  <button
                    type="button"
                    // The field beside it stays selectable when nothing could be copied.
                    onClick={() => writeClipboardText(manifestUrl).catch(() => {})}
                    className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                  >
                    {t('admin.officeIntegration.copy', 'Copy')}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadManifest}
                    className="shrink-0 rounded-lg bg-indigo-600 text-white px-3 py-2 text-sm font-medium hover:bg-indigo-700"
                  >
                    {t('admin.officeIntegration.download', 'Download')}
                  </button>
                </div>
                <div className="mt-4 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('admin.officeIntegration.addinId', 'Add-in ID')}
                    </div>
                    <div className="text-sm font-mono text-gray-600 dark:text-gray-400 truncate">
                      {status?.addinId}
                    </div>
                    {status?.addinIdIsShared && (
                      <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                        {t(
                          'admin.officeIntegration.addinIdShared',
                          'Every iHub installation ships this ID. Generate a new one to install this server next to another one (for example dev and production) in the same Outlook.'
                        )}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmingRegenerate(true)}
                    disabled={regeneratingId}
                    className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                  >
                    {t('admin.officeIntegration.regenerateAddinId', 'Generate new ID')}
                  </button>
                </div>
              </div>
            )}

            {/* Display Settings */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                {t('admin.officeIntegration.displayTitle', 'Display Settings')}
              </h2>
              <div className="space-y-4">
                <DynamicLanguageEditor
                  label={t('admin.officeIntegration.displayName', 'Display Name')}
                  value={displayName}
                  onChange={setDisplayName}
                  type="text"
                />
                <DynamicLanguageEditor
                  label={t('admin.officeIntegration.description', 'Description')}
                  value={description}
                  onChange={setDescription}
                  type="textarea"
                />
              </div>
            </div>

            {/* Available apps: the add-in's OAuth client allow-list */}
            {status?.enabled && status?.oauthClientId && (
              <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1">
                      {t('admin.officeIntegration.allowedAppsTitle', 'Available Apps')}
                    </h2>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      {t(
                        'admin.officeIntegration.allowedAppsDesc',
                        'Which apps the add-in offers. By default a user sees every app their iHub groups allow, exactly as in the web app. Limit the add-in to a few purpose-built apps here. The limit is stored on the add-in’s OAuth client.'
                      )}
                    </p>
                  </div>
                  {status.appAccess && (
                    <span
                      className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                        savedAppAccess.mode === 'all'
                          ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300'
                      }`}
                    >
                      {savedAppAccess.mode === 'all'
                        ? t('admin.officeIntegration.allowedAppsBadgeAll', 'Currently: all apps')
                        : t(
                            'admin.officeIntegration.allowedAppsBadgeLimited',
                            'Currently: limited ({{count}} selected)',
                            { count: savedAppAccess.appIds.length }
                          )}
                    </span>
                  )}
                </div>

                {!status.appAccess ? (
                  <div className="mt-4 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
                    {t(
                      'admin.officeIntegration.allowedAppsClientMissing',
                      'The add-in’s OAuth client could not be found, so its app access cannot be shown. Disable and enable the integration to create it again.'
                    )}
                  </div>
                ) : (
                  <div className="mt-4 max-w-2xl space-y-3">
                    {[
                      {
                        mode: 'all',
                        label: t(
                          'admin.officeIntegration.allowedAppsModeAll',
                          'All apps the user can access'
                        ),
                        desc: t(
                          'admin.officeIntegration.allowedAppsModeAllDesc',
                          'No limit from the add-in. Each user sees the apps their groups allow.'
                        )
                      },
                      {
                        mode: 'limited',
                        label: t(
                          'admin.officeIntegration.allowedAppsModeLimited',
                          'Only selected apps'
                        ),
                        desc: t(
                          'admin.officeIntegration.allowedAppsModeLimitedDesc',
                          'Users see only the selected apps, and only those their groups allow too. Being on this list never grants access on its own.'
                        )
                      }
                    ].map(({ mode, label, desc }) => (
                      <div
                        key={mode}
                        className="flex items-start gap-3 rounded-lg border border-gray-200 dark:border-gray-700 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/40"
                      >
                        <input
                          id={`office-appAccess-${mode}`}
                          type="radio"
                          name="office-appAccess"
                          value={mode}
                          checked={appAccess.mode === mode}
                          onChange={() => setAppAccess(prev => ({ ...prev, mode }))}
                          aria-describedby={`office-appAccess-${mode}-desc`}
                          className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <div className="min-w-0 flex-1">
                          <label
                            htmlFor={`office-appAccess-${mode}`}
                            className="block text-sm font-medium text-gray-700 dark:text-gray-300 cursor-pointer"
                          >
                            {label}
                          </label>
                          <p
                            id={`office-appAccess-${mode}-desc`}
                            className="text-xs text-gray-500 dark:text-gray-400 mt-0.5"
                          >
                            {desc}
                          </p>
                          {mode === 'limited' && appAccess.mode === 'limited' && (
                            <div className="mt-3">
                              {appsLoading ? (
                                <p className="text-xs text-gray-500 dark:text-gray-400">
                                  {t('admin.officeIntegration.allowedAppsLoading', 'Loading apps…')}
                                </p>
                              ) : (
                                <ResourceSelector
                                  label={t(
                                    'admin.officeIntegration.allowedAppsSelected',
                                    'Allowed apps'
                                  )}
                                  resources={appAccessResources}
                                  selectedResources={appAccess.appIds}
                                  onSelectionChange={appIds =>
                                    setAppAccess(prev => ({ ...prev, appIds }))
                                  }
                                  allowWildcard={false}
                                  placeholder={t(
                                    'admin.officeIntegration.allowedAppsSearch',
                                    'Search apps to add...'
                                  )}
                                  emptyMessage={t(
                                    'admin.officeIntegration.allowedAppsNone',
                                    'No apps selected yet.'
                                  )}
                                />
                              )}
                              {appAccessEmpty && (
                                <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                                  {t(
                                    'admin.officeIntegration.allowedAppsEmptyWarning',
                                    'Select at least one app before saving. An empty list would mean no limit.'
                                  )}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}

                    {appAccessDirty && (
                      <p className="text-xs text-indigo-700 dark:text-indigo-300">
                        {t(
                          'admin.officeIntegration.allowedAppsUnsaved',
                          'Unsaved change. It applies when you click Save at the bottom of the page.'
                        )}
                      </p>
                    )}

                    <p className={helpClass}>
                      {t(
                        'admin.officeIntegration.allowedAppsLiveHint',
                        'Takes effect for signed-in users right away. No sign-in or manifest redeploy is needed.'
                      )}{' '}
                      {t(
                        'admin.officeIntegration.allowedAppsModelsHint',
                        'Models and prompts can be limited the same way on the OAuth client.'
                      )}{' '}
                      <Link
                        to={`/admin/oauth/clients/${status.oauthClientId}`}
                        className="text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {t('admin.officeIntegration.viewClient', 'View OAuth Client')}
                      </Link>
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Office.js source */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1">
                {t('admin.officeIntegration.officeJsTitle', 'Office.js Source')}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                {t(
                  'admin.officeIntegration.officeJsDesc',
                  'Where the add-in loads the Office JavaScript library from. Change this if your network blocks Microsoft\u2019s CDN. Office.js loads the rest of the library relative to this URL, so one setting covers the whole library.'
                )}
              </p>

              <div className="space-y-3">
                {OFFICE_JS_MODES.map(({ id, labelKey, labelFallback, descKey, descFallback }) => (
                  <div
                    key={id}
                    className="flex items-start gap-3 rounded-lg border border-gray-200 dark:border-gray-700 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/40"
                  >
                    <input
                      id={`officeJsMode-${id}`}
                      type="radio"
                      name="officeJsMode"
                      value={id}
                      checked={officeJsMode === id}
                      onChange={() => setOfficeJsMode(id)}
                      aria-describedby={`officeJsMode-${id}-desc`}
                      className="mt-0.5 h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <div>
                      <label
                        htmlFor={`officeJsMode-${id}`}
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300 cursor-pointer"
                      >
                        {t(labelKey, labelFallback)}
                      </label>
                      <p
                        id={`officeJsMode-${id}-desc`}
                        className="text-xs text-gray-500 dark:text-gray-400 mt-0.5"
                      >
                        {t(descKey, descFallback)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Upstream CDN: used directly by `cdn`, and as the proxy origin. */}
              {(officeJsMode === 'cdn' || officeJsMode === 'proxy') && (
                <div className="mt-4">
                  <label
                    htmlFor="officeJsCdnUrl"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t('admin.officeIntegration.officeJsCdnUrlLabel', 'Microsoft CDN URL')}
                  </label>
                  <input
                    id="officeJsCdnUrl"
                    type="url"
                    value={officeJsCdnUrl}
                    onChange={e => setOfficeJsCdnUrl(e.target.value)}
                    className="w-full rounded-lg border border-admin-control-border dark:border-admin-control-border-dark dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:border-indigo-500 focus:ring-indigo-500"
                    placeholder="https://officeapis.public.onecdn.static.microsoft/1/office.js"
                  />
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {t(
                      'admin.officeIntegration.officeJsCdnUrlHint',
                      'Must end in /office.js. Pick a known CDN below, or paste another.'
                    )}
                  </p>
                </div>
              )}

              {officeJsMode === 'custom' && (
                <div className="mt-4">
                  <label
                    htmlFor="officeJsCustomUrl"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t('admin.officeIntegration.officeJsCustomUrlLabel', 'Custom Office.js URL')}
                  </label>
                  <input
                    id="officeJsCustomUrl"
                    type="url"
                    value={officeJsCustomUrl}
                    onChange={e => setOfficeJsCustomUrl(e.target.value)}
                    className="w-full rounded-lg border border-admin-control-border dark:border-admin-control-border-dark dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:border-indigo-500 focus:ring-indigo-500"
                    placeholder="https://cdn.example.com/office/office.js"
                  />
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {t(
                      'admin.officeIntegration.officeJsCustomUrlHint',
                      'Must end in /office.js \u2014 Office.js derives the path to every other file it needs from this URL, and cannot find them without that filename. Point this at a pull-through mirror of the Microsoft CDN.'
                    )}
                  </p>
                </div>
              )}

              {/* Known CDNs, with reachability. Which of these a network allows
                  varies — a `microsoft.com` suffix block catches the legacy host
                  but not `*.static.microsoft` — so the test is per URL. */}
              {officeJsMode !== 'bundled' && officeJsPresets.length > 0 && (
                <div className="mt-5 border-t border-gray-200 dark:border-gray-700 pt-4">
                  <div className="flex items-center justify-between gap-3 mb-1">
                    <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('admin.officeIntegration.officeJsKnownCdns', 'Known Office.js CDNs')}
                    </h3>
                    <button
                      type="button"
                      onClick={handleTestOfficeJs}
                      disabled={officeJsTesting}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-xs font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                    >
                      <Icon name={officeJsTesting ? 'refresh' : 'play'} className="h-3.5 w-3.5" />
                      {officeJsTesting
                        ? t('admin.officeIntegration.officeJsTesting', 'Testing\u2026')
                        : t('admin.officeIntegration.officeJsTest', 'Test reachability')}
                    </button>
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                    {t(
                      'admin.officeIntegration.officeJsKnownCdnsDesc',
                      'Checks each URL from this server and from your browser. The server result is what the Proxy mode needs; the browser result is the closer stand-in for an Outlook client, which loads Office.js itself in the Microsoft CDN and Custom modes.'
                    )}
                  </p>

                  <ul className="space-y-2" aria-live="polite">
                    {officeJsTestTargets.map(preset => {
                      const reach = officeJsReach[preset.url];
                      const selected =
                        officeJsMode === 'custom'
                          ? officeJsCustomUrl === preset.url
                          : officeJsCdnUrl === preset.url;
                      return (
                        <li
                          key={preset.id}
                          className="flex items-start justify-between gap-3 rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                              {preset.isCustom
                                ? t(
                                    'admin.officeIntegration.officeJsPresetCustom',
                                    'Your custom URL'
                                  )
                                : t(
                                    `admin.officeIntegration.officeJsPreset.${preset.id}`,
                                    preset.id
                                  )}
                            </p>
                            <code className="block truncate font-mono text-xs text-gray-500 dark:text-gray-400">
                              {preset.url}
                            </code>
                            {reach && (
                              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                <ReachBadge
                                  state={reach.server}
                                  label={t('admin.officeIntegration.officeJsFromServer', 'server')}
                                  detail={reach.serverDetail}
                                />{' '}
                                <ReachBadge
                                  state={reach.browser}
                                  detail={reach.browserDetail}
                                  label={t(
                                    'admin.officeIntegration.officeJsFromBrowser',
                                    'browser'
                                  )}
                                />
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              officeJsMode === 'custom'
                                ? setOfficeJsCustomUrl(preset.url)
                                : setOfficeJsCdnUrl(preset.url)
                            }
                            disabled={selected}
                            className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-600 px-2.5 py-1 text-xs font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                          >
                            {selected
                              ? t('admin.officeIntegration.officeJsPresetInUse', 'In use')
                              : t('admin.officeIntegration.officeJsPresetUse', 'Use')}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {officeJsResolvedUrl && (
                <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
                  {t('admin.officeIntegration.officeJsResolved', 'Currently served to the add-in:')}{' '}
                  <code className="font-mono text-gray-700 dark:text-gray-300">
                    {officeJsResolvedUrl}
                  </code>
                </p>
              )}

              {officeJsResolvedMode && officeJsResolvedMode !== status?.officeJsMode && (
                <div className="mt-3 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 px-4 py-3 text-sm text-red-800 dark:text-red-300">
                  {t(
                    'admin.officeIntegration.officeJsFallbackWarning',
                    'The saved Office.js source could not be used, so the add-in is falling back to {{mode}}. Check the URL above.',
                    { mode: officeJsResolvedMode }
                  )}
                </div>
              )}

              {officeJsMode !== 'cdn' && (
                <div className="mt-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
                  {t(
                    'admin.officeIntegration.officeJsAppSourceWarning',
                    'Microsoft AppSource requires add-ins to load Office.js from the official CDN. Any other source is supported for internal enterprise deployments only \u2014 which is what sideloading or Microsoft 365 admin center deployment does.'
                  )}
                </div>
              )}

              {officeJsMode === 'bundled' && (
                <div className="mt-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
                  {t(
                    'admin.officeIntegration.officeJsBundledWarning',
                    'The bundled copy comes from the @microsoft/office-js npm package, which Microsoft no longer maintains. It never updates \u2014 including for security fixes \u2014 and adds roughly 86 MB to the build. Prefer Proxy or Custom CDN, and use Bundled only where the server has no outbound access at all.'
                  )}
                </div>
              )}
            </div>

            {/* Start page: the pane's landing view */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1">
                {t('admin.officeIntegration.startPageTitle', 'Start Page')}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                {t(
                  'admin.officeIntegration.startPageDesc',
                  'What the task pane shows after sign-in — and which app answers there. Messages typed on the start page open that app and are sent right away, with the open email and any collected emails as context.'
                )}
              </p>

              <div className="max-w-lg space-y-5">
                <div>
                  <label htmlFor="office-startPage-defaultPage" className={labelClass}>
                    {t('admin.officeIntegration.defaultPage', 'Landing view')}
                  </label>
                  <select
                    id="office-startPage-defaultPage"
                    value={startPage.defaultPage}
                    onChange={e => updateStartPage({ defaultPage: e.target.value })}
                    className={selectClass}
                  >
                    <option value="start">
                      {t(
                        'admin.officeIntegration.defaultPageStart',
                        'Start page (greeting, chat input and app shortcuts)'
                      )}
                    </option>
                    <option value="apps">
                      {t('admin.officeIntegration.defaultPageApps', 'All apps (the app list)')}
                    </option>
                  </select>
                  <p className={helpClass}>
                    {t(
                      'admin.officeIntegration.defaultPageHelp',
                      'Where the pane lands after sign-in and where the back button in a chat leads. The app list stays one tap away from the start page either way.'
                    )}
                  </p>
                </div>

                <div>
                  <label htmlFor="office-startPage-defaultAppId" className={labelClass}>
                    {t('admin.officeIntegration.defaultApp', 'Default chat app')}
                  </label>
                  <select
                    id="office-startPage-defaultAppId"
                    value={startPage.defaultAppId}
                    disabled={appsLoading || startPage.defaultPage !== 'start'}
                    onChange={e => updateStartPage({ defaultAppId: e.target.value })}
                    className={selectClass}
                  >
                    <option value="">
                      {t(
                        'admin.officeIntegration.defaultAppAutomatic',
                        'First available app (automatic)'
                      )}
                    </option>
                    {chatApps.map(app => (
                      <option key={app.id} value={app.id}>
                        {appLabel(app)}
                      </option>
                    ))}
                    {/* Keep a stored id visible even if the app no longer exists. */}
                    {!appsLoading &&
                      startPage.defaultAppId &&
                      !chatApps.some(app => app.id === startPage.defaultAppId) && (
                        <option value={startPage.defaultAppId}>
                          {startPage.defaultAppId} (
                          {t('admin.officeIntegration.unknownApp', 'not found')})
                        </option>
                      )}
                  </select>
                  <p className={helpClass}>
                    {t(
                      'admin.officeIntegration.defaultAppHelp',
                      'The app whose chat input the start page shows. When unset — or when a user cannot access it — the top-ranked chat app that user can access is used: favorites first, then the default apps below.'
                    )}
                  </p>
                </div>

                <div>
                  <span className={labelClass}>
                    {t('admin.officeIntegration.featuredApps', 'Default apps')}
                  </span>
                  {featuredItems.length === 0 ? (
                    <p className="rounded-md border border-dashed border-gray-300 dark:border-gray-600 px-3 py-4 text-xs text-gray-500 dark:text-gray-400">
                      {t(
                        'admin.officeIntegration.featuredAppsEmpty',
                        'No default apps yet — the start page lists apps in their configured order, favorites first.'
                      )}
                    </p>
                  ) : (
                    <ReorderableList
                      items={featuredItems}
                      onReorder={items =>
                        updateStartPage({ featuredAppIds: items.map(item => item.id) })
                      }
                      getKey={item => item.id}
                      getLabel={featuredLabel}
                      renderItem={(item, index) => (
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="w-5 shrink-0 text-xs font-semibold text-gray-500 dark:text-gray-400">
                            {index + 1}.
                          </span>
                          {item.app && (
                            <span
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white"
                              style={{ backgroundColor: item.app.color || '#4f46e5' }}
                            >
                              <Icon name={item.app.icon} size="sm" className="h-3.5 w-3.5" />
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate text-sm text-gray-900 dark:text-gray-100">
                            {featuredLabel(item)}
                            {!item.app && !appsLoading && (
                              <span className="ml-1 text-xs text-amber-700 dark:text-amber-400">
                                ({t('admin.officeIntegration.unknownApp', 'not found')})
                              </span>
                            )}
                            {item.app?.enabled === false && (
                              <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">
                                ({t('admin.officeIntegration.disabledApp', 'disabled')})
                              </span>
                            )}
                          </span>
                        </span>
                      )}
                      renderActions={item => (
                        <button
                          type="button"
                          onClick={() => removeFeaturedApp(item.id)}
                          aria-label={t(
                            'admin.officeIntegration.removeFeaturedApp',
                            'Remove {{name}}',
                            {
                              name: featuredLabel(item)
                            }
                          )}
                          title={t('admin.officeIntegration.removeFeaturedApp', 'Remove {{name}}', {
                            name: featuredLabel(item)
                          })}
                          className="rounded-md p-1 text-gray-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/30"
                        >
                          <Icon name="trash" size="sm" />
                        </button>
                      )}
                    />
                  )}
                  <select
                    id="office-startPage-addFeaturedApp"
                    value=""
                    disabled={appsLoading || addableApps.length === 0}
                    onChange={e => addFeaturedApp(e.target.value)}
                    aria-label={t('admin.officeIntegration.addFeaturedApp', 'Add a default app')}
                    className={`${selectClass} mt-2`}
                  >
                    <option value="">
                      {t('admin.officeIntegration.addFeaturedApp', 'Add a default app')}
                    </option>
                    {addableApps.map(app => (
                      <option key={app.id} value={app.id}>
                        {appLabel(app)}
                      </option>
                    ))}
                  </select>
                  <p className={helpClass}>
                    {t(
                      'admin.officeIntegration.featuredAppsHelp',
                      "Shown on the start page in this order, right after each user's favorites. Users who cannot access an app never see it. Drag a row or use the arrows to reorder."
                    )}
                  </p>
                </div>

                {startPageAppsOutsideList.length > 0 && (
                  <div className="rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
                    {t(
                      'admin.officeIntegration.startPageOutsideList',
                      'Not in the available apps above, so the task pane will not show: {{apps}}. Add them there, or pick other apps.',
                      { apps: startPageAppsOutsideList.map(startPageAppName).join(', ') }
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Answer actions: what the button under an assistant reply does */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1">
                {t('admin.officeIntegration.mailActionTitle', 'Answer Actions')}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                {t(
                  'admin.officeIntegration.mailActionDesc',
                  'What the button under each assistant answer does in Outlook. Every action stays available in the button\u2019s menu \u2014 this only picks the one that needs no extra tap.'
                )}
              </p>

              <div className="max-w-lg">
                <label htmlFor="office-defaultMailAction" className={labelClass}>
                  {t('admin.officeIntegration.defaultMailAction', 'Default action')}
                </label>
                <select
                  id="office-defaultMailAction"
                  value={defaultMailAction}
                  onChange={e => setDefaultMailAction(e.target.value)}
                  className={selectClass}
                >
                  {MAIL_ACTION_CHOICES.map(choice => (
                    <option key={choice} value={choice}>
                      {mailActionLabels[choice]}
                    </option>
                  ))}
                </select>
                <p className={helpClass}>
                  {t(
                    'admin.officeIntegration.defaultMailActionHelp',
                    'Users can override this per device in the task pane\u2019s Settings dialog. A choice Outlook cannot offer for the open item falls back to one it can \u2014 pick Reply all and a user composing a draft still gets Insert.'
                  )}
                </p>
              </div>
            </div>

            {/* Starter Prompts */}
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                    {t('admin.officeIntegration.starterPromptsTitle', 'Default Starter Prompts')}
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                    {t(
                      'admin.officeIntegration.starterPromptsDesc',
                      'These prompts are shown in the Outlook add-in when the selected app has no starter prompts defined. Clicking a prompt will send it immediately.'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddPrompt}
                  className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  {t('admin.officeIntegration.addPrompt', 'Add prompt')}
                </button>
              </div>

              {starterPrompts.length === 0 ? (
                <p className="mt-4 text-sm text-gray-500 dark:text-gray-400 italic">
                  {t(
                    'admin.officeIntegration.noPrompts',
                    'No default starter prompts configured. Add one to show suggestions in Outlook.'
                  )}
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  {starterPrompts.map((prompt, index) => (
                    <div
                      key={prompt._id}
                      className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 bg-gray-50/60 dark:bg-gray-900/40"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                          {t('admin.officeIntegration.promptIndex', 'Prompt #{{n}}', {
                            n: index + 1
                          })}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleMovePrompt(index, -1)}
                            disabled={index === 0}
                            className="rounded-sm px-2 py-1 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-40 disabled:hover:bg-transparent"
                            aria-label={t('admin.officeIntegration.moveUp', 'Move up')}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMovePrompt(index, 1)}
                            disabled={index === starterPrompts.length - 1}
                            className="rounded-sm px-2 py-1 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-40 disabled:hover:bg-transparent"
                            aria-label={t('admin.officeIntegration.moveDown', 'Move down')}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemovePrompt(index)}
                            className="rounded-sm px-2 py-1 text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
                          >
                            {t('admin.officeIntegration.remove', 'Remove')}
                          </button>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <DynamicLanguageEditor
                          label={t('admin.officeIntegration.promptTitle', 'Title')}
                          value={prompt?.title || {}}
                          onChange={value => handlePromptChange(index, 'title', value)}
                          type="text"
                        />
                        <DynamicLanguageEditor
                          label={t('admin.officeIntegration.promptMessage', 'Message')}
                          value={prompt?.message || {}}
                          onChange={value => handlePromptChange(index, 'message', value)}
                          type="textarea"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Setup Instructions */}
            {status?.enabled && (
              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl border border-blue-200 dark:border-blue-800 p-6">
                <h2 className="text-base font-semibold text-blue-900 dark:text-blue-300 mb-3">
                  {t('admin.officeIntegration.setupTitle', 'Deployment Instructions')}
                </h2>
                <ol className="text-sm text-blue-800 dark:text-blue-300 space-y-1.5 list-decimal list-inside">
                  <li>
                    {t(
                      'admin.officeIntegration.step1',
                      'Copy the manifest URL above or download the manifest.xml file.'
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.officeIntegration.step2',
                      'Go to Microsoft 365 Admin Center → Settings → Integrated apps.'
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.officeIntegration.step3',
                      "Choose 'Upload custom apps' and paste the manifest URL or upload the file."
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.officeIntegration.step4',
                      'Assign the add-in to users or the entire organization.'
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.officeIntegration.step5',
                      'Users will find the add-in in Outlook under Get Add-ins or My Add-ins.'
                    )}
                  </li>
                </ol>
              </div>
            )}
          </>
        )}
      </div>
      <AdminSaveBar
        dirty={ready && !loading && (isDirty || Boolean(saveError))}
        saving={saving}
        onSave={() => void handleSaveConfig()}
        onDiscard={handleDiscard}
        message={saveError}
      />
      <UnsavedChangesDialog blocker={blocker} />
      <ConfirmDialog
        isOpen={confirmingRegenerate}
        title={t('admin.officeIntegration.regenerateAddinIdTitle', 'Generate a new add-in ID?')}
        message={t(
          'admin.officeIntegration.regenerateAddinIdConsequence',
          'Outlook treats a manifest with a new ID as a different add-in. Everyone using the add-in must install the new manifest, and the old one keeps pointing at this server until it is removed.'
        )}
        confirmLabel={t('admin.officeIntegration.regenerateAddinId', 'Generate new ID')}
        danger
        onConfirm={handleRegenerateAddinId}
        onDeny={() => setConfirmingRegenerate(false)}
      />
    </div>
  );
}

export default AdminOfficeIntegrationPage;

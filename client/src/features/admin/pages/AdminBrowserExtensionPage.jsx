// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { v4 as uuidv4 } from 'uuid';
import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import DynamicLanguageEditor from '../../../shared/components/DynamicLanguageEditor';
import ResourceSelector from '../components/ResourceSelector';
import { makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from '../components/AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import AdminSaveBar from '../components/AdminSaveBar';
import { useSavedBaseline } from '../hooks/useSavedBaseline';

function AdminBrowserExtensionPage() {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [message, setMessage] = useState(null);
  // Why the last save failed, shown next to the save bar (the banner above may be off screen).
  const [saveError, setSaveError] = useState(null);
  const [status, setStatus] = useState(null);

  const [displayName, setDisplayName] = useState({});
  const [description, setDescription] = useState({});
  const [starterPrompts, setStarterPrompts] = useState([]);
  const [extensionIds, setExtensionIds] = useState([]);
  const [newExtensionId, setNewExtensionId] = useState('');
  const [allowedGroups, setAllowedGroups] = useState(['browser-extension']);
  const [availableGroups, setAvailableGroups] = useState([]);
  const [confirmDialog, setConfirmDialog] = useState(null);
  // Unsaved-changes guard: the baseline is captured after every successful load
  // (also the reload after Save), so a just-loaded page is never dirty.
  const editedValues = useMemo(
    () => ({ displayName, description, starterPrompts, extensionIds, allowedGroups }),
    [displayName, description, starterPrompts, extensionIds, allowedGroups]
  );
  const { baseline, captureBaseline } = useSavedBaseline(editedValues);
  const { isDirty, blocker } = useUnsavedChanges(baseline, editedValues);

  const emptyPrompt = () => ({
    _id: uuidv4(),
    title: {},
    message: {}
  });

  const sanitizeLocalized = (value = {}) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out = {};
    for (const [lang, val] of Object.entries(value)) {
      if (typeof val === 'string') out[lang] = val;
    }
    return out;
  };

  const fetchStatus = async () =>
    (await makeAdminApiCall('/admin/browser-extension/status', { method: 'GET' })).data;

  /** Put a loaded status into the form state. */
  const applyStatus = data => {
    setStatus(data);
    setDisplayName(sanitizeLocalized(data.displayName));
    setDescription(sanitizeLocalized(data.description));
    setStarterPrompts(
      Array.isArray(data.starterPrompts)
        ? data.starterPrompts.map(p => ({
            _id: uuidv4(),
            title: sanitizeLocalized(p?.title),
            message: sanitizeLocalized(p?.message)
          }))
        : []
    );
    setExtensionIds(Array.isArray(data.extensionIds) ? data.extensionIds : []);
    setAllowedGroups(
      Array.isArray(data.allowedGroups) && data.allowedGroups.length > 0
        ? data.allowedGroups
        : ['browser-extension']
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
        text: t('admin.browserExtension.loadError', 'Failed to load Browser Extension status')
      });
    } finally {
      setLoading(false);
    }
  };

  const loadGroups = async () => {
    try {
      const res = await makeAdminApiCall('/admin/groups');
      const groupsObj = res?.data?.groups || {};
      // Convert { id: groupObj } -> [{ id, name }] for ResourceSelector
      const list = Object.values(groupsObj).map(g => ({
        id: g.id,
        name: g.name || g.id,
        description: g.description
      }));
      list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      setAvailableGroups(list);
    } catch {
      // Non-fatal — admin can still type the group ID via the search field;
      // ResourceSelector will simply have an empty dropdown.
    }
  };

  // No form, Enable or Save until the status loaded: saving after a failed
  // load would store empty prompts and defaults over the real ones (IN-B6).
  const load = useAdminConfigLoad({
    sources: { status: { load: fetchStatus, onLoad: applyStatus } }
  });
  const ready = load.status === 'ready';

  useEffect(() => {
    void loadGroups();
  }, []);

  const handleToggle = async () => {
    if (!ready) return;
    if (!status) return;
    const action = status.enabled ? '_disable' : '_enable';
    try {
      setToggling(true);
      setMessage(null);
      await makeAdminApiCall(`/admin/browser-extension/${action}`, { method: 'POST' });
      await loadStatus();
      setMessage({
        type: 'success',
        text: status.enabled
          ? t('admin.browserExtension.disabled', 'Browser Extension integration disabled')
          : t(
              'admin.browserExtension.enabled',
              'Browser Extension integration enabled successfully. OAuth client has been created.'
            )
      });
    } catch (_err) {
      setMessage({
        type: 'error',
        text: t(
          'admin.browserExtension.toggleError',
          'Failed to update Browser Extension integration'
        )
      });
    } finally {
      setToggling(false);
    }
  };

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

  const downloadPackage = async format => {
    const path = `/admin/browser-extension/download.${format}`;
    setMessage(null);
    try {
      const response = await makeAdminApiCall(path, { method: 'GET', responseType: 'blob' });
      const blob = response.data;
      const contentDisposition = response.headers?.['content-disposition'] || '';
      const match = contentDisposition.match(/filename="(.+)"/);
      const filename = match ? match[1] : `ihub-extension.${format}`;
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (err) {
      setMessage({
        type: 'error',
        text:
          t('admin.browserExtension.downloadError', 'Failed to download {{format}} package: ', {
            format: format.toUpperCase()
          }) + (err?.message || 'unknown error')
      });
    }
  };

  const handleRotateKey = () => {
    // The same endpoint handles first-time generation and rotation. Skip the
    // "this will invalidate installed copies" confirmation when there's no
    // existing key, because there are no installed copies to invalidate.
    const isFirstTime = !status?.signingKey?.extensionId;
    const doRotate = async () => {
      try {
        setMessage(null);
        await makeAdminApiCall('/admin/browser-extension/rotate-key', { method: 'POST' });
        await loadStatus();
        setMessage({
          type: 'success',
          text: isFirstTime
            ? t(
                'admin.browserExtension.signingKeyGenerated',
                'Signing key generated. You can now download the packaged extension.'
              )
            : t(
                'admin.browserExtension.rotateKeyOk',
                'Signing key rotated; new extension ID issued.'
              )
        });
      } catch (err) {
        setMessage({
          type: 'error',
          text:
            t('admin.browserExtension.rotateKeyError', 'Failed to rotate key: ') +
            (err?.message || 'unknown error')
        });
      }
    };

    if (isFirstTime) {
      void doRotate();
    } else {
      setConfirmDialog({
        title: t('admin.browserExtension.rotateKeyTitle', 'Generate New Signing Key'),
        message: t(
          'admin.browserExtension.rotateKeyConfirm',
          'Generate a new signing key? The extension ID will change and existing installed copies will need to be reinstalled (or use the previous-ID grace window).'
        ),
        danger: true,
        onConfirm: async () => {
          setConfirmDialog(null);
          await doRotate();
        }
      });
    }
  };

  const handleSaveConfig = async () => {
    if (!ready) return;
    try {
      setSaving(true);
      setMessage(null);
      setSaveError(null);

      const cleanedPrompts = starterPrompts
        .map(p => ({
          title: trimLocalized(p?.title),
          message: trimLocalized(p?.message)
        }))
        .filter(p => Object.keys(p.title).length > 0 && Object.keys(p.message).length > 0);

      const cleanedExtensionIds = Array.from(
        new Set(extensionIds.map(s => String(s).trim()).filter(Boolean))
      );

      // ResourceSelector emits ['*'] for "all"; the server treats that and
      // an empty array as "no group restriction".
      const cleanedAllowedGroups = Array.isArray(allowedGroups)
        ? Array.from(new Set(allowedGroups.filter(Boolean)))
        : [];

      await makeAdminApiCall('/admin/browser-extension/config', {
        method: 'PUT',
        body: {
          displayName: trimLocalized(displayName),
          description: trimLocalized(description),
          starterPrompts: cleanedPrompts,
          extensionIds: cleanedExtensionIds,
          allowedGroups: cleanedAllowedGroups
        }
      });
      await loadStatus();
      setMessage({
        type: 'success',
        text: t('admin.browserExtension.saved', 'Configuration saved')
      });
      setTimeout(() => setMessage(null), 3000);
    } catch (_err) {
      const text = t('admin.browserExtension.saveError', 'Failed to save configuration');
      setMessage({ type: 'error', text });
      setSaveError(text);
    } finally {
      setSaving(false);
    }
  };

  // Back to the loaded values: every field of the form and the extension ID being typed.
  const handleDiscard = () => {
    if (!baseline) return;
    setDisplayName(baseline.displayName);
    setDescription(baseline.description);
    setStarterPrompts(baseline.starterPrompts);
    setExtensionIds(baseline.extensionIds);
    setAllowedGroups(baseline.allowedGroups);
    setNewExtensionId('');
    setMessage(null);
    setSaveError(null);
  };

  const handleAddExtensionId = () => {
    const value = String(newExtensionId).trim().toLowerCase();
    if (!value) return;
    if (!/^[a-z0-9.-]{8,128}$/.test(value)) {
      setMessage({
        type: 'error',
        text: t(
          'admin.browserExtension.invalidExtensionId',
          'Extension IDs must be 8–128 characters and contain only letters, digits, dots, dashes, or underscores.'
        )
      });
      return;
    }
    if (extensionIds.includes(value)) {
      setNewExtensionId('');
      return;
    }
    setExtensionIds(prev => [...prev, value]);
    setNewExtensionId('');
  };

  const handleRemoveExtensionId = id => {
    setExtensionIds(prev => prev.filter(existing => existing !== id));
  };

  const handlePromptChange = (index, field, value) => {
    setStarterPrompts(prev => {
      const next = [...prev];
      const current = next[index] || emptyPrompt();
      next[index] = { ...current, [field]: value };
      return next;
    });
  };

  const handleAddPrompt = () => setStarterPrompts(prev => [...prev, emptyPrompt()]);
  const handleRemovePrompt = index => setStarterPrompts(prev => prev.filter((_, i) => i !== index));
  const handleMovePrompt = (index, direction) => {
    setStarterPrompts(prev => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <div className="bg-white dark:bg-gray-800 shadow-xs border-b border-gray-200 dark:border-gray-700">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">
            {t('admin.browserExtension.title', 'Browser Extension')}
          </h1>
          <p className="text-gray-600 dark:text-gray-400 mt-2">
            {t(
              'admin.browserExtension.description',
              'Configure the iHub browser extension, its OAuth client, and which users can install it.'
            )}
          </p>
        </div>
      </div>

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
            resourceLabel={t('admin.browserExtension.resource', 'browser extension settings')}
          />
        ) : loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="w-8 h-8 border-4 border-gray-200 border-t-emerald-600 rounded-full animate-spin" />
          </div>
        ) : (
          <>
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                    {t('admin.browserExtension.statusTitle', 'Integration Status')}
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                    {status?.enabled
                      ? t(
                          'admin.browserExtension.statusEnabled',
                          'The browser extension integration is enabled. Users can sign in via the extension.'
                        )
                      : t(
                          'admin.browserExtension.statusDisabled',
                          'Enable to auto-create the OAuth client and allow users to sign in from the extension.'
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
                      : 'bg-emerald-700 text-white hover:bg-emerald-800'
                  }`}
                >
                  {toggling
                    ? '…'
                    : status?.enabled
                      ? t('admin.browserExtension.disable', 'Disable')
                      : t('admin.browserExtension.enable', 'Enable')}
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
                    className="text-emerald-700 hover:underline dark:text-emerald-400"
                  >
                    {t('admin.browserExtension.viewClient', 'View OAuth Client')}
                  </Link>
                </div>
              )}

              {status?.enabled && status?.configUrl && (
                <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-700 text-sm text-gray-600 dark:text-gray-400">
                  <span className="font-medium text-gray-700 dark:text-gray-300">
                    {t('admin.browserExtension.configUrl', 'Runtime config URL')}:
                  </span>{' '}
                  <code className="font-mono text-xs bg-gray-100 dark:bg-gray-700 px-2 py-0.5 rounded-sm break-all">
                    {status.configUrl}
                  </code>
                </div>
              )}
            </div>

            {status?.enabled && !status?.signingKey?.extensionId && (
              <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
                  {t(
                    'admin.browserExtension.signingKeyMissingTitle',
                    'Set up packaged downloads (optional)'
                  )}
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  {t(
                    'admin.browserExtension.signingKeyMissingDesc',
                    'Generate an RSA signing key to unlock the packaged ZIP / CRX download flow. The key fixes the extension ID so a single build works for everyone in your organisation. You only need this for end-user distribution — for unpacked dev installs use the "Additional unpacked extension IDs" textarea below to register each developer\'s Chrome-assigned ID.'
                  )}
                </p>
                <button
                  type="button"
                  onClick={handleRotateKey}
                  className="rounded-lg bg-emerald-700 text-white px-4 py-2 text-sm font-medium hover:bg-emerald-800"
                >
                  {t('admin.browserExtension.generateSigningKey', 'Generate signing key')}
                </button>
              </div>
            )}

            {status?.enabled && status?.signingKey?.extensionId && (
              <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                  {t('admin.browserExtension.packageTitle', 'Packaged Extension')}
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  {t(
                    'admin.browserExtension.packageDesc',
                    'Download a customised extension build for this iHub deployment. The base URL, OAuth client ID and starter prompts are baked in, so end users just install and sign in — no setup required. The extension ID is fixed by the signing key, so the same package works for everyone.'
                  )}
                </p>

                <dl className="text-sm grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
                  <div>
                    <dt className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">
                      {t('admin.browserExtension.extensionId', 'Extension ID')}
                    </dt>
                    <dd className="mt-1">
                      <code className="font-mono text-xs bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded-sm break-all">
                        {status.signingKey.extensionId}
                      </code>
                    </dd>
                  </div>
                  {status.signingKey.previousExtensionId && (
                    <div>
                      <dt className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">
                        {t('admin.browserExtension.previousExtensionId', 'Previous ID (grace)')}
                      </dt>
                      <dd className="mt-1">
                        <code className="font-mono text-xs bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded-sm break-all">
                          {status.signingKey.previousExtensionId}
                        </code>
                      </dd>
                    </div>
                  )}
                  {status.signingKey.createdAt && (
                    <div>
                      <dt className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">
                        {t('admin.browserExtension.keyCreated', 'Key created')}
                      </dt>
                      <dd className="mt-1 text-gray-700 dark:text-gray-300">
                        {new Date(status.signingKey.createdAt).toLocaleString()}
                      </dd>
                    </div>
                  )}
                </dl>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => downloadPackage('zip')}
                    className="rounded-lg bg-emerald-700 text-white px-4 py-2 text-sm font-medium hover:bg-emerald-800"
                  >
                    {t('admin.browserExtension.downloadZip', 'Download ZIP')}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadPackage('crx')}
                    className="rounded-lg bg-emerald-700 text-white px-4 py-2 text-sm font-medium hover:bg-emerald-800"
                  >
                    {t('admin.browserExtension.downloadCrx', 'Download CRX')}
                  </button>
                  <button
                    type="button"
                    onClick={handleRotateKey}
                    className="rounded-lg border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400 px-4 py-2 text-sm font-medium hover:bg-red-50 dark:hover:bg-red-900/20"
                  >
                    {t('admin.browserExtension.rotateKey', 'Rotate signing key')}
                  </button>
                </div>

                <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
                  {t(
                    'admin.browserExtension.packageHint',
                    'ZIP: unzip and "Load unpacked" in chrome://extensions, or distribute via enterprise policy. CRX: drag-and-drop install or enterprise policy. Rotate the key only when you need to invalidate every installed copy.'
                  )}
                </p>
              </div>
            )}

            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
                {t('admin.browserExtension.idsTitle', 'Allowed extension IDs')}
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                {t(
                  'admin.browserExtension.idsDesc',
                  'Each entry registers https://<id>.chromiumapp.org/cb (Chrome / Edge) and https://<id>.extensions.allizom.org/cb (Firefox) on the OAuth client and adds chrome-extension://<id> + moz-extension://<id> to the CORS allowlist. The packaged-download ID, when a signing key is configured, is registered automatically and is shown below for reference — you only need entries here for developers side-loading their own unpacked builds (each gets a different Chrome-assigned ID).'
                )}
              </p>

              {status?.signingKey?.extensionId && (
                <div className="mb-4">
                  <div className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase mb-2">
                    {t(
                      'admin.browserExtension.idsManagedByKey',
                      'Managed by signing key (auto-registered)'
                    )}
                  </div>
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/20">
                    <span aria-hidden className="text-emerald-700 dark:text-emerald-400">
                      🔒
                    </span>
                    <code className="font-mono text-xs flex-1 break-all text-emerald-900 dark:text-emerald-200">
                      {status.signingKey.extensionId}
                    </code>
                    <span className="text-xs text-emerald-700 dark:text-emerald-400 shrink-0">
                      {t('admin.browserExtension.idsPackagedBuild', 'Packaged build')}
                    </span>
                  </div>
                  {status.signingKey.previousExtensionId && (
                    <div className="mt-2 flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40">
                      <span aria-hidden className="text-gray-600 dark:text-gray-400">
                        ⏳
                      </span>
                      <code className="font-mono text-xs flex-1 break-all text-gray-700 dark:text-gray-300">
                        {status.signingKey.previousExtensionId}
                      </code>
                      <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0">
                        {t('admin.browserExtension.idsPreviousBuild', 'Previous build (grace)')}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase mb-2">
                {t('admin.browserExtension.idsManualHeading', 'Additional unpacked extension IDs')}
              </div>
              {extensionIds.length === 0 ? (
                <p className="text-sm text-gray-500 dark:text-gray-400 italic mb-3">
                  {t('admin.browserExtension.idsEmpty', 'No additional extension IDs registered.')}
                </p>
              ) : (
                <ul className="space-y-2 mb-3">
                  {extensionIds.map(id => (
                    <li
                      key={id}
                      className="flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900"
                    >
                      <code className="font-mono text-xs flex-1 break-all text-gray-700 dark:text-gray-200">
                        {id}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleRemoveExtensionId(id)}
                        className="shrink-0 rounded-sm px-2 py-1 text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
                        aria-label={t('admin.browserExtension.idsRemove', 'Remove')}
                      >
                        {t('admin.browserExtension.idsRemove', 'Remove')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newExtensionId}
                  onChange={e => setNewExtensionId(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddExtensionId();
                    }
                  }}
                  placeholder="abcdefghijklmnopabcdefghijklmnop"
                  className="flex-1 rounded-lg border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-900 px-3 py-2 text-sm font-mono text-gray-700 dark:text-gray-200 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={handleAddExtensionId}
                  disabled={!newExtensionId.trim()}
                  className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {t('admin.browserExtension.idsAdd', 'Add')}
                </button>
              </div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                {t('admin.browserExtension.groupsTitle', 'Allowed Groups')}
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
                {t(
                  'admin.browserExtension.groupsDesc',
                  'Pick which internal groups can sign in via the extension. Defaults to the "browser-extension" group. Pick "All (*)" to skip the group check entirely. Users not in any allowed group see an access-denied page during sign-in.'
                )}
              </p>
              <ResourceSelector
                label={t('admin.browserExtension.groupsTitle', 'Allowed Groups')}
                resources={availableGroups}
                selectedResources={allowedGroups}
                onSelectionChange={setAllowedGroups}
                placeholder={t('admin.browserExtension.groupsSearch', 'Search groups to add...')}
                emptyMessage={t(
                  'admin.browserExtension.groupsEmpty',
                  'No groups selected — sign-in is unrestricted (any authenticated user can use the extension)'
                )}
                allowWildcard={true}
              />
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                {t('admin.browserExtension.displayTitle', 'Display Settings')}
              </h2>
              <div className="space-y-4">
                <DynamicLanguageEditor
                  label={t('admin.browserExtension.displayName', 'Display Name')}
                  value={displayName}
                  onChange={setDisplayName}
                  type="text"
                />
                <DynamicLanguageEditor
                  label={t('admin.browserExtension.descriptionLabel', 'Description')}
                  value={description}
                  onChange={setDescription}
                  type="textarea"
                />
              </div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xs border border-gray-200 dark:border-gray-700 p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                    {t('admin.browserExtension.starterPromptsTitle', 'Default Starter Prompts')}
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                    {t(
                      'admin.browserExtension.starterPromptsDesc',
                      'Prompts shown in the extension side panel when the selected app has no starter prompts of its own.'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddPrompt}
                  className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  {t('admin.browserExtension.addPrompt', 'Add prompt')}
                </button>
              </div>

              {starterPrompts.length === 0 ? (
                <p className="mt-4 text-sm text-gray-500 dark:text-gray-400 italic">
                  {t('admin.browserExtension.noPrompts', 'No default starter prompts configured.')}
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
                          {t('admin.browserExtension.promptIndex', 'Prompt #{{n}}', {
                            n: index + 1
                          })}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleMovePrompt(index, -1)}
                            disabled={index === 0}
                            className="rounded-sm px-2 py-1 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-40 disabled:hover:bg-transparent"
                            aria-label={t('admin.browserExtension.moveUp', 'Move up')}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMovePrompt(index, 1)}
                            disabled={index === starterPrompts.length - 1}
                            className="rounded-sm px-2 py-1 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-40 disabled:hover:bg-transparent"
                            aria-label={t('admin.browserExtension.moveDown', 'Move down')}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemovePrompt(index)}
                            className="rounded-sm px-2 py-1 text-xs text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
                          >
                            {t('admin.browserExtension.remove', 'Remove')}
                          </button>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <DynamicLanguageEditor
                          label={t('admin.browserExtension.promptTitle', 'Title')}
                          value={prompt?.title || {}}
                          onChange={value => handlePromptChange(index, 'title', value)}
                          type="text"
                        />
                        <DynamicLanguageEditor
                          label={t('admin.browserExtension.promptMessage', 'Message')}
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

            {status?.enabled && (
              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl border border-blue-200 dark:border-blue-800 p-6">
                <h2 className="text-base font-semibold text-blue-900 dark:text-blue-300 mb-3">
                  {t('admin.browserExtension.setupTitle', 'Distribution Instructions')}
                </h2>
                <ol className="text-sm text-blue-800 dark:text-blue-300 space-y-1.5 list-decimal list-inside">
                  <li>
                    {t(
                      'admin.browserExtension.step1',
                      'Load the extension folder under /browser-extension into Chrome via chrome://extensions → Developer mode → Load unpacked, or package and distribute via the Chrome Web Store.'
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.browserExtension.step2',
                      'Copy the extension ID Chrome assigns and add it to the "Extension IDs" list above; save.'
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.browserExtension.step3',
                      'In the extension options page, point the extension at this iHub instance and sign in with PKCE.'
                    )}
                  </li>
                  <li>
                    {t(
                      'admin.browserExtension.step4',
                      'Add eligible users to the "browser-extension" group (or whichever group(s) you listed above) so they can sign in.'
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
      <ConfirmDialog
        isOpen={!!confirmDialog}
        title={confirmDialog?.title ?? ''}
        message={confirmDialog?.message ?? ''}
        danger={confirmDialog?.danger}
        onConfirm={() => confirmDialog?.onConfirm()}
        onDeny={() => setConfirmDialog(null)}
      />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

export default AdminBrowserExtensionPage;

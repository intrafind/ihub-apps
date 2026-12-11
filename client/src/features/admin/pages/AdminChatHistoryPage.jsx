// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { makeAdminApiCall } from '../../../api/adminApi';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import AdminSaveBar from '../components/AdminSaveBar';

const inputClass =
  'w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100';
const cardClass = 'bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6';
const headingClass =
  'text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4 flex items-center';

function errorText(error, fallback) {
  return error?.response?.data?.detail || error?.message || fallback;
}

/** Whether the bar is offered: the settings loaded, and they changed or the last save failed. */
function offersSave(savedSettings, isDirty, saveFailed) {
  return savedSettings !== null && (isDirty || saveFailed);
}

function formatNumber(value) {
  return typeof value === 'number' ? value.toLocaleString() : '—';
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

/** One gate in the "is this being stored?" chain. */
function ShareStateBadge({ state, t }) {
  const labels = {
    active: t('admin.chatHistory.shares.state.active', 'Active'),
    revoked: t('admin.chatHistory.shares.state.revoked', 'Revoked'),
    expired: t('admin.chatHistory.shares.state.expired', 'Expired'),
    exhausted: t('admin.chatHistory.shares.state.exhausted', 'View limit reached')
  };
  const tone =
    state === 'active'
      ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200'
      : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300';
  return (
    <span className={`inline-block text-xs font-medium rounded-full px-2 py-0.5 ${tone}`}>
      {labels[state] || state}
    </span>
  );
}

function shareModeLabel(mode, t) {
  return (
    {
      users: t('admin.chatHistory.shares.mode.users', 'Specific users'),
      authenticated: t('admin.chatHistory.shares.mode.authenticated', 'Signed-in users'),
      public: t('admin.chatHistory.shares.mode.public', 'Public')
    }[mode] || mode
  );
}

function GateRow({ ok, label, detail, action }) {
  return (
    <li className="flex items-start justify-between gap-4 py-2">
      <div className="flex items-start">
        <Icon
          name={ok ? 'check-circle' : 'x-circle'}
          className={`w-5 h-5 mr-2 shrink-0 ${ok ? 'text-green-500' : 'text-red-500'}`}
        />
        <div>
          <p className="text-sm font-medium text-gray-900 dark:text-gray-100">{label}</p>
          {detail && <p className="text-xs text-gray-500 dark:text-gray-400">{detail}</p>}
        </div>
      </div>
      {action}
    </li>
  );
}

function StatTile({ label, value, hint }) {
  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4">
      <p className="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">{label}</p>
      <p className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mt-1">{value}</p>
      {hint && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{hint}</p>}
    </div>
  );
}

function CountList({ title, counts }) {
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  return (
    <div>
      <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{title}</h3>
      {entries.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">—</p>
      ) : (
        <ul className="text-sm space-y-1">
          {entries.map(([key, count]) => (
            <li key={key} className="flex justify-between text-gray-700 dark:text-gray-300">
              <span className="font-mono">{key}</span>
              <span>{formatNumber(count)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TopTable({ title, rows, keyName, keyLabel, t }) {
  return (
    <div>
      <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{title}</h3>
      {!rows || rows.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">—</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
              <th className="py-1 font-medium">{keyLabel}</th>
              <th className="py-1 font-medium text-right">
                {t('admin.chatHistory.stats.chats', 'Chats')}
              </th>
              <th className="py-1 font-medium text-right">
                {t('admin.chatHistory.stats.messages', 'Messages')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr
                key={row[keyName]}
                className="border-t border-gray-100 dark:border-gray-700 text-gray-700 dark:text-gray-300"
              >
                <td className="py-1 font-mono truncate max-w-xs">{row[keyName]}</td>
                <td className="py-1 text-right">{formatNumber(row.chats)}</td>
                <td className="py-1 text-right">{formatNumber(row.messages)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function NumberField({ id, label, help, value, onChange, min, max }) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
      >
        {label}
      </label>
      <input
        id={id}
        type="number"
        step="1"
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : ''}
        onChange={e => {
          const parsed = Number.parseInt(e.target.value, 10);
          onChange(Number.isFinite(parsed) ? parsed : 0);
        }}
        className={inputClass}
      />
      {help && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{help}</p>}
    </div>
  );
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** A size setting held in bytes and edited in MB (or GB); 0 or less means no cap. */
function SizeField({ id, label, help, bytes, unit = MB, unitLabel = 'MB', onChange }) {
  const shown = bytes > 0 ? Math.round((bytes / unit) * 100) / 100 : 0;
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
      >
        {label} ({unitLabel})
      </label>
      <input
        id={id}
        type="number"
        step="1"
        min={0}
        value={shown}
        onChange={e => {
          const parsed = Number.parseFloat(e.target.value);
          onChange(Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * unit) : 0);
        }}
        className={inputClass}
      />
      {help && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{help}</p>}
    </div>
  );
}

function CheckboxField({ id, label, help, checked, onChange, disabled = false }) {
  return (
    <div>
      <label htmlFor={id} className={`flex items-center${disabled ? ' opacity-60' : ''}`}>
        <input
          id={id}
          type="checkbox"
          checked={!!checked}
          disabled={disabled}
          onChange={e => onChange(e.target.checked)}
          className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
        />
        <span className="ml-2 text-sm font-medium text-gray-700 dark:text-gray-300">{label}</span>
      </label>
      {help && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 ml-6">{help}</p>}
    </div>
  );
}

/**
 * Text recognition at upload (#3986), inside "Uploaded files": the installation-wide engine that
 * reads images and the PDF pages without a text layer once when they are uploaded
 * (`platform.ocr.engine`: `model`, a vision model, or an installed OCR integration such as the
 * iFinder OCR service), the model of the `model` engine (`platform.ocr.modelId`, "Off" when empty),
 * the most pages it reads per document (`platform.ocr.maxPages`), and whether chats use it
 * (`platform.uploads.recognizeText`; an app can override it). Projects always use the engine while
 * it is ready.
 *
 * @param {Object} props
 * @param {{engine?: string, modelId: string|null, maxPages: number, pages?: string, minFigurePercent?: number}} props.ocr -
 *   `settings.ocr`; `pages`: which pages of a PDF with text are read (`scanned`, `smart`, `all`),
 *   `minFigurePercent`: from how much picture or drawing `smart` reads a page with text.
 * @param {boolean} props.recognizeText - `settings.uploads.recognizeText`.
 * @param {Array<{id: string, name: string|Object}>} props.models - `ocrModels` of the overview:
 *   the enabled models that read images.
 * @param {Array<{id: string, name: string, enabled: boolean}>} props.engines - `ocrEngines` of the
 *   overview: the installed OCR integrations.
 * @param {string} props.language
 * @param {(key: 'engine'|'modelId'|'maxPages'|'pages'|'minFigurePercent', value: string|number|null) => void} props.onOcrChange
 * @param {(value: boolean) => void} props.onRecognizeTextChange
 * @param {Function} props.t
 * @returns {JSX.Element}
 */
function TextRecognitionSettings({
  ocr,
  recognizeText,
  models,
  engines,
  language,
  onOcrChange,
  onRecognizeTextChange,
  t
}) {
  const engine = ocr.engine || 'model';
  const usesModel = engine === 'model';
  const modelId = ocr.modelId || '';
  // A model that was picked and is no longer offered (disabled, or no longer reads images) stays
  // visible, so the admin sees what is set and can switch it off or replace it.
  const missing = modelId && !models.some(model => model.id === modelId);
  const pickedEngine = engines.find(entry => entry.id === engine) || null;
  const engineMissing = !usesModel && !pickedEngine;
  const ready = usesModel ? Boolean(modelId) : pickedEngine?.enabled === true;
  const pageSelection = ocr.pages || 'smart';
  return (
    <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {t('admin.chatHistory.uploads.ocr.title', 'Text recognition')}
        </h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
          {t(
            'admin.chatHistory.uploads.ocr.description',
            'The text of an image (PNG, JPEG, GIF, WebP) or of the PDF pages without a text layer is read once, when the file is uploaded; every model then works with that text. Projects use it whenever an engine is ready; chats only when switched on below. The images and pages are sent to the engine when they are uploaded: the provider of the model, or the OCR service.'
          )}
        </p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="uploads-ocr-engine"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
          >
            {t('admin.chatHistory.uploads.ocr.engine', 'Engine')}
          </label>
          <select
            id="uploads-ocr-engine"
            value={engine}
            onChange={e => onOcrChange('engine', e.target.value)}
            className={inputClass}
          >
            <option value="model">
              {t('admin.chatHistory.uploads.ocr.engineModel', 'A model that reads images')}
            </option>
            {engines.map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.enabled
                  ? entry.name
                  : t('admin.chatHistory.uploads.ocr.engineOff', '{{name}} (switched off)', {
                      name: entry.name
                    })}
              </option>
            ))}
            {engineMissing && (
              <option value={engine}>
                {t('admin.chatHistory.uploads.ocr.unavailable', '{{model}} (not available)', {
                  model: engine
                })}
              </option>
            )}
          </select>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {engines.length > 0
              ? t(
                  'admin.chatHistory.uploads.ocr.engineHelp',
                  'An OCR integration reads the pages on its own servers instead of a model; set it up under Admin → Integrations.'
                )
              : t(
                  'admin.chatHistory.uploads.ocr.engineNone',
                  'To use an OCR service instead of a model, install an OCR integration (such as the iFinder OCR service) under Admin → Integrations.'
                )}{' '}
            <Link
              to="/admin/integrations"
              className="text-blue-600 dark:text-blue-400 hover:underline"
            >
              {t('admin.chatHistory.uploads.ocr.integrationsLink', 'Open Integrations')}
            </Link>
          </p>
        </div>
        {usesModel ? (
          <div>
            <label
              htmlFor="uploads-ocr-model"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              {t('admin.chatHistory.uploads.ocr.modelId', 'Text recognition model')}
            </label>
            <select
              id="uploads-ocr-model"
              value={modelId}
              onChange={e => onOcrChange('modelId', e.target.value || null)}
              className={inputClass}
            >
              <option value="">{t('admin.chatHistory.uploads.ocr.off', 'Off')}</option>
              {models.map(model => (
                <option key={model.id} value={model.id}>
                  {getLocalizedContent(model.name, language) || model.id}
                </option>
              ))}
              {missing && (
                <option value={modelId}>
                  {t('admin.chatHistory.uploads.ocr.unavailable', '{{model}} (not available)', {
                    model: modelId
                  })}
                </option>
              )}
            </select>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              {t(
                'admin.chatHistory.uploads.ocr.modelIdHelp',
                'Only enabled models that read images are offered. "Off" stops text recognition: images are then refused and scanned PDFs are handled as before.'
              )}
            </p>
          </div>
        ) : (
          <div className="text-xs text-gray-500 dark:text-gray-400 md:pt-6">
            {ready
              ? t(
                  'admin.chatHistory.uploads.ocr.engineReady',
                  'Images and scanned pages go to {{name}}. Its own settings (address, languages) decide how well it reads them.',
                  { name: pickedEngine.name }
                )
              : t(
                  'admin.chatHistory.uploads.ocr.engineNotReady',
                  'This integration is switched off or no longer installed, so nothing is recognized: images are refused and scanned PDFs are handled as before.'
                )}
          </div>
        )}
        <NumberField
          id="uploads-ocr-max-pages"
          label={t('admin.chatHistory.uploads.ocr.maxPages', 'Most pages per document')}
          help={t(
            'admin.chatHistory.uploads.ocr.maxPagesHelp',
            'Pages beyond this are not read; the document then says that only the first pages were recognized. Each page is one request to the engine.'
          )}
          min={1}
          value={ocr.maxPages}
          onChange={value => onOcrChange('maxPages', Math.max(1, value))}
        />
        <div>
          <label
            htmlFor="uploads-ocr-pages"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
          >
            {t('admin.chatHistory.uploads.ocr.pages', 'Pages of PDFs with text')}
          </label>
          <select
            id="uploads-ocr-pages"
            value={pageSelection}
            onChange={e => onOcrChange('pages', e.target.value)}
            className={inputClass}
          >
            <option value="scanned">
              {t('admin.chatHistory.uploads.ocr.pagesScanned', 'Only pages without text')}
            </option>
            <option value="smart">
              {t(
                'admin.chatHistory.uploads.ocr.pagesSmart',
                'Smart: also pages with large pictures or drawings'
              )}
            </option>
            <option value="all">{t('admin.chatHistory.uploads.ocr.pagesAll', 'All pages')}</option>
          </select>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {t(
              'admin.chatHistory.uploads.ocr.pagesHelp',
              'Pages without a text layer are always read. A page with text that is read gets the recognized text in place of its own, so a chart or diagram next to the text is read too; if reading it fails, the page keeps its text.'
            )}
          </p>
        </div>
        {pageSelection === 'smart' && (
          <NumberField
            id="uploads-ocr-min-figure"
            label={t(
              'admin.chatHistory.uploads.ocr.minFigurePercent',
              'Smart: least picture or drawing share of a page (%)'
            )}
            help={t(
              'admin.chatHistory.uploads.ocr.minFigurePercentHelp',
              'A page with text is read when pictures, charts, diagrams or tables cover at least this much of it. A logo or a line covers a few percent; a chart over half the page about 30 to 50.'
            )}
            min={1}
            max={100}
            value={ocr.minFigurePercent ?? 20}
            onChange={value => onOcrChange('minFigurePercent', Math.min(100, Math.max(1, value)))}
          />
        )}
      </div>
      <CheckboxField
        id="uploads-recognize-text"
        label={t(
          'admin.chatHistory.uploads.ocr.recognizeText',
          'Read images and scanned PDFs in chats as text'
        )}
        help={
          ready
            ? t(
                'admin.chatHistory.uploads.ocr.recognizeTextHelp',
                'An image or a scanned PDF attached to a chat is then stored with its recognized text instead of being sent to the chat model as pictures, so models without vision can use it too. Not where only the text extracted in the browser is kept. An app can override this.'
              )
            : t(
                'admin.chatHistory.uploads.ocr.recognizeTextNoModel',
                'Choose a text recognition model or a ready OCR integration first.'
              )
        }
        checked={recognizeText}
        disabled={!ready}
        onChange={onRecognizeTextChange}
      />
    </div>
  );
}

function AdminChatHistoryPage() {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState(null);
  const [overview, setOverview] = useState(null);
  const [settings, setSettings] = useState(null);
  const [dirty, setDirty] = useState(false);
  // The settings as last loaded (or reloaded after a save); null until they
  // loaded, so a page that failed to load never counts as holding unsaved edits.
  const [savedSettings, setSavedSettings] = useState(null);
  const { blocker, isDirty } = useUnsavedChanges(savedSettings, settings);
  // The last save failed. Whether the server stored the settings is then unknown (a response
  // can be lost after the write), so the bar stays until a save succeeds or the edits are
  // discarded, even if the fields were put back to what was loaded.
  const [saveFailed, setSaveFailed] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [shares, setShares] = useState({ items: [], truncated: false });
  // Text models an admin can pick as the chat title model. From the admin model
  // list: the public one is filtered by the admin's own model permissions.
  const [titleModels, setTitleModels] = useState([]);

  const loadShares = useCallback(async () => {
    try {
      const response = await makeAdminApiCall('/admin/chat-history/shares');
      setShares({
        items: response.data?.items || [],
        truncated: response.data?.truncated === true
      });
    } catch {
      // The overview still renders; the list just stays empty.
      setShares({ items: [], truncated: false });
    }
  }, []);

  const loadOverview = useCallback(
    async ({ keepSettings = false } = {}) => {
      try {
        setRefreshing(true);
        const response = await makeAdminApiCall('/admin/chat-history');
        setOverview(response.data);
        if (!keepSettings) {
          setSettings(response.data.settings);
          setSavedSettings(response.data.settings);
          setDirty(false);
        }
      } catch (error) {
        setMessage({
          type: 'error',
          text: errorText(
            error,
            t('admin.chatHistory.loadError', 'Failed to load chat history overview')
          )
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t]
  );

  useEffect(() => {
    loadOverview();
    loadShares();
  }, [loadOverview, loadShares]);

  useEffect(() => {
    let active = true;
    makeAdminApiCall('/admin/models')
      .then(response => {
        if (!active) return;
        const all = Array.isArray(response?.data?.items) ? response.data.items : [];
        setTitleModels(
          all.filter(
            m =>
              m.enabled !== false &&
              !m.supportsImageGeneration &&
              (m.modelType || 'chat') === 'chat'
          )
        );
      })
      .catch(err => console.error('Failed to load models for chat titles:', err));
    return () => {
      active = false;
    };
  }, []);

  const updateSetting = (block, key, value) => {
    setSettings(prev => ({ ...prev, [block]: { ...prev[block], [key]: value } }));
    setDirty(true);
  };

  const updateUploadQuota = (key, value) => {
    setSettings(prev => ({
      ...prev,
      uploads: { ...prev.uploads, quotas: { ...prev.uploads.quotas, [key]: value } }
    }));
    setDirty(true);
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setSaveFailed(false);
      setMessage(null);
      const response = await makeAdminApiCall('/admin/chat-history/settings', {
        method: 'PUT',
        body: {
          chats: settings.chats,
          titles: settings.titles,
          compaction: settings.compaction,
          evidence: settings.evidence,
          runLog: settings.runLog,
          sharing: settings.sharing,
          uploads: settings.uploads,
          // Text recognition at upload (#3986); absent on a server without it
          ...(settings.ocr ? { ocr: settings.ocr } : {})
        }
      });
      setMessage({
        type: 'success',
        text: response.data?.restartRequired
          ? t(
              'admin.chatHistory.saveSuccessRestart',
              'Settings saved. The ledger flush interval takes effect after a server restart.'
            )
          : t('admin.chatHistory.saveSuccess', 'Settings saved and applied.')
      });
      await loadOverview();
    } catch (error) {
      setSaveFailed(true);
      setMessage({
        type: 'error',
        text: errorText(error, t('admin.chatHistory.saveError', 'Failed to save settings'))
      });
    } finally {
      setSaving(false);
    }
  };

  // Back to the settings as last loaded or saved; the message of a refused save goes too.
  const handleDiscard = () => {
    setSettings(savedSettings);
    setDirty(false);
    setSaveFailed(false);
    setMessage(null);
  };

  const runRetention = async target => {
    setConfirmDialog(null);
    try {
      setRunning(true);
      setMessage(null);
      const response = await makeAdminApiCall('/admin/chat-history/retention/_run', {
        method: 'POST',
        body: { target }
      });
      const { chats, ledger } = response.data || {};
      const parts = [];
      if (chats) {
        parts.push(
          chats.ran
            ? t('admin.chatHistory.retention.chatsRemoved', {
                count: chats.removed,
                defaultValue: '{{count}} chat(s) removed'
              })
            : t(
                'admin.chatHistory.retention.chatsSkipped',
                'Chats not swept: chat storage is not available'
              )
        );
      }
      if (ledger) {
        parts.push(
          ledger.ran
            ? t('admin.chatHistory.retention.runsRemoved', {
                count: ledger.removed,
                defaultValue: '{{count}} ledger run(s) removed'
              })
            : t(
                'admin.chatHistory.retention.runsSkipped',
                'Ledger not swept: ledger cleanup is disabled'
              )
        );
      }
      setMessage({ type: 'success', text: parts.join(' · ') });
      await loadOverview({ keepSettings: dirty });
    } catch (error) {
      setMessage({
        type: 'error',
        text: errorText(error, t('admin.chatHistory.retention.error', 'Failed to run retention'))
      });
    } finally {
      setRunning(false);
    }
  };

  const revokeShare = async shareId => {
    setConfirmDialog(null);
    try {
      setMessage(null);
      await makeAdminApiCall(`/admin/chat-history/shares/${encodeURIComponent(shareId)}`, {
        method: 'DELETE'
      });
      setMessage({
        type: 'success',
        text: t('admin.chatHistory.shares.revoked', 'Share revoked. The link no longer opens.')
      });
      await Promise.all([loadShares(), loadOverview({ keepSettings: dirty })]);
    } catch (error) {
      setMessage({
        type: 'error',
        text: errorText(error, t('admin.chatHistory.shares.revokeFailed', 'Failed to revoke share'))
      });
    }
  };

  const confirmRevoke = share => {
    setConfirmDialog({
      title: t('admin.chatHistory.shares.revokeTitle', 'Revoke this share?'),
      message: t('admin.chatHistory.shares.revokeMessage', {
        title: share.title || share.chatId,
        defaultValue:
          'The link to "{{title}}" stops working immediately for everyone who has it. The chat itself is not changed.'
      }),
      confirmLabel: t('admin.chatHistory.shares.revoke', 'Revoke'),
      onConfirm: () => revokeShare(share.id)
    });
  };

  const confirmRetention = target => {
    setConfirmDialog({
      target,
      title: t('admin.chatHistory.retention.confirmTitle', 'Run retention now?'),
      message: t(
        'admin.chatHistory.retention.confirmMessage',
        'Everything past the saved retention rules is deleted permanently — chats with their transcripts and ledger runs. Unsaved changes on this page are not used.'
      )
    });
  };

  if (loading || !overview || !settings) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 p-6">
        <div className="max-w-6xl mx-auto">
          <div className={cardClass}>
            {message ? (
              <p className="text-sm text-red-600 dark:text-red-400">{message.text}</p>
            ) : (
              <p className="text-gray-600 dark:text-gray-400">
                {t('common.loading', 'Loading...')}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const { status, stats } = overview;
  const chatStats = stats?.chats || {};
  const ledgerStats = stats?.ledger || {};
  const shareStats = stats?.shares || {};
  const retention = chatStats.retention || {};
  // `default` and `full` both record the plain user id; only `pseudonymized`
  // records a different one, which is what chat history is listed by.
  const savedIdentity = overview.settings?.runLog?.identityMode;
  const identityOwnerChange =
    savedIdentity !== settings.runLog.identityMode &&
    (savedIdentity === 'pseudonymized' || settings.runLog.identityMode === 'pseudonymized');
  const featuresLink = (
    <Link
      to="/admin/features"
      className="text-sm text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
    >
      {t('admin.chatHistory.status.openFeatures', 'Open Features')}
    </Link>
  );

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className={cardClass}>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start">
              <Icon name="chat-bubble-left-right" className="w-8 h-8 mr-3 text-blue-500 shrink-0" />
              <div>
                <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                  {t('admin.chatHistory.title', 'Chat History')}
                </h1>
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                  {t(
                    'admin.chatHistory.description',
                    'Configure how long stored chats and the run ledger are kept, and review what is stored.'
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => loadOverview({ keepSettings: dirty })}
              disabled={refreshing}
              className="inline-flex items-center px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-md text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              <Icon
                name="arrow-path"
                className={`w-4 h-4 mr-1 ${refreshing ? 'animate-spin' : ''}`}
              />
              {t('admin.chatHistory.refresh', 'Refresh')}
            </button>
          </div>
        </div>

        {message && (
          <div
            role="status"
            className={`p-4 rounded-lg ${
              message.type === 'success'
                ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300'
                : 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'
            }`}
          >
            <div className="flex items-start">
              <Icon
                name={message.type === 'success' ? 'check-circle' : 'x-circle'}
                className="w-5 h-5 mr-2 shrink-0"
              />
              <p className="text-sm">{message.text}</p>
            </div>
          </div>
        )}

        {/* Status */}
        <div className={cardClass}>
          <h2 className={headingClass}>
            <Icon name="signal" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.status.title', 'Status')}
          </h2>
          <div
            className={`mb-4 p-3 rounded-md text-sm ${
              status.chatPersistenceActive
                ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300'
                : 'bg-yellow-50 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-200'
            }`}
          >
            {status.chatPersistenceActive
              ? t(
                  'admin.chatHistory.status.active',
                  'Chats are kept in a history that signed-in users can reopen.'
                )
              : t(
                  'admin.chatHistory.status.inactive',
                  'The chat history is off: every chat is stored as a temporary chat and deleted after the temporary retention period. Every check below must pass to keep a history.'
                )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div>
              <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('admin.chatHistory.status.chatsHeading', 'Chat history')}
              </h3>
              <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                <GateRow
                  ok={status.featureChatPersistence}
                  label={t('admin.chatHistory.status.feature', 'Chat History feature')}
                  detail={t(
                    'admin.chatHistory.status.featureHelp',
                    'Turned on in Admin → Features.'
                  )}
                  action={featuresLink}
                />
                <GateRow
                  ok={status.chatsEnabled}
                  label={t('admin.chatHistory.status.chatsEnabled', 'History enabled')}
                  detail={t(
                    'admin.chatHistory.status.chatsEnabledHelp',
                    'The "Keep chats in a history" setting below.'
                  )}
                />
                <GateRow
                  ok={status.storageReady}
                  label={t('admin.chatHistory.status.storage', 'Storage provider ready')}
                  detail={status.storageProvider}
                />
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('admin.chatHistory.status.ledgerHeading', 'Run ledger')}
              </h3>
              <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                <GateRow
                  ok={status.ledgerActive}
                  label={t('admin.chatHistory.status.ledgerActive', 'Ledger recording')}
                  detail={
                    status.ledgerForcedByChats
                      ? t(
                          'admin.chatHistory.status.ledgerForced',
                          'On because stored chats need it, even though the Run Ledger feature or setting is off.'
                        )
                      : null
                  }
                />
                <GateRow
                  ok={status.featureRunLog}
                  label={t('admin.chatHistory.status.ledgerFeature', 'Run Ledger feature')}
                  action={featuresLink}
                />
                <GateRow
                  ok={status.runLogEnabled}
                  label={t('admin.chatHistory.status.ledgerEnabled', 'Ledger enabled')}
                  detail={t(
                    'admin.chatHistory.status.ledgerEnabledHelp',
                    'The "Record the run ledger" setting below.'
                  )}
                />
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                {t('admin.chatHistory.status.sharingHeading', 'Chat sharing')}
              </h3>
              <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                <GateRow
                  ok={status.chatSharingActive}
                  label={t('admin.chatHistory.status.sharingActive', 'Links can be created')}
                  detail={t(
                    'admin.chatHistory.status.sharingActiveHelp',
                    'Needs the chat history, the feature and the switch below.'
                  )}
                />
                <GateRow
                  ok={status.featureChatSharing}
                  label={t('admin.chatHistory.status.sharingFeature', 'Chat Sharing feature')}
                  action={featuresLink}
                />
                <GateRow
                  ok={status.sharingEnabled}
                  label={t('admin.chatHistory.status.sharingEnabled', 'Sharing enabled')}
                  detail={t(
                    'admin.chatHistory.status.sharingEnabledHelp',
                    'The "Allow sharing chats" setting below.'
                  )}
                />
              </ul>
            </div>
          </div>
        </div>

        {/* Statistics */}
        <div className={cardClass}>
          <h2 className={headingClass}>
            <Icon name="chart-bar" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.stats.title', 'Stored chats')}
          </h2>
          {!chatStats.available ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t(
                'admin.chatHistory.stats.unavailable',
                'The storage provider is not available, so stored chats cannot be counted.'
              )}
            </p>
          ) : (
            <div className="space-y-6">
              {chatStats.truncated && (
                <p className="text-sm text-yellow-700 dark:text-yellow-300">
                  {t('admin.chatHistory.stats.truncated', {
                    count: chatStats.scanned,
                    defaultValue:
                      'Only the first {{count}} chats were counted; the numbers below are incomplete.'
                  })}
                </p>
              )}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatTile
                  label={t('admin.chatHistory.stats.chats', 'Chats')}
                  value={formatNumber(chatStats.totalChats)}
                />
                <StatTile
                  label={t('admin.chatHistory.stats.temporary', 'Temporary chats')}
                  value={formatNumber(chatStats.temporaryChats ?? 0)}
                />
                <StatTile
                  label={t('admin.chatHistory.stats.messages', 'Messages')}
                  value={formatNumber(chatStats.totalMessages)}
                />
                <StatTile
                  label={t('admin.chatHistory.stats.users', 'Users with chats')}
                  value={formatNumber(chatStats.totalUsers)}
                />
                <StatTile
                  label={t('admin.chatHistory.stats.active', 'Active (24h / 7d)')}
                  value={`${formatNumber(chatStats.activeLast24h)} / ${formatNumber(chatStats.activeLast7d)}`}
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <CountList
                  title={t('admin.chatHistory.stats.byStatus', 'By status')}
                  counts={chatStats.byStatus}
                />
                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    {t('admin.chatHistory.stats.activity', 'Activity')}
                  </h3>
                  <dl className="text-sm space-y-1 text-gray-700 dark:text-gray-300">
                    <div className="flex justify-between gap-2">
                      <dt>{t('admin.chatHistory.stats.oldest', 'Oldest activity')}</dt>
                      <dd>{formatDate(chatStats.oldestActivityAt)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt>{t('admin.chatHistory.stats.newest', 'Latest activity')}</dt>
                      <dd>{formatDate(chatStats.newestActivityAt)}</dd>
                    </div>
                  </dl>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    {t('admin.chatHistory.stats.nextSweep', 'Next retention sweep')}
                  </h3>
                  <dl className="text-sm space-y-1 text-gray-700 dark:text-gray-300">
                    <div className="flex justify-between gap-2">
                      <dt>{t('admin.chatHistory.stats.expiring', 'Expired by age')}</dt>
                      <dd>{formatNumber(retention.expiringByAge)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt>{t('admin.chatHistory.stats.overQuota', 'Over the per-user limit')}</dt>
                      <dd>
                        {formatNumber(retention.chatsOverQuota)}
                        {retention.usersOverQuota > 0 &&
                          ` (${t('admin.chatHistory.stats.usersCount', {
                            count: retention.usersOverQuota,
                            defaultValue: '{{count}} user(s)'
                          })})`}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt>{t('admin.chatHistory.stats.atCap', 'At the message limit')}</dt>
                      <dd>{formatNumber(retention.chatsAtMessageCap)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt>{t('admin.chatHistory.stats.nearCap', 'Near the message limit')}</dt>
                      <dd>{formatNumber(retention.chatsNearMessageCap)}</dd>
                    </div>
                  </dl>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <TopTable
                  t={t}
                  title={t('admin.chatHistory.stats.topApps', 'Top apps')}
                  rows={chatStats.topApps}
                  keyName="appId"
                  keyLabel={t('admin.chatHistory.stats.app', 'App')}
                />
                <TopTable
                  t={t}
                  title={t('admin.chatHistory.stats.topUsers', 'Top users')}
                  rows={chatStats.topUsers}
                  keyName="ownerId"
                  keyLabel={t('admin.chatHistory.stats.user', 'User')}
                />
              </div>
            </div>
          )}

          <h2 className={`${headingClass} mt-8`}>
            <Icon name="database" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.stats.ledgerTitle', 'Run ledger')}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
            <StatTile
              label={t('admin.chatHistory.stats.runs', 'Recorded runs')}
              value={formatNumber(ledgerStats.totalExecutions)}
            />
            <StatTile
              label={t('admin.chatHistory.stats.ledgerUsers', 'Users')}
              value={formatNumber(ledgerStats.totalUsers)}
            />
            <CountList
              title={t('admin.chatHistory.stats.byKind', 'By kind')}
              counts={ledgerStats.byKind}
            />
            <CountList
              title={t('admin.chatHistory.stats.byStatus', 'By status')}
              counts={ledgerStats.byStatus}
            />
          </div>

          <h2 className={`${headingClass} mt-8`}>
            <Icon name="link" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.shares.title', 'Shared chats')}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
            <StatTile
              label={t('admin.chatHistory.shares.total', 'Shares')}
              value={formatNumber(shareStats.total)}
              hint={
                shareStats.truncated
                  ? t('admin.chatHistory.shares.truncated', 'Counted up to the scan limit')
                  : undefined
              }
            />
            <StatTile
              label={t('admin.chatHistory.shares.active', 'Active links')}
              value={formatNumber(shareStats.byState?.active)}
            />
            <StatTile
              label={t('admin.chatHistory.shares.views', 'Link opens')}
              value={formatNumber(shareStats.views)}
            />
            <CountList
              title={t('admin.chatHistory.shares.byMode', 'Active by audience')}
              counts={shareStats.activeByMode}
            />
          </div>
          <div className="mt-6">
            <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('admin.chatHistory.shares.listTitle', 'Recent shares')}
            </h3>
            {shares.items.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('admin.chatHistory.shares.empty', 'No chat has been shared yet.')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">
                      <th className="py-2 pr-4">{t('admin.chatHistory.shares.chat', 'Chat')}</th>
                      <th className="py-2 pr-4">{t('admin.chatHistory.shares.owner', 'Owner')}</th>
                      <th className="py-2 pr-4">
                        {t('admin.chatHistory.shares.audience', 'Audience')}
                      </th>
                      <th className="py-2 pr-4">
                        {t('admin.chatHistory.shares.stateLabel', 'State')}
                      </th>
                      <th className="py-2 pr-4">
                        {t('admin.chatHistory.shares.viewsLabel', 'Views')}
                      </th>
                      <th className="py-2 pr-4">
                        {t('admin.chatHistory.shares.created', 'Created')}
                      </th>
                      <th className="py-2 pr-4">
                        {t('admin.chatHistory.shares.expires', 'Expires')}
                      </th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-700 text-gray-700 dark:text-gray-200">
                    {shares.items.map(share => (
                      <tr key={share.id}>
                        <td className="py-2 pr-4 max-w-xs">
                          <span className="block truncate" title={share.chatId}>
                            {share.title || share.chatId}
                          </span>
                          {share.target === 'artifact' && (
                            <span className="block text-xs text-gray-500 dark:text-gray-400">
                              {t('admin.chatHistory.shares.target.artifact', 'Single file')}
                              {share.embeddable &&
                                ` · ${t('admin.chatHistory.shares.embeddable', 'embeddable')}`}
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-4">
                          <span className="block truncate max-w-40" title={share.ownerId}>
                            {share.ownerName || share.ownerId}
                          </span>
                        </td>
                        <td className="py-2 pr-4 whitespace-nowrap">
                          {shareModeLabel(share.mode, t)}
                          {share.mode === 'users' &&
                            share.recipientCount > 0 &&
                            ` (${share.recipientCount})`}
                        </td>
                        <td className="py-2 pr-4">
                          <ShareStateBadge state={share.state} t={t} />
                        </td>
                        <td className="py-2 pr-4 whitespace-nowrap">
                          {formatNumber(share.viewCount)}
                          {share.maxViews ? ` / ${formatNumber(share.maxViews)}` : ''}
                        </td>
                        <td className="py-2 pr-4 whitespace-nowrap">
                          {formatDate(share.createdAt)}
                        </td>
                        <td className="py-2 pr-4 whitespace-nowrap">
                          {share.expiresAt ? formatDate(share.expiresAt) : '—'}
                        </td>
                        <td className="py-2 text-right">
                          {share.state === 'active' && (
                            <button
                              type="button"
                              onClick={() => confirmRevoke(share)}
                              className="text-xs text-red-600 dark:text-red-400 hover:underline"
                            >
                              {t('admin.chatHistory.shares.revoke', 'Revoke')}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {shares.truncated && (
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
                    {t(
                      'admin.chatHistory.shares.listTruncated',
                      'Only the newest shares are listed.'
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Chat history settings */}
        <div className={cardClass}>
          <h2 className={headingClass}>
            <Icon name="chat-bubble-left-right" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.chats.title', 'Chat history')}
          </h2>
          <div className="space-y-4">
            <CheckboxField
              id="chats-enabled"
              label={t('admin.chatHistory.chats.enabled', 'Keep chats in a history')}
              help={t(
                'admin.chatHistory.chats.enabledHelp',
                'Master switch for the chat history. Also requires the Chat History feature. Every chat is stored either way; turning this off makes each new chat temporary, hides the history from users and pauses the history retention rules. Chats already kept stay on disk.'
              )}
              checked={settings.chats.enabled}
              onChange={value => updateSetting('chats', 'enabled', value)}
            />
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              <NumberField
                id="chats-retention"
                label={t('admin.chatHistory.chats.retentionDays', 'Retention (days)')}
                help={t(
                  'admin.chatHistory.chats.retentionDaysHelp',
                  'Chats with no activity for this many days are deleted by the daily sweep. 0 keeps chats forever.'
                )}
                value={settings.chats.retentionDays}
                onChange={value => updateSetting('chats', 'retentionDays', value)}
              />
              <NumberField
                id="chats-temporary-retention"
                label={t(
                  'admin.chatHistory.chats.temporaryRetentionHours',
                  'Temporary chats (hours)'
                )}
                help={t(
                  'admin.chatHistory.chats.temporaryRetentionHoursHelp',
                  "Temporary chats — incognito chats, anonymous visitors' chats, and every chat while the history is off — are deleted this many hours after their last activity, checked hourly. At least 1, at most 720 (30 days)."
                )}
                value={settings.chats.temporaryRetentionHours}
                min={1}
                max={720}
                onChange={value => updateSetting('chats', 'temporaryRetentionHours', value)}
              />
              <NumberField
                id="chats-max-per-user"
                label={t('admin.chatHistory.chats.maxChatsPerUser', 'Chats per user')}
                help={t(
                  'admin.chatHistory.chats.maxChatsPerUserHelp',
                  'Each user keeps this many most recent chats; older ones are deleted by the daily sweep. 0 removes the limit.'
                )}
                value={settings.chats.maxChatsPerUser}
                onChange={value => updateSetting('chats', 'maxChatsPerUser', value)}
              />
              <NumberField
                id="chats-max-messages"
                label={t('admin.chatHistory.chats.maxMessagesPerChat', 'Messages per chat')}
                help={t(
                  'admin.chatHistory.chats.maxMessagesPerChatHelp',
                  'Oldest messages are dropped once a chat grows past this. Applied on every write, without a restart. 0 removes the limit.'
                )}
                value={settings.chats.maxMessagesPerChat}
                onChange={value => updateSetting('chats', 'maxMessagesPerChat', value)}
              />
            </div>
          </div>
        </div>

        {/* Uploaded files of chats and scheduled tasks */}
        <div className={cardClass} data-testid="uploads-settings">
          <h2 className={headingClass}>
            <Icon name="paper-clip" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.uploads.title', 'Uploaded files')}
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            {t(
              'admin.chatHistory.uploads.description',
              'Files users attach to chats and to scheduled tasks. The text the assistant reads is kept with the chat so follow-up questions, reloads and other devices keep working.'
            )}
          </p>
          <div className="space-y-4">
            <CheckboxField
              id="uploads-enabled"
              label={t('admin.chatHistory.uploads.enabled', 'Store uploaded files on the server')}
              help={t(
                'admin.chatHistory.uploads.enabledHelp',
                'Turning it off stops uploads to the file store; attachments are then only sent with the message.'
              )}
              checked={settings.uploads.enabled}
              onChange={value => updateSetting('uploads', 'enabled', value)}
            />
            <div>
              <label
                htmlFor="uploads-storage-mode"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                {t('admin.chatHistory.uploads.storageMode', 'What the server keeps')}
              </label>
              <select
                id="uploads-storage-mode"
                value={settings.uploads.storageMode}
                onChange={e => updateSetting('uploads', 'storageMode', e.target.value)}
                className={inputClass}
              >
                <option value="original_and_text">
                  {t(
                    'admin.chatHistory.uploads.mode.originalAndText',
                    'The file and its text (originals can be downloaded, shared and used as templates)'
                  )}
                </option>
                <option value="server_text_only">
                  {t(
                    'admin.chatHistory.uploads.mode.serverTextOnly',
                    'Only the text (the server extracts it and discards the file)'
                  )}
                </option>
                <option value="client_text_only">
                  {t(
                    'admin.chatHistory.uploads.mode.clientTextOnly',
                    'Only the text, extracted in the browser (files never leave the device)'
                  )}
                </option>
              </select>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {t(
                  'admin.chatHistory.uploads.storageModeHelp',
                  'Also applies to files uploaded to projects. An app can override this for its chats, not for projects. Word, PowerPoint, Excel and PDF files can only be used as templates or filled in while the original is kept.'
                )}
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <NumberField
                id="uploads-original-retention"
                label={t(
                  'admin.chatHistory.uploads.originalRetentionDays',
                  'Keep original files (days)'
                )}
                help={t(
                  'admin.chatHistory.uploads.originalRetentionDaysHelp',
                  'After this many days only the text of a chat file stays, until the chat itself is deleted. Files attached to scheduled tasks are kept as long as the task exists. 0 keeps originals as long as the chat.'
                )}
                value={settings.uploads.originalRetentionDays}
                onChange={value => updateSetting('uploads', 'originalRetentionDays', value)}
              />
              <CheckboxField
                id="uploads-evict"
                label={t(
                  'admin.chatHistory.uploads.evict',
                  'Make room by removing the oldest originals'
                )}
                help={t(
                  'admin.chatHistory.uploads.evictHelp',
                  'When a user or the server reaches its limit, the oldest chat originals are removed first (their text stays) before an upload is refused.'
                )}
                checked={settings.uploads.evictOldestOriginalsOnQuota}
                onChange={value => updateSetting('uploads', 'evictOldestOriginalsOnQuota', value)}
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <SizeField
                id="uploads-max-file"
                label={t('admin.chatHistory.uploads.maxFileBytes', 'Largest file')}
                help={t(
                  'admin.chatHistory.uploads.maxFileBytesHelp',
                  'A larger upload is refused. 0 removes the limit.'
                )}
                bytes={settings.uploads.quotas.maxFileBytes}
                onChange={value => updateUploadQuota('maxFileBytes', value)}
              />
              <SizeField
                id="uploads-max-chat"
                label={t('admin.chatHistory.uploads.maxChatBytes', 'Per chat or task')}
                help={t(
                  'admin.chatHistory.uploads.maxChatBytesHelp',
                  'All files of one chat or one scheduled task together. 0 removes the limit.'
                )}
                bytes={settings.uploads.quotas.maxChatBytes}
                onChange={value => updateUploadQuota('maxChatBytes', value)}
              />
              <NumberField
                id="uploads-max-chat-files"
                label={t('admin.chatHistory.uploads.maxChatFiles', 'Files per chat or task')}
                help={t(
                  'admin.chatHistory.uploads.maxChatFilesHelp',
                  'The most files one chat or task may hold. 0 removes the limit.'
                )}
                value={settings.uploads.quotas.maxChatFiles}
                onChange={value => updateUploadQuota('maxChatFiles', value)}
              />
              <SizeField
                id="uploads-max-user"
                label={t('admin.chatHistory.uploads.maxUserBytes', 'Per user')}
                help={t(
                  'admin.chatHistory.uploads.maxUserBytesHelp',
                  'Everything one user has in chats and tasks. 0 removes the limit.'
                )}
                unit={MB}
                bytes={settings.uploads.quotas.maxUserBytes}
                onChange={value => updateUploadQuota('maxUserBytes', value)}
              />
              <SizeField
                id="uploads-max-server"
                label={t('admin.chatHistory.uploads.maxServerBytes', 'Whole server')}
                help={t(
                  'admin.chatHistory.uploads.maxServerBytesHelp',
                  'All uploaded files of all users together. 0 removes the limit.'
                )}
                unit={GB}
                unitLabel="GB"
                bytes={settings.uploads.quotas.maxServerBytes}
                onChange={value => updateUploadQuota('maxServerBytes', value)}
              />
              <NumberField
                id="uploads-max-api-files"
                label={t('admin.chatHistory.uploads.maxApiFiles', 'Inference API: files per user')}
                help={t(
                  'admin.chatHistory.uploads.maxApiFilesHelp',
                  'The most files one user may keep through the Inference API (/v1/files). 0 removes the limit.'
                )}
                value={settings.uploads.quotas.maxApiFiles}
                onChange={value => updateUploadQuota('maxApiFiles', value)}
              />
              <SizeField
                id="uploads-max-api"
                label={t('admin.chatHistory.uploads.maxApiBytes', 'Inference API: size per user')}
                help={t(
                  'admin.chatHistory.uploads.maxApiBytesHelp',
                  'All files one user keeps through the Inference API together. 0 removes the limit.'
                )}
                unit={MB}
                bytes={settings.uploads.quotas.maxApiBytes}
                onChange={value => updateUploadQuota('maxApiBytes', value)}
              />
            </div>
            {settings.ocr && (
              <TextRecognitionSettings
                ocr={settings.ocr}
                recognizeText={settings.uploads.recognizeText === true}
                models={overview?.ocrModels || []}
                engines={overview?.ocrEngines || []}
                language={i18n.language}
                onOcrChange={(key, value) => updateSetting('ocr', key, value)}
                onRecognizeTextChange={value => updateSetting('uploads', 'recognizeText', value)}
                t={t}
              />
            )}
          </div>
        </div>

        {/* Chat titles settings */}
        <div className={cardClass}>
          <h2 className={headingClass}>
            <Icon name="edit" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.titles.title', 'Chat titles')}
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            {t(
              'admin.chatHistory.titles.description',
              'A chat is first named after its first message. With this on, a short model call after the first answer replaces that with a headline. A title a user set is never replaced.'
            )}
          </p>
          <div className="space-y-4">
            <CheckboxField
              id="titles-enabled"
              label={t('admin.chatHistory.titles.enabled', 'Generate chat titles')}
              help={t(
                'admin.chatHistory.titles.enabledHelp',
                'Sends the first message and the first answer of every chat (cut to about 600 characters each) to the title model below. Off by default.'
              )}
              checked={settings.titles.enabled}
              onChange={value => updateSetting('titles', 'enabled', value)}
            />
            <div>
              <label
                htmlFor="titles-model-id"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                {t('admin.chatHistory.titles.modelId', 'Title model')}
              </label>
              <select
                id="titles-model-id"
                value={settings.titles.modelId}
                onChange={e => updateSetting('titles', 'modelId', e.target.value)}
                className={inputClass}
                disabled={!settings.titles.enabled}
              >
                <option value="">
                  {t('admin.chatHistory.titles.modelChat', "The chat's own model")}
                </option>
                {titleModels.map(model => (
                  <option key={model.id} value={model.id}>
                    {getLocalizedContent(model.name, i18n.language) || model.id}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t(
                  'admin.chatHistory.titles.modelIdHelp',
                  "A small, cheap model is enough. It is used only for users whose groups may use it; for everyone else the chat's own model writes the title. No other model is ever used."
                )}
              </p>
            </div>
          </div>
        </div>

        {/* Compaction model (#3819) */}
        {settings.compaction && (
          <div className={cardClass}>
            <h2 className={headingClass}>
              <Icon name="archive-box" className="w-5 h-5 mr-2 text-blue-500" />
              {t('admin.chatHistory.compaction.title', 'Long research turns')}
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              {t(
                'admin.chatHistory.compaction.description',
                "When a turn with many tool calls fills half the model's context, older results are condensed into notes: their facts with sources, and the calls that ran. The model can read a condensed result in full again."
              )}
            </p>
            <div>
              <label
                htmlFor="compaction-model-id"
                className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
              >
                {t('admin.chatHistory.compaction.modelId', 'Model that writes the notes')}
              </label>
              <select
                id="compaction-model-id"
                value={settings.compaction.modelId}
                onChange={e => updateSetting('compaction', 'modelId', e.target.value)}
                className={inputClass}
              >
                <option value="">
                  {t('admin.chatHistory.compaction.modelChat', "The chat's own model")}
                </option>
                {titleModels.map(model => (
                  <option key={model.id} value={model.id}>
                    {getLocalizedContent(model.name, i18n.language) || model.id}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t(
                  'admin.chatHistory.compaction.modelIdHelp',
                  "A fast model with a large context window keeps long turns quick. It reads the tool results of the chat, so pick one approved for that data. It is used only for users whose groups may use it; for everyone else the chat's own model writes the notes. Its tokens count toward the user's usage."
                )}
              </p>
            </div>
          </div>
        )}

        {/* Evidence record settings */}
        {settings.evidence && (
          <div className={cardClass}>
            <h2 className={headingClass}>
              <Icon name="shield-check" className="w-5 h-5 mr-2 text-blue-500" />
              {t('admin.chatHistory.evidence.title', 'Evidence record')}
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              {t(
                'admin.chatHistory.evidence.description',
                'For every stored answer, a record of what went in and what came out: the system prompt, the messages and tool definitions of every model call, every tool call with its arguments and result, and the model settings. It lives and is deleted with the chat. The owner and admins can read it; a shared chat does not share it.'
              )}
            </p>
            <CheckboxField
              id="evidence-enabled"
              label={t('admin.chatHistory.evidence.enabled', 'Keep an evidence record')}
              help={t(
                'admin.chatHistory.evidence.enabledHelp',
                'Off stops new records; records already stored stay until their chat is deleted or retention removes them. Records are built from the run ledger, which stored chats keep on. The ledger deletes the events of a finished chat or API run 15 minutes after it ended whether this is on or not, so with it off nothing of what went into an answer is kept. Turning it on applies to answers stored from then on.'
              )}
              checked={settings.evidence.enabled}
              onChange={value => updateSetting('evidence', 'enabled', value)}
            />
          </div>
        )}

        {/* Chat sharing settings */}
        <div className={cardClass}>
          <h2 className={headingClass}>
            <Icon name="link" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.sharing.title', 'Chat sharing')}
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            {t(
              'admin.chatHistory.sharing.description',
              'Read-only links onto stored chats. Also requires the Chat Sharing feature. A link is a copy of the chat as it was when it was shared; the owner decides whether the files uploaded to it are shared too (by default they are not).'
            )}
          </p>
          <div className="space-y-4">
            <CheckboxField
              id="sharing-enabled"
              label={t('admin.chatHistory.sharing.enabled', 'Allow sharing chats')}
              help={t(
                'admin.chatHistory.sharing.enabledHelp',
                'Turning it off stops new links and closes existing ones until it is turned on again.'
              )}
              checked={settings.sharing.enabled}
              onChange={value => updateSetting('sharing', 'enabled', value)}
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <CheckboxField
                id="sharing-allow-users"
                label={t('admin.chatHistory.sharing.allowUsers', 'Links for specific users')}
                help={t(
                  'admin.chatHistory.sharing.allowUsersHelp',
                  'The owner picks recipients from the user database; they sign in to open the link.'
                )}
                checked={settings.sharing.allowUsers}
                onChange={value => updateSetting('sharing', 'allowUsers', value)}
              />
              <CheckboxField
                id="sharing-allow-authenticated"
                label={t(
                  'admin.chatHistory.sharing.allowAuthenticated',
                  'Links for anyone signed in'
                )}
                help={t(
                  'admin.chatHistory.sharing.allowAuthenticatedHelp',
                  'Anyone with an account here who has the link.'
                )}
                checked={settings.sharing.allowAuthenticated}
                onChange={value => updateSetting('sharing', 'allowAuthenticated', value)}
              />
              <CheckboxField
                id="sharing-allow-public"
                label={t('admin.chatHistory.sharing.allowPublic', 'Public links (no sign-in)')}
                help={t(
                  'admin.chatHistory.sharing.allowPublicHelp',
                  'Anyone on the internet who has the link, without signing in. Owners see a warning before they create one.'
                )}
                checked={settings.sharing.allowPublic}
                onChange={value => updateSetting('sharing', 'allowPublic', value)}
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <NumberField
                id="sharing-default-expiry"
                label={t('admin.chatHistory.sharing.defaultExpiryDays', 'Default expiry (days)')}
                help={t(
                  'admin.chatHistory.sharing.defaultExpiryDaysHelp',
                  'Expiry a new link gets when its owner picks none. 0 means links do not expire by default.'
                )}
                value={settings.sharing.defaultExpiryDays}
                onChange={value => updateSetting('sharing', 'defaultExpiryDays', value)}
              />
              <NumberField
                id="sharing-max-expiry"
                label={t('admin.chatHistory.sharing.maxExpiryDays', 'Longest expiry (days)')}
                help={t(
                  'admin.chatHistory.sharing.maxExpiryDaysHelp',
                  'Owners cannot pick a later expiry, and "never" is no longer offered. 0 removes the limit.'
                )}
                value={settings.sharing.maxExpiryDays}
                onChange={value => updateSetting('sharing', 'maxExpiryDays', value)}
              />
              <NumberField
                id="sharing-max-views"
                label={t('admin.chatHistory.sharing.maxViewsCap', 'Most views per link')}
                help={t(
                  'admin.chatHistory.sharing.maxViewsCapHelp',
                  'Owners cannot allow more opens than this, and "unlimited" is no longer offered. 0 removes the limit.'
                )}
                value={settings.sharing.maxViewsCap}
                onChange={value => updateSetting('sharing', 'maxViewsCap', value)}
              />
            </div>
            <CheckboxField
              id="sharing-allow-artifacts"
              label={t('admin.chatHistory.sharing.allowArtifacts', 'Links to single files')}
              help={t(
                'admin.chatHistory.sharing.allowArtifactsHelp',
                'Owners can share one generated file (a page, image, document) as its own link, without the conversation. Deleting the chat deletes these links and the files.'
              )}
              checked={settings.sharing.allowArtifacts}
              onChange={value => updateSetting('sharing', 'allowArtifacts', value)}
            />
            <CheckboxField
              id="sharing-embed-enabled"
              label={t(
                'admin.chatHistory.sharing.embedEnabled',
                'Allow embedding public file links'
              )}
              help={t(
                'admin.chatHistory.sharing.embedEnabledHelp',
                'Public file links can get an embed code (iframe). Only the websites listed below may show it.'
              )}
              checked={settings.sharing.embedEnabled}
              onChange={value => updateSetting('sharing', 'embedEnabled', value)}
            />
            {settings.sharing.embedEnabled && (
              <div>
                <label
                  htmlFor="sharing-embed-origins"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  {t('admin.chatHistory.sharing.embedOrigins', 'Websites that may embed')}
                </label>
                <textarea
                  id="sharing-embed-origins"
                  rows={3}
                  value={(settings.sharing.embedAllowedOrigins || []).join('\n')}
                  onChange={e =>
                    updateSetting('sharing', 'embedAllowedOrigins', e.target.value.split('\n'))
                  }
                  placeholder="https://portal.example.com"
                  className="w-full rounded-lg border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 px-3 py-2 text-sm font-mono text-gray-900 dark:text-gray-100"
                />
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {t(
                    'admin.chatHistory.sharing.embedOriginsHelp',
                    'One origin per line (scheme and host, e.g. https://portal.example.com). With none listed, only $t(product.nameShort) itself can show the embed.'
                  )}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Run ledger settings */}
        <div className={cardClass}>
          <h2 className={headingClass}>
            <Icon name="database" className="w-5 h-5 mr-2 text-blue-500" />
            {t('admin.chatHistory.ledger.title', 'Run ledger')}
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            {t(
              'admin.chatHistory.ledger.description',
              'An append-only event log per run (chats, workflows, agents). Chats are rebuilt from it, so it records whenever chat storage is available. It is the journal of active runs: the events of a finished chat or API run are deleted 15 minutes after it ended, once its answer is stored; what the run did stays in the evidence record. Workflow and agent runs keep their events.'
            )}
          </p>
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <CheckboxField
                id="ledger-enabled"
                label={t('admin.chatHistory.ledger.enabled', 'Record the run ledger')}
                help={t(
                  'admin.chatHistory.ledger.enabledHelp',
                  'Also requires the Run Ledger feature.'
                )}
                checked={settings.runLog.enabled}
                onChange={value => updateSetting('runLog', 'enabled', value)}
              />
              <CheckboxField
                id="ledger-cleanup"
                label={t('admin.chatHistory.ledger.cleanupEnabled', 'Delete old runs daily')}
                help={t(
                  'admin.chatHistory.ledger.cleanupEnabledHelp',
                  'When off, run summaries are kept regardless of the retention below. The events of finished chat and API runs are deleted 15 minutes after the run either way.'
                )}
                checked={settings.runLog.cleanupEnabled}
                onChange={value => updateSetting('runLog', 'cleanupEnabled', value)}
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="ledger-identity"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  {t('admin.chatHistory.ledger.identityMode', 'Identity in the ledger')}
                </label>
                <select
                  id="ledger-identity"
                  value={settings.runLog.identityMode}
                  onChange={e => updateSetting('runLog', 'identityMode', e.target.value)}
                  className={inputClass}
                >
                  <option value="default">
                    {t('admin.chatHistory.ledger.identityDefault', 'Default — user id')}
                  </option>
                  <option value="full">
                    {t(
                      'admin.chatHistory.ledger.identityFull',
                      'Full — user id, name, email and groups'
                    )}
                  </option>
                  <option value="pseudonymized">
                    {t(
                      'admin.chatHistory.ledger.identityPseudonymized',
                      'Pseudonymized — a stable hash instead of the user id'
                    )}
                  </option>
                </select>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {t(
                    'admin.chatHistory.ledger.identityModeHelp',
                    'Applies to runs and chats started after saving. Existing ones keep the identity they were recorded with.'
                  )}
                </p>
                {identityOwnerChange && (
                  <p className="text-xs text-yellow-700 dark:text-yellow-300 mt-1">
                    {t(
                      'admin.chatHistory.ledger.identityModeWarning',
                      "Switching to or from pseudonymized changes the id chats are listed under: chats stored before the switch no longer appear in their owners' history lists."
                    )}
                  </p>
                )}
              </div>
              <NumberField
                id="ledger-retention"
                label={t('admin.chatHistory.ledger.retentionDays', 'Retention (days)')}
                help={t(
                  'admin.chatHistory.ledger.retentionDaysHelp',
                  'Run summaries (and the events of workflow and agent runs) older than this are deleted by the daily cleanup. 0 keeps them forever.'
                )}
                value={settings.runLog.retentionDays}
                onChange={value => updateSetting('runLog', 'retentionDays', value)}
              />
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer text-gray-700 dark:text-gray-300 font-medium">
                {t('admin.chatHistory.ledger.advanced', 'Advanced')}
              </summary>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                <NumberField
                  id="ledger-spill"
                  min={1}
                  label={t(
                    'admin.chatHistory.ledger.spillThresholdBytes',
                    'Spill threshold (bytes)'
                  )}
                  help={t(
                    'admin.chatHistory.ledger.spillThresholdBytesHelp',
                    'Event payloads larger than this are stored as a separate file instead of inline.'
                  )}
                  value={settings.runLog.spillThresholdBytes}
                  onChange={value => updateSetting('runLog', 'spillThresholdBytes', value)}
                />
                <NumberField
                  id="ledger-flush"
                  min={1}
                  label={t('admin.chatHistory.ledger.flushIntervalMs', 'Flush interval (ms)')}
                  help={t(
                    'admin.chatHistory.ledger.flushIntervalMsHelp',
                    'How long ledger writes are buffered before reaching disk. Requires a restart.'
                  )}
                  value={settings.runLog.flushIntervalMs}
                  onChange={value => updateSetting('runLog', 'flushIntervalMs', value)}
                />
              </div>
            </details>
          </div>
        </div>

        {/* Actions */}
        <div
          className={`${cardClass} flex flex-col md:flex-row md:items-center gap-4 md:justify-between`}
        >
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => confirmRetention('all')}
              disabled={running}
              className="inline-flex items-center px-4 py-2 text-sm border border-red-300 dark:border-red-700 rounded-md text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
            >
              <Icon name="trash" className="w-4 h-4 mr-2" />
              {running
                ? t('admin.chatHistory.retention.running', 'Running…')
                : t('admin.chatHistory.retention.run', 'Run retention now')}
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={!!confirmDialog}
        title={confirmDialog?.title ?? ''}
        message={confirmDialog?.message ?? ''}
        confirmLabel={
          confirmDialog?.confirmLabel ?? t('admin.chatHistory.retention.confirm', 'Delete now')
        }
        danger
        onConfirm={() =>
          confirmDialog?.onConfirm
            ? confirmDialog.onConfirm()
            : runRetention(confirmDialog?.target || 'all')
        }
        onDeny={() => setConfirmDialog(null)}
      />
      {/* No bar while loading or when the settings could not be loaded. */}
      <AdminSaveBar
        dirty={offersSave(savedSettings, isDirty, saveFailed)}
        saving={saving}
        onSave={() => void handleSave()}
        onDiscard={handleDiscard}
        message={saveFailed && message?.type === 'error' ? message.text : undefined}
      />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

export default AdminChatHistoryPage;

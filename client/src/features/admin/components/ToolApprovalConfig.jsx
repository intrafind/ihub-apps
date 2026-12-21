// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from './AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { useDirtyReport } from '../hooks/useDirtyReport';
import { ApprovalModeSelect } from './ToolApprovalFields';
import { useSaveSection } from './SaveSections';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * The platform's tool approval defaults (`platform.json` → `toolApproval.defaults`)
 * from what the form holds: empty selects are left out, and with nothing set the
 * block is removed (approval is opt-in).
 *
 * @param {{default?: string, internal?: string, external?: string}} form
 * @returns {{defaults: Object}|null}
 */
export function toolApprovalFromForm(form) {
  const defaults = {};
  for (const key of ['default', 'internal', 'external']) {
    if (form?.[key]) defaults[key] = form[key];
  }
  return Object.keys(defaults).length ? { defaults } : null;
}

/**
 * The JSON Merge Patch that stores what the form holds: the three defaults,
 * an empty select as `null` (which removes that default), or `defaults: null`
 * when nothing is set, as {@link toolApprovalFromForm} decides. The rules and
 * hooks (`ToolRulesConfig`) are never touched.
 *
 * @param {{default?: string, internal?: string, external?: string}} form
 * @returns {{toolApproval: Object|null}}
 */
export function toolApprovalPatchFromForm(form) {
  // Only the defaults: the rules and hooks of the card below stay as they are.
  if (toolApprovalFromForm(form) === null) return { toolApproval: { defaults: null } };
  return {
    toolApproval: {
      defaults: {
        default: form.default || null,
        internal: form.internal || null,
        external: form.external || null
      }
    }
  };
}

/**
 * The review block (`toolApproval.review`, #4485) as a merge patch: switched
 * on only together with a model, the model `null` when none is chosen.
 *
 * @param {{reviewEnabled?: boolean, reviewModelId?: string}} form
 * @returns {{enabled: boolean, modelId: string|null}}
 */
export function reviewPatchFromForm(form) {
  const modelId = form?.reviewModelId || null;
  return { enabled: form?.reviewEnabled === true && modelId !== null, modelId };
}

/**
 * The merge patch of only what the admin changed since the card loaded or
 * last saved (`saved`). A field nobody touched here is not sent, so a save
 * never writes back a value another admin changed in the meantime.
 *
 * @param {Object} form - the card's fields now
 * @param {Object|null} saved - the fields as loaded or last saved
 * @returns {{toolApproval: Object}|null} null when nothing changed
 */
export function toolApprovalChangesFromForm(form, saved) {
  if (!saved) {
    return {
      toolApproval: {
        ...toolApprovalPatchFromForm(form).toolApproval,
        review: reviewPatchFromForm(form)
      }
    };
  }
  const toolApproval = {};
  const defaults = {};
  for (const key of ['default', 'internal', 'external']) {
    if ((form?.[key] || '') !== (saved?.[key] || '')) defaults[key] = form?.[key] || null;
  }
  if (Object.keys(defaults).length) toolApproval.defaults = defaults;
  const review = {};
  const modelId = form?.reviewModelId || null;
  if ((form?.reviewModelId || '') !== (saved?.reviewModelId || '')) {
    review.modelId = modelId;
    // Without a model the review is off.
    if (!modelId) review.enabled = false;
  }
  if (Boolean(form?.reviewEnabled) !== Boolean(saved?.reviewEnabled)) {
    review.enabled = form?.reviewEnabled === true && modelId !== null;
  }
  if (Object.keys(review).length) toolApproval.review = review;
  return Object.keys(toolApproval).length ? { toolApproval } : null;
}

/**
 * Admin → Security → Tool approval (#2945): the platform defaults that decide
 * whether a person approves a model's tool call before it runs. Installations,
 * tools, actions and apps can only tighten these.
 */
/**
 * @param {Object} props
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - Reports unsaved edits to the page.
 */
function ToolApprovalConfig({ onDirtyChange }) {
  const { t, i18n } = useTranslation();
  const [form, setForm] = useState({
    default: '',
    internal: '',
    external: '',
    reviewEnabled: false,
    reviewModelId: ''
  });
  // Text models the review may use (#4485).
  const [models, setModels] = useState([]);
  // The form as last loaded or saved; null until it loaded.
  const [savedForm, setSavedForm] = useState(null);
  const dirty = useDirtyReport(savedForm, form, onDirtyChange);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  // No form and no Save until the settings loaded: saving the empty form after
  // a failed load would clear the stored approval defaults.
  const load = useAdminConfigLoad({
    sources: {
      platform: {
        load: async () =>
          (await makeAdminApiCall('/admin/configs/platform', { method: 'GET' })).data,
        onLoad: data => {
          const defaults = data?.toolApproval?.defaults || {};
          const review = data?.toolApproval?.review || {};
          const loaded = {
            default: defaults.default || '',
            internal: defaults.internal || '',
            external: defaults.external || '',
            reviewEnabled: review.enabled === true,
            reviewModelId: typeof review.modelId === 'string' ? review.modelId : ''
          };
          setForm(loaded);
          setSavedForm(loaded);
        }
      }
    }
  });
  const ready = load.status === 'ready';

  // Bumped by "Try again" when the model list could not be loaded.
  const [modelsAttempt, setModelsAttempt] = useState(0);
  const [modelsFailed, setModelsFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setModelsFailed(false);
    makeAdminApiCall('/admin/models')
      .then(response => {
        if (!active) return;
        const all = Array.isArray(response?.data?.items) ? response.data.items : [];
        setModels(
          all.filter(
            m =>
              m.enabled !== false &&
              !m.supportsImageGeneration &&
              (m.modelType || 'chat') === 'chat'
          )
        );
      })
      .catch(() => {
        // The select keeps the stored model; the admin can load the list again.
        if (active) setModelsFailed(true);
      });
    return () => {
      active = false;
    };
  }, [modelsAttempt]);

  /** Saves the defaults. Resolves `false` when nothing was saved, so the page's bar stops. */
  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setMessage(null);
    try {
      // A scoped change of the approval block only. Not a POST: the Security
      // page's other cards save platform.json through their own routes, so the
      // revision this card loaded is stale after any of them saved, and a
      // guarded POST would report a conflict with the admin's own change.
      // Only what changed here: a field another admin saved meanwhile stays theirs.
      const body = toolApprovalChangesFromForm(form, savedForm);
      if (!body) return true;
      await makeAdminApiCall('/admin/configs/platform', {
        method: 'PATCH',
        body
      });
      setSavedForm(form);
      setMessage({
        type: 'success',
        text: t('admin.toolApproval.saved', 'Tool approval settings saved.')
      });
      return true;
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error.message ||
          t('admin.toolApproval.saveError', 'The tool approval settings could not be saved.')
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Back to the defaults as last loaded or saved, without the last message. */
  const discard = () => {
    if (savedForm) setForm(savedForm);
    setMessage(null);
  };

  // The page's save bar saves and discards this section; no Save button of its own.
  useSaveSection('tool-approval', {
    dirty,
    saving,
    error: message?.type === 'error' ? message.text : null,
    save,
    discard
  });

  if (!ready) {
    return (
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
        <AdminLoadGate
          load={load}
          resourceLabel={t('admin.toolApproval.resource', 'tool approval settings')}
          loadingFallback={
            <div className="flex items-center justify-center py-8">
              <Icon
                name="loader"
                className="h-6 w-6 animate-spin text-admin-accent dark:text-admin-accent-fg-dark"
              />
            </div>
          }
        />
      </div>
    );
  }

  const set = key => mode => setForm(prev => ({ ...prev, [key]: mode || '' }));

  return (
    <div
      className="space-y-6 bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6"
      data-testid="tool-approval-config"
    >
      <div>
        <h2 className="text-lg font-semibold text-fg-strong">
          {t('admin.toolApproval.title', 'Tool approval')}
        </h2>
        <p className="mt-1 text-sm text-fg-tertiary">
          {t(
            'admin.toolApproval.description',
            'Decide when a person has to approve a tool call before it runs. A read on an external system can carry internal information out, so external tools can be stricter. Integrations, tools, their actions and apps can only make this stricter, never looser. Nothing is asked until you set a mode here or on an integration or tool.'
          )}
        </p>
      </div>

      {message && (
        <div
          role={message.type === 'error' ? 'alert' : 'status'}
          className={`rounded-md p-3 text-sm ${
            message.type === 'success'
              ? 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300'
              : 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <ApprovalModeSelect
          label={t('admin.toolApproval.platformDefault', 'All tools')}
          value={form.default}
          inheritLabel={approvalNever(t)}
          modes={['writes', 'always']}
          onChange={set('default')}
          help={t(
            'admin.toolApproval.platformDefaultHelp',
            'Applies where no data flow rule is set.'
          )}
        />
        <ApprovalModeSelect
          label={t('admin.toolApproval.platformInternal', 'Internal tools')}
          value={form.internal}
          inheritLabel={t('admin.toolApproval.sameAsAll', 'Same as all tools')}
          onChange={set('internal')}
          help={t(
            'admin.toolApproval.platformInternalHelp',
            "Tools that stay inside your systems ($t(product.nameShort)'s own tools, internal integrations)."
          )}
        />
        <ApprovalModeSelect
          label={t('admin.toolApproval.platformExternal', 'External tools')}
          value={form.external}
          inheritLabel={t('admin.toolApproval.sameAsAll', 'Same as all tools')}
          onChange={set('external')}
          help={t(
            'admin.toolApproval.platformExternalHelp',
            'Remote MCP servers, A2A agents and integrations whose data leaves your systems.'
          )}
        />
      </div>

      <fieldset className="space-y-3 border-t border-line pt-4">
        <legend className="sr-only">
          {t('admin.toolApproval.review.title', 'Review before asking')}
        </legend>
        <div className="flex items-start gap-3">
          <input
            id="tool-approval-review-enabled"
            type="checkbox"
            className="mt-1 h-4 w-4 rounded border-line-control text-admin-accent focus:ring-admin-accent"
            checked={form.reviewEnabled}
            onChange={e => setForm(prev => ({ ...prev, reviewEnabled: e.target.checked }))}
            aria-describedby="tool-approval-review-help"
          />
          <div>
            <label
              htmlFor="tool-approval-review-enabled"
              className="text-sm font-medium text-fg-strong"
            >
              {t('admin.toolApproval.review.title', 'Review before asking')}
            </label>
            <p id="tool-approval-review-help" className="mt-1 text-sm text-fg-tertiary">
              {t(
                'admin.toolApproval.review.help',
                'A model looks at a call before a person is asked. If the call is plainly what the person asked for, it runs without an approval card. It works only in a chat turn that a person started. Calls that a rule or hook asks about and new or changed actions always ask a person. If the review fails, the card appears.'
              )}
            </p>
          </div>
        </div>
        <div className="md:w-1/2">
          <label
            htmlFor="tool-approval-review-model"
            className="block text-sm font-medium text-fg-secondary mb-1"
          >
            {t('admin.toolApproval.review.model', 'Review model')}
          </label>
          <select
            id="tool-approval-review-model"
            value={form.reviewModelId}
            onChange={e => setForm(prev => ({ ...prev, reviewModelId: e.target.value }))}
            disabled={!form.reviewEnabled}
            aria-describedby={
              form.reviewEnabled && !form.reviewModelId
                ? 'tool-approval-review-model-required'
                : undefined
            }
            className="block w-full rounded-md border-line-control bg-control text-fg shadow-sm text-sm disabled:opacity-60"
          >
            <option value="">{t('admin.toolApproval.review.modelNone', 'Choose a model')}</option>
            {form.reviewModelId && !models.some(m => m.id === form.reviewModelId) && (
              <option value={form.reviewModelId}>{form.reviewModelId}</option>
            )}
            {models.map(model => (
              <option key={model.id} value={model.id}>
                {getLocalizedContent(model.name, i18n.language) || model.id}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-fg-muted">
            {t(
              'admin.toolApproval.review.modelHelp',
              "It receives the tool, the call's arguments and the person's last three messages. It is used only for people whose groups may use it; for everyone else the card appears."
            )}
          </p>
          {modelsFailed && (
            <p className="mt-1 text-xs text-danger">
              {t('admin.toolApproval.review.modelsFailed', 'The models could not be loaded.')}{' '}
              <button
                type="button"
                onClick={() => setModelsAttempt(n => n + 1)}
                className="inline-flex min-h-6 items-center underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                {t('common.retry', 'Retry')}
              </button>
            </p>
          )}
          {form.reviewEnabled && !form.reviewModelId && (
            <p id="tool-approval-review-model-required" className="mt-1 text-xs text-danger">
              {t(
                'admin.toolApproval.review.modelRequired',
                'Choose a model, or the review stays off.'
              )}
            </p>
          )}
        </div>
      </fieldset>
    </div>
  );
}

function approvalNever(t) {
  return t('admin.toolApproval.mode.never', 'Never ask');
}

export default ToolApprovalConfig;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from './AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { useDirtyReport } from '../hooks/useDirtyReport';
import { ApprovalModeSelect } from './ToolApprovalFields';
import { useSaveSection } from './SaveSections';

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
 * Admin → Security → Tool approval (#2945): the platform defaults that decide
 * whether a person approves a model's tool call before it runs. Installations,
 * tools, actions and apps can only tighten these.
 */
/**
 * @param {Object} props
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - Reports unsaved edits to the page.
 */
function ToolApprovalConfig({ onDirtyChange }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({ default: '', internal: '', external: '' });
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
          const loaded = {
            default: defaults.default || '',
            internal: defaults.internal || '',
            external: defaults.external || ''
          };
          setForm(loaded);
          setSavedForm(loaded);
        }
      }
    }
  });
  const ready = load.status === 'ready';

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
      await makeAdminApiCall('/admin/configs/platform', {
        method: 'PATCH',
        body: toolApprovalPatchFromForm(form)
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
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('admin.toolApproval.title', 'Tool approval')}
        </h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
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
    </div>
  );
}

function approvalNever(t) {
  return t('admin.toolApproval.mode.never', 'Never ask');
}

export default ToolApprovalConfig;

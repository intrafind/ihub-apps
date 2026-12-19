// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { use, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import LoadingSpinner from '../../../../shared/components/LoadingSpinner';
import ImplicitSubmit from '../../../../shared/components/ImplicitSubmit';
import IntegrationTestResults from '../IntegrationTestResults';
import { GrantedGroups } from './editors/InstallationEditorParts';
import { useInstallationEditorSave } from './editors/useInstallationEditor';
import { groupsGranting } from '../../utils/groupIntegrationAccess';
import ConfigFieldInput, { pickText } from './ConfigFieldInput';
import ActionToggleList from './ActionToggleList';
import { buildActionsPolicy, initialCheckedActions } from './actionsPolicy';
import { mergedLabel } from './installationPayload';
import { ApprovalModeSelect } from '../ToolApprovalFields';
import { installApprovalPreset } from '../../../../../../shared/toolApproval.js';
import { fieldApplies, secretFieldForMode } from '../../../../shared/utils/configFieldWhen';
import {
  CALLOUT_CLASS,
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  RADIO_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';
import {
  fetchInstalledIntegration,
  fetchIntegrationDefinition,
  installIntegration,
  testIntegrationDraft,
  updateInstalledIntegration
} from '../../../../api/integrationsAdminApi';
import { fetchAdminGroups, getAdminApiErrorMessage } from '../../../../api/adminApi';
import { DirtyReportContext, useDirtyReport } from '../../hooks/useDirtyReport';
import { apiErrorMessage } from '../../../../utils/apiErrorMessage';
import { mapProblemErrorsToFields } from '../../../../utils/mapProblemErrorsToFields';

const AUTH_MODE_KEYS = {
  none: ['none', 'No sign-in (public API)'],
  'service-account': ['serviceAccount', 'Shared service account (one token for everyone)'],
  'oauth-client': [
    'oauthClient',
    '$t(product.nameShort) signs in with one OAuth client (client credentials)'
  ],
  'api-key-user': ['apiKeyUser', 'Each user enters an API key'],
  'oauth-user': ['oauthUser', 'Each user signs in (OAuth)'],
  'enterprise-managed': ['enterpriseManaged', 'Enterprise-managed (IdP)']
};

/** Instance id proposal from a definition id: the last segment, de-duplicated by the caller. */
/**
 * The question setting (MCP elicitation) of an MCP installation's payload:
 * what the admin chose, or nothing while the form still shows the
 * definition's default and nothing was stored, so the definition keeps
 * deciding.
 *
 * @param {Object} definition
 * @param {Object} form
 * @returns {{elicitation?: {enabled: boolean}}}
 */
export function elicitationPayload(definition, form) {
  if (definition?.protocol !== 'mcp') return {};
  const fallback = definition.elicitationDefault ?? true;
  if (!form.storedElicitation && form.elicitationEnabled === fallback) return {};
  return { elicitation: { enabled: form.elicitationEnabled } };
}

/**
 * The MCP App views setting of an MCP installation's payload: what the admin
 * chose, or nothing while the form still shows the definition's default and
 * nothing was stored, so the definition keeps deciding. Only for definitions
 * that offer the switch (`appsDefault`); the generic MCP server sets it in
 * its own install field.
 *
 * @param {Object} definition
 * @param {Object} form
 * @returns {{apps?: {enabled: boolean}}}
 */
export function appsPayload(definition, form) {
  if (definition?.protocol !== 'mcp' || typeof definition.appsDefault !== 'boolean') return {};
  if (!form.storedApps && form.appsEnabled === definition.appsDefault) return {};
  return { apps: { enabled: form.appsEnabled } };
}

export function proposeInstanceId(definitionId, taken = []) {
  const base = String(definitionId || 'integration')
    .split('/')
    .pop()
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .toLowerCase();
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** `GET /api/admin/groups` → `groups` (id → group), or null when it failed. */
function groupsOf(groupsResult) {
  return groupsResult?.groups && typeof groupsResult.groups === 'object'
    ? groupsResult.groups
    : null;
}

/**
 * The stored installation the form edits, as `GET …/installed/:id` returns
 * it: the one the caller preloaded, else fetched when editing, else none.
 *
 * @param {{ instanceId?: string, isEdit: boolean, preloaded?: Object }} options
 * @returns {Object|null|Promise<Object|null>}
 */
function existingInstallation({ instanceId, isEdit, preloaded }) {
  if (preloaded) return preloaded.existing;
  return isEdit ? fetchInstalledIntegration(instanceId) : Promise.resolve(null);
}

/**
 * The starting values of the admin fields (never a sensitive one): the
 * stored value, else (installing) the prefilled one, else the field's
 * default, else empty.
 *
 * @param {Object} definition - the integration definition
 * @param {Object|null} existing - the stored installation, null when installing
 * @param {boolean} isEdit
 * @param {{ values?: Object }} [prefill]
 * @returns {Object<string, unknown>}
 */
function initialValues(definition, existing, isEdit, prefill) {
  const values = {};
  for (const field of definition.install || []) {
    if (field.sensitive || field.scope !== 'admin') continue;
    values[field.key] =
      existing?.values?.[field.key] ??
      (isEdit ? undefined : prefill?.values?.[field.key]) ??
      field.default ??
      '';
  }
  return values;
}

/** The label of the submit button: "Saving…" while saving, else Save (editing) or Install. */
function submitLabel(t, { saving, isEdit }) {
  if (saving) return t('common.saving', 'Saving…');
  return isEdit ? t('common.save', 'Save') : t('admin.integrationCatalog.install', 'Install');
}

/** Stable default: a fresh `[]` per render would re-run the load effect every render. */
const NO_TAKEN_IDS = [];

/**
 * The generic install / edit form of an integration, built from the
 * definition's install fields: name, settings, sign-in, who may use it and
 * which actions are on, with a test before saving.
 *
 * It renders in two places:
 *
 * - `variant="dialog"` inside `IntegrationInstallDialog` (installing from the
 *   catalog): the form scrolls and the buttons stay at the bottom of the
 *   modal; the parent renders the header.
 * - `variant="page"` on an installation's page (Settings tab), for every
 *   definition without a dedicated editor (see `editors/index.js`).
 *
 * @param {Object} props
 * @param {string} props.definitionId - the definition to install or edit
 * @param {string} [props.instanceId] - edit this installation instead of creating one
 * @param {string[]} [props.takenIds] - existing installation ids (to propose a free one)
 * @param {{ values?: Object, label?: string }} [props.prefill] - install values and
 *   label a new installation starts with (a deep link from another page)
 * @param {{ definition: Object, existing: Object|null }} [props.preloaded] - the
 *   definition and the `GET …/installed/:id` response the caller already has;
 *   skips loading them again
 * @param {'dialog'|'page'} [props.variant='dialog']
 * @param {(definition: Object) => void} [props.onLoaded] - the definition was loaded
 * @param {() => void} props.onCancel
 * @param {(instance: Object) => void} props.onSaved - with the saved installation
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - whether the form differs
 *   from what it loaded (the install dialog asks before discarding it)
 */
function IntegrationInstallForm({
  definitionId,
  instanceId,
  takenIds = NO_TAKEN_IDS,
  prefill,
  preloaded,
  variant = 'dialog',
  onLoaded,
  onCancel,
  onSaved,
  onDirtyChange
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language || 'en';
  const isEdit = Boolean(instanceId);
  // The form as loaded (JSON), to tell whether the admin changed anything.
  const loadedFormRef = useRef(null);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const inDialog = variant === 'dialog';
  const formId = inDialog ? 'integration-install-form' : 'integration-settings-form';

  const [definition, setDefinition] = useState(null);
  // The actions the form offers: the definition's, or (dynamic actions,
  // MCP) what the system listed in the edit view or the last test.
  const [knownActions, setKnownActions] = useState([]);
  // The groups (id → group), for who grants the installation; null when unknown.
  const [groups, setGroups] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [form, setForm] = useState(null);
  // The form as loaded; reported to the page (DirtyReportContext) so an
  // installation's Settings tab can warn before its edits are lost.
  const [loadedForm, setLoadedForm] = useState(null);
  useDirtyReport(loadedForm, form, use(DirtyReportContext));
  const [secretStored, setSecretStored] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [error, setError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  // What the admin typed into the definition's `test.input` field (a sample search).
  const [testInput, setTestInput] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setLoadError(null);
      loadedFormRef.current = null;
      try {
        const [def, groupsResult, existing] = await Promise.all([
          preloaded?.definition || fetchIntegrationDefinition(definitionId),
          fetchAdminGroups().catch(() => null),
          existingInstallation({ instanceId, isEdit, preloaded })
        ]);
        if (cancelled) return;
        setDefinition(def);
        onLoaded?.(def);
        setGroups(groupsOf(groupsResult));
        const values = initialValues(def, existing, isEdit, prefill);
        const instance = existing?.instance;
        const { knownActions: actions, checked } = initialCheckedActions({
          definition: def,
          instance,
          liveActions: existing?.actions || []
        });
        setKnownActions(actions);
        setSecretStored(Boolean(instance?.auth?.credentialRef));
        // The stored label in every language (`labelLocalized`); `label` is
        // only the admin's language.
        const storedLabel =
          instance?.labelLocalized && typeof instance.labelLocalized === 'object'
            ? instance.labelLocalized
            : {};
        const nextForm = {
          id: instance?.id || def.singleton?.instanceId || proposeInstanceId(def.id, takenIds),
          label: pickText(storedLabel, lang) || (!isEdit && prefill?.label) || '',
          description: pickText(instance?.description, lang) || '',
          enabled: instance ? instance.enabled !== false : true,
          values,
          authMode: instance?.auth?.mode || def.defaultAuthMode || def.authModes?.[0] || 'none',
          secret: '',
          checkedActions: checked,
          // Kept as stored and sent back: other languages of the label and
          // the per-action overrides have no editor here yet.
          storedLabel,
          storedDescription:
            instance?.description && typeof instance.description === 'object'
              ? instance.description
              : {},
          overrides: instance?.actions?.overrides || {},
          // The stored policy: sent back unchanged while no actions are known,
          // and it decides whether an allowlist stays one (`buildActionsPolicy`).
          storedActions: instance?.actions || null,
          // Tool approval (#2945) is edited on the Overview; sent back unchanged.
          storedApproval: instance?.approval || null,
          // MCP servers: may the server ask the chat user questions mid-call?
          // Only an admin's choice is stored; untouched, the definition decides.
          storedElicitation: instance?.elicitation || null,
          elicitationEnabled: instance?.elicitation?.enabled ?? def.elicitationDefault ?? true,
          // MCP servers: render the server's interactive views (MCP Apps)?
          // Stored only when the admin chose; untouched, the definition decides.
          storedApps: instance?.apps || null,
          appsEnabled: instance?.apps?.enabled ?? def.appsDefault ?? true,
          // A new installation starts with an approval default the admin can
          // change before saving (#2916): the server's preset for the definition.
          approvalDefault: isEdit ? undefined : def.approvalPreset || installApprovalPreset(def)
        };
        setForm(nextForm);
        setLoadedForm(nextForm);
      } catch (err) {
        if (!cancelled) setLoadError(getAdminApiErrorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // `onLoaded` is a notification; a new function identity must not reload the form.
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [definitionId, instanceId, isEdit, lang, takenIds, prefill, preloaded]);

  // Report whether the form differs from what was loaded (IN-B12). The first
  // form after a load is the baseline; the secret field counts too.
  useEffect(() => {
    if (!form) return;
    // `checkedActions` is a Set, which JSON.stringify would write as {}.
    const snapshot = JSON.stringify(form, (_key, value) =>
      value instanceof Set ? [...value].sort((a, b) => String(a).localeCompare(String(b))) : value
    );
    if (loadedFormRef.current === null) loadedFormRef.current = snapshot;
    onDirtyChangeRef.current?.(snapshot !== loadedFormRef.current);
  }, [form]);

  const secretField = useMemo(
    () => secretFieldForMode(definition, form?.authMode),
    [definition, form?.authMode]
  );
  const adminFields = useMemo(
    () => (definition?.install || []).filter(f => f.scope === 'admin' && !f.sensitive),
    [definition]
  );
  // A field with a `when` clause shows only while it applies.
  const visibleFields = adminFields.filter(f =>
    fieldApplies(f, form?.values || {}, form?.authMode)
  );
  const mainFields = visibleFields.filter(f => !f.advanced);
  const advancedFields = visibleFields.filter(f => f.advanced);
  const supportedModes = definition?.supportedAuthModes || ['none', 'service-account'];

  const setValue = (key, value) => {
    setForm(prev => ({ ...prev, values: { ...prev.values, [key]: value } }));
    setFieldErrors(prev => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const buildPayload = () => {
    const values = {};
    for (const [key, value] of Object.entries(form.values)) {
      if (value === '' || value === null || value === undefined) continue;
      // A hidden field's value is dropped: it belongs to another transport or sign-in mode.
      const field = adminFields.find(f => f.key === key);
      if (field && !fieldApplies(field, form.values, form.authMode)) continue;
      values[key] = value;
    }
    const payload = {
      id: form.id.trim(),
      definition: definition.id,
      label: mergedLabel(form.storedLabel, lang, form.label.trim()),
      description: mergedLabel(form.storedDescription, lang, form.description.trim()),
      enabled: form.enabled,
      values,
      auth: { mode: form.authMode },
      actions: buildActionsPolicy({
        knownActions,
        checkedActions: form.checkedActions,
        stored: form.storedActions,
        overrides: form.overrides || {}
      }),
      ...(form.storedApproval ? { approval: form.storedApproval } : {}),
      ...(!isEdit && form.approvalDefault ? { approval: { default: form.approvalDefault } } : {}),
      ...elicitationPayload(definition, form),
      ...appsPayload(definition, form)
    };
    if (secretField && form.secret.trim()) {
      payload.secrets = { [secretField.key]: form.secret.trim() };
    }
    return payload;
  };

  /**
   * Show a failed test or save: each `errors[]` entry of the problem answer
   * at its field (`/values/<key>` or `/secrets/<key>`, IN-B4), and the rest —
   * a field the form does not show, or another part of the request — in the
   * message above the form.
   */
  const applyError = err => {
    // A number out of range names the field's limit from the definition.
    const limitsOf = key => {
      const field = (definition?.install || []).find(f => f.key === key);
      return { min: field?.min, max: field?.max };
    };
    const byField = {
      ...mapProblemErrorsToFields(err, { prefix: '/secrets', t }),
      ...mapProblemErrorsToFields(err, { prefix: '/values', t, limitsOf })
    };
    const shown = new Set([...visibleFields.map(f => f.key), secretField?.key].filter(Boolean));
    setFieldErrors(Object.fromEntries(Object.entries(byField).filter(([key]) => shown.has(key))));
    if (advancedFields.some(f => byField[f.key])) setShowAdvanced(true);

    const elsewhere = Object.entries(mapProblemErrorsToFields(err, { t }))
      .filter(([path]) => {
        const [part, key, ...rest] = path.split('.');
        return !((part === 'values' || part === 'secrets') && rest.length === 0 && shown.has(key));
      })
      .map(([path, message]) => `${path}: ${message}`);
    // The code's localized message (INVALID_VALUES: "Some of the entered values are not valid.").
    const message = apiErrorMessage(err, t) || getAdminApiErrorMessage(err);
    setError(elsewhere.length ? `${message} (${elsewhere.join('; ')})` : message);
  };

  const runTest = async () => {
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const payload = buildPayload();
      const inputKey = definition.test?.input?.key;
      if (inputKey && testInput.trim()) payload.testInput = { [inputKey]: testInput.trim() };
      const result = await testIntegrationDraft(definition.id, payload);
      setTestResult(result);
      // Dynamic actions: the test listed the server's tools; offer them. A
      // tool seen for the first time starts as the tested policy has it (the
      // stored allowlist or denylist, sent with the draft), so a tool the
      // admin switched off before the server went down stays off.
      if (definition.dynamicActions && Array.isArray(result?.actions) && result.actions.length) {
        setKnownActions(result.actions);
        setForm(prev => {
          const known = new Set(result.actions.map(a => a.name));
          const kept = [...prev.checkedActions].filter(name => known.has(name));
          const fresh = result.actions
            .filter(a => !knownActions.some(k => k.name === a.name) && a.enabled !== false)
            .map(a => a.name);
          return { ...prev, checkedActions: new Set([...kept, ...fresh]) };
        });
      }
    } catch (err) {
      applyError(err);
    } finally {
      setTesting(false);
    }
  };

  /** @returns {Promise<boolean>} whether the installation was stored */
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      const saved = isEdit
        ? await updateInstalledIntegration(instanceId, payload)
        : await installIntegration(payload);
      await onSaved?.(saved);
      return true;
    } catch (err) {
      applyError(err);
      return false;
    } finally {
      setSaving(false);
    }
  };
  // On the installation's page the page's save bar saves; the dialog keeps its own button.
  const { managed } = useInstallationEditorSave({ error }, save);
  const barSaves = managed && !inDialog;
  const submit = event => {
    event.preventDefault();
    void save();
  };

  if (loading) {
    return (
      <div className={inDialog ? 'flex-1 flex justify-center py-10' : 'flex justify-center py-10'}>
        <LoadingSpinner size="md" />
      </div>
    );
  }
  if (loadError || !definition || !form) {
    return (
      <div className={inDialog ? 'px-6 py-4' : ''}>
        <div className={CALLOUT_CLASS.danger}>{loadError}</div>
      </div>
    );
  }

  const legendClass = 'text-sm font-semibold text-gray-900 dark:text-gray-100';
  const fieldsetClass = 'space-y-3';
  // On the page each step is a card of its own; in the dialog they run on.
  const card = node =>
    inDialog ? (
      node
    ) : (
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-5">
        {node}
      </div>
    );

  const body = (
    <form id={formId} onSubmit={submit} className={inDialog ? 'space-y-6' : 'space-y-5'}>
      {inDialog && definition.description && (
        <p className="text-sm text-gray-600 dark:text-gray-400">{definition.description}</p>
      )}
      {definition.runsCode && (
        <div className={CALLOUT_CLASS.warning}>
          {t(
            'admin.integrationCatalog.wizard.runsCode',
            'This integration runs its own connector module in the $t(product.nameShort) server process. Install it only from a publisher you trust.'
          )}
        </div>
      )}
      {!definition.supported && (
        <div className={CALLOUT_CLASS.warning}>
          {t(
            'admin.integrationCatalog.unsupportedProtocol',
            'This integration uses the protocol "{{protocol}}", which this release cannot run yet.',
            { protocol: definition.protocol }
          )}
        </div>
      )}

      {/* 1 Identity */}
      {card(
        <fieldset className={fieldsetClass}>
          <legend className={legendClass}>
            {t('admin.integrationCatalog.wizard.identity', '1 · Name')}
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="integration-instance-id" className={LABEL_CLASS}>
                {t('admin.integrationCatalog.wizard.instanceId', 'ID')}
              </label>
              <input
                id="integration-instance-id"
                className={`${INPUT_CLASS} font-mono`}
                value={form.id}
                disabled={isEdit || Boolean(definition.singleton)}
                onChange={e => setForm(prev => ({ ...prev, id: e.target.value }))}
                pattern="[a-zA-Z0-9._-]+"
                required
              />
              <p className={HELP_CLASS}>
                {t(
                  'admin.integrationCatalog.wizard.instanceIdHelp',
                  'Apps refer to the installation by this id. Letters, digits, dots, hyphens.'
                )}
              </p>
            </div>
            <div>
              <label htmlFor="integration-instance-label" className={LABEL_CLASS}>
                {t('admin.integrationCatalog.wizard.label', 'Label')}
              </label>
              <input
                id="integration-instance-label"
                className={INPUT_CLASS}
                value={form.label}
                onChange={e => setForm(prev => ({ ...prev, label: e.target.value }))}
                placeholder={definition.name}
              />
              <p className={HELP_CLASS}>
                {t(
                  'admin.integrationCatalog.wizard.labelHelp',
                  'Shown to users in the chat, e.g. "GovData" or "Open Data Norderstedt".'
                )}
              </p>
            </div>
          </div>
          <div>
            <label htmlFor="integration-instance-description" className={LABEL_CLASS}>
              {t('admin.integrationCatalog.wizard.description', 'Description')}
            </label>
            <textarea
              id="integration-instance-description"
              className={INPUT_CLASS}
              rows={2}
              value={form.description}
              onChange={e => setForm(prev => ({ ...prev, description: e.target.value }))}
            />
            <p className={HELP_CLASS}>
              {t(
                'admin.integrationCatalog.wizard.descriptionHelp',
                'What this installation holds, for admins and — where the integration reads it, like a people directory — for the model: say what is in it and what to search by.'
              )}
            </p>
          </div>
        </fieldset>
      )}

      {/* 2 Settings */}
      {card(
        <fieldset className={fieldsetClass}>
          <legend className={legendClass}>
            {t('admin.integrationCatalog.wizard.settings', '2 · Settings')}
          </legend>
          {mainFields.map(field => (
            <ConfigFieldInput
              key={field.key}
              field={field}
              value={form.values[field.key]}
              onChange={value => setValue(field.key, value)}
              language={lang}
              error={fieldErrors[field.key]}
            />
          ))}
          {advancedFields.length > 0 && (
            <div>
              <button
                type="button"
                className="text-sm text-blue-700 dark:text-blue-300 hover:underline inline-flex items-center gap-1"
                onClick={() => setShowAdvanced(v => !v)}
                aria-expanded={showAdvanced}
              >
                <Icon name={showAdvanced ? 'chevron-down' : 'chevron-right'} size="sm" />
                {t('admin.integrationCatalog.wizard.advanced', 'Advanced settings')}
              </button>
              {showAdvanced && (
                <div className="mt-3 space-y-3 pl-3 border-l-2 border-gray-200 dark:border-gray-700">
                  {advancedFields.map(field => (
                    <ConfigFieldInput
                      key={field.key}
                      field={field}
                      value={form.values[field.key]}
                      onChange={value => setValue(field.key, value)}
                      language={lang}
                      error={fieldErrors[field.key]}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </fieldset>
      )}

      {/* 3 Sign-in */}
      {card(
        <fieldset className={fieldsetClass}>
          <legend className={legendClass}>
            {t('admin.integrationCatalog.wizard.signIn', '3 · Sign-in')}
          </legend>
          <div className="space-y-2">
            {(definition.authModes || []).map(mode => {
              const [key, fallback] = AUTH_MODE_KEYS[mode] || [mode, mode];
              const available = supportedModes.includes(mode);
              return (
                <label
                  key={mode}
                  className={`flex items-start gap-2 text-sm ${available ? 'text-gray-800 dark:text-gray-200' : 'text-gray-400 dark:text-gray-500'}`}
                >
                  <input
                    type="radio"
                    name="integration-auth-mode"
                    className={`${RADIO_CLASS} mt-0.5`}
                    value={mode}
                    checked={form.authMode === mode}
                    disabled={!available}
                    onChange={() => setForm(prev => ({ ...prev, authMode: mode }))}
                  />
                  <span>
                    {t(`admin.integrationCatalog.authModes.${key}`, fallback)}
                    {!available && (
                      <span className="ml-1 text-xs">
                        {t('admin.integrationCatalog.wizard.laterRelease', '(later release)')}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
          {secretField && (
            <ConfigFieldInput
              field={secretField}
              value={form.secret}
              onChange={value => setForm(prev => ({ ...prev, secret: value }))}
              language={lang}
              error={fieldErrors[secretField.key]}
              secretStored={secretStored}
            />
          )}
        </fieldset>
      )}

      {/* 4 Who */}
      {card(
        <fieldset className={fieldsetClass}>
          <legend className={legendClass}>
            {t('admin.integrationCatalog.wizard.who', '4 · Who may use it')}
          </legend>
          <GrantedGroups
            grantedTo={
              groups
                ? groupsGranting(
                    { id: form.id.trim(), definition: definition.id, type: definition.type },
                    groups
                  )
                : null
            }
          />
          {definition.alwaysInstalled ? (
            <p className={HELP_CLASS}>
              {t(
                'admin.integrationCatalog.wizard.alwaysInstalledHelp',
                'This integration is always installed and enabled; switch single actions off below instead.'
              )}
            </p>
          ) : (
            // On the installation page, the header switches the installation on and off.
            inDialog && (
              <label className="inline-flex items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                <input
                  type="checkbox"
                  className={CHECKBOX_CLASS}
                  checked={form.enabled}
                  onChange={e => setForm(prev => ({ ...prev, enabled: e.target.checked }))}
                />
                {t('admin.integrationCatalog.wizard.enabled', 'Enabled')}
              </label>
            )
          )}
        </fieldset>
      )}

      {/* 5 Actions */}
      {card(
        <fieldset className="space-y-2">
          <legend className={legendClass}>
            {t('admin.integrationCatalog.wizard.actions', '5 · Actions the model may call')}
          </legend>
          <ActionToggleList
            actions={knownActions}
            checked={form.checkedActions}
            onToggle={(name, on) =>
              setForm(prev => {
                const next = new Set(prev.checkedActions);
                if (on) next.add(name);
                else next.delete(name);
                return { ...prev, checkedActions: next };
              })
            }
            authMode={form.authMode}
            dynamicActions={Boolean(definition.dynamicActions)}
            storedPolicy={form.storedActions}
          />
          {definition.protocol === 'mcp' && (
            <div className="pt-2" data-testid="install-elicitation">
              <label className="inline-flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200">
                <input
                  type="checkbox"
                  className={`${CHECKBOX_CLASS} mt-0.5`}
                  checked={form.elicitationEnabled}
                  aria-describedby="install-elicitation-help"
                  onChange={e =>
                    setForm(prev => ({ ...prev, elicitationEnabled: e.target.checked }))
                  }
                />
                {t(
                  'admin.integrationCatalog.wizard.elicitation',
                  'Let the server ask chat users questions during a call'
                )}
              </label>
              <p id="install-elicitation-help" className={HELP_CLASS}>
                {t(
                  'admin.integrationCatalog.wizard.elicitationHelp',
                  'The server can ask for a confirmation or a missing value while one of its tools runs; the chat shows a form. Off: the server is not offered this, and goes on without asking.'
                )}
              </p>
            </div>
          )}
          {definition.protocol === 'mcp' && typeof definition.appsDefault === 'boolean' && (
            <div className="pt-2" data-testid="install-apps">
              <label className="inline-flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200">
                <input
                  type="checkbox"
                  className={`${CHECKBOX_CLASS} mt-0.5`}
                  checked={form.appsEnabled}
                  aria-describedby="install-apps-help"
                  onChange={e => setForm(prev => ({ ...prev, appsEnabled: e.target.checked }))}
                />
                {t(
                  'admin.integrationCatalog.wizard.apps',
                  "Show the server's interactive views in the chat"
                )}
              </label>
              <p id="install-apps-help" className={HELP_CLASS}>
                {t(
                  'admin.integrationCatalog.wizard.appsHelp',
                  'Some servers show a form or a diagram next to the answer instead of only text (MCP Apps). Off: the server is told that the chat shows text only, and its tools answer in text.'
                )}
              </p>
            </div>
          )}
          {/* A new installation's tool approval (#2916); edited on the Overview afterwards. */}
          {!isEdit && (
            <div className="pt-2 sm:max-w-md" data-testid="install-approval-default">
              <ApprovalModeSelect
                label={t('admin.toolApproval.installationMode', 'Ask before an action runs')}
                value={form.approvalDefault}
                inheritLabel={t('admin.toolApproval.inheritPlatform', 'Platform default')}
                onChange={mode => setForm(prev => ({ ...prev, approvalDefault: mode }))}
                help={
                  definition.approvalPreset === 'always'
                    ? t(
                        'admin.toolApproval.presetAlwaysHelp',
                        'Preselected: always ask. This integration sends data outside and does not declare reliably which of its actions only read. You can change it now or later on the integration page.'
                      )
                    : t(
                        'admin.toolApproval.presetWritesHelp',
                        'Preselected: ask unless an action only reads. You can change it now or later on the integration page.'
                      )
                }
              />
            </div>
          )}
        </fieldset>
      )}

      {error && (
        <div className={CALLOUT_CLASS.danger} role="alert">
          {error}
        </div>
      )}
      {testResult && (
        <IntegrationTestResults
          title={t('admin.integrationCatalog.wizard.testResults', 'Test results')}
          result={testResult}
        />
      )}
    </form>
  );

  const footer = (
    <div
      className={
        inDialog
          ? 'flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-gray-200 dark:border-gray-700'
          : 'mt-5 flex flex-wrap items-center justify-between gap-3'
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          onClick={runTest}
          disabled={testing || saving || !definition.supported}
        >
          <Icon name="play" size="sm" />
          {testing
            ? t('admin.integrationCatalog.wizard.testing', 'Testing…')
            : t('admin.integrationCatalog.wizard.test', 'Test connection')}
        </button>
        {definition.test?.input && (
          <div>
            <label htmlFor="integration-test-input" className="sr-only">
              {definition.test.input.title}
            </label>
            <input
              id="integration-test-input"
              className={`${INPUT_CLASS} sm:w-64`}
              value={testInput}
              onChange={e => setTestInput(e.target.value)}
              placeholder={definition.test.input.title}
              title={definition.test.input.description || definition.test.input.title}
            />
          </div>
        )}
      </div>
      {barSaves ? (
        <ImplicitSubmit form={formId} disabled={saving || testing || !definition.supported} />
      ) : (
        <div className="flex gap-2">
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onCancel}>
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="submit"
            form={formId}
            className={PRIMARY_BUTTON_CLASS}
            disabled={saving || testing || !definition.supported}
          >
            {submitLabel(t, { saving, isEdit })}
          </button>
        </div>
      )}
    </div>
  );

  if (!inDialog) {
    return (
      <div data-testid="generic-installation-editor">
        {body}
        {footer}
      </div>
    );
  }
  return (
    <>
      <div className="flex-1 overflow-y-auto px-6 py-4">{body}</div>
      {footer}
    </>
  );
}

export default IntegrationInstallForm;

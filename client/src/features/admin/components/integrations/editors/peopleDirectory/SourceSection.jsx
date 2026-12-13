// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../../../../shared/components/Icon';
import { EditorSection, FieldError } from '../InstallationEditorParts';
import ChoiceField from './ChoiceField';
import {
  CALLOUT_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS
} from '../../../formStyles';
import { DEFAULT_PRESET_ID } from '../peopleDirectoryEditorModel';

const K = 'admin.integrations.editors.peopleDirectory.source';

/**
 * Section "Source" of the People directory (LDAP) editor: where the directory
 * lives. Either it reuses an LDAP sign-in provider from the authentication
 * settings (URL, base DN, directory type and bind account come from there,
 * and each can be overridden here), or it connects directly with its own URL
 * and base DN.
 *
 * @param {Object} props
 * @param {Object} props.form - Form state (`peopleDirectoryEditorModel`)
 * @param {(patch: Object) => void} props.update - Merge a patch into the form
 * @param {Array<Object>} props.ldapProviders - Sign-in providers from the editor context
 * @param {Object|undefined} props.provider - The selected provider, if configured
 * @param {Array<{id: string, label: string}>} props.presets - Search presets
 * @param {Object<string,string>} props.errors - Field errors by install field
 */
function SourceSection({ form, update, ldapProviders, provider, presets, errors }) {
  const { t } = useTranslation();
  const reuses = form.sourceMode === 'provider';
  const hasOverrides = Boolean(
    form.url || form.baseDn || form.preset || form.starttls !== 'inherit'
  );
  const [overridesOpen, setOverridesOpen] = useState(hasOverrides);

  const presetLabel = id => {
    const preset = presets.find(p => p.id === id);
    return t(`admin.integrations.editors.peopleDirectory.presets.${id}`, preset?.label || id);
  };
  const providerLabel = p =>
    p.displayName && p.displayName !== p.name ? `${p.displayName} (${p.name})` : p.name;
  const missingProvider = reuses && form.authProvider && !provider;

  const presetOptions = presets.length
    ? presets
    : [{ id: DEFAULT_PRESET_ID, label: DEFAULT_PRESET_ID }];

  return (
    <EditorSection
      id="pd-source"
      title={t(`${K}.title`, 'Source')}
      description={t(
        `${K}.description`,
        'Where the directory lives and how $t(product.nameShort) reaches it.'
      )}
    >
      <fieldset>
        <legend className="sr-only">{t(`${K}.title`, 'Source')}</legend>
        <div className="space-y-3">
          <ChoiceField
            id="pd-source-mode-provider"
            name="pd-source-mode"
            value="provider"
            checked={reuses}
            onChange={() => {
              update({ sourceMode: 'provider' });
              // Values typed for a direct connection now override the
              // provider's; show them rather than save them out of sight.
              if (hasOverrides) setOverridesOpen(true);
            }}
            label={t(`${K}.reuse`, 'Reuse a sign-in provider')}
            help={t(
              `${K}.reuseHelp`,
              'URL, base DN, directory type and bind account come from an LDAP sign-in provider of the authentication settings.'
            )}
          />
          <ChoiceField
            id="pd-source-mode-direct"
            name="pd-source-mode"
            value="direct"
            checked={!reuses}
            onChange={() => update({ sourceMode: 'direct' })}
            label={t(`${K}.direct`, 'Connect directly')}
            help={t(
              `${K}.directHelp`,
              'For directories without a sign-in provider, such as the external x500.bund.de.'
            )}
          />
        </div>
      </fieldset>

      {reuses ? (
        <>
          <div>
            <label htmlFor="pd-auth-provider" className={LABEL_CLASS}>
              {t(`${K}.provider`, 'Sign-in provider')}
            </label>
            <select
              id="pd-auth-provider"
              value={form.authProvider}
              onChange={e => update({ authProvider: e.target.value })}
              className={INPUT_CLASS}
              aria-invalid={errors.authProvider ? 'true' : undefined}
            >
              <option value="">{t(`${K}.providerPlaceholder`, 'Choose a provider…')}</option>
              {ldapProviders.map(p => (
                <option key={p.name} value={p.name}>
                  {providerLabel(p)}
                </option>
              ))}
              {missingProvider && (
                <option value={form.authProvider}>
                  {t(`${K}.providerNotConfigured`, '{{name}} (not configured)', {
                    name: form.authProvider
                  })}
                </option>
              )}
            </select>
            <FieldError message={errors.authProvider} />
            {ldapProviders.length === 0 && (
              <p className={HELP_CLASS}>
                {t(`${K}.noProviders`, 'No LDAP sign-in provider is configured.')}{' '}
                <Link
                  to="/admin/auth"
                  className="text-blue-700 dark:text-blue-300 underline hover:no-underline"
                >
                  {t(`${K}.openAuth`, 'Open the authentication settings')}
                </Link>
              </p>
            )}
          </div>

          {missingProvider && (
            <div className={CALLOUT_CLASS.warning} role="note">
              {t(
                `${K}.missingProvider`,
                'The sign-in provider "{{name}}" is not configured. Save it in the authentication settings first, or choose another one.',
                { name: form.authProvider }
              )}
            </div>
          )}

          {provider && (
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-md bg-gray-50 dark:bg-gray-900/40 p-3 text-sm sm:grid-cols-3">
              <dt className="font-medium text-gray-700 dark:text-gray-300">
                {t(`${K}.url`, 'URL')}
              </dt>
              <dd className="font-mono text-gray-900 dark:text-gray-100 break-all sm:col-span-2">
                {provider.url || '—'}
              </dd>
              <dt className="font-medium text-gray-700 dark:text-gray-300">
                {t(`${K}.baseDn`, 'Base DN')}
              </dt>
              <dd className="font-mono text-gray-900 dark:text-gray-100 break-all sm:col-span-2">
                {provider.baseDn || '—'}
              </dd>
              <dt className="font-medium text-gray-700 dark:text-gray-300">
                {t(`${K}.preset`, 'Directory type')}
              </dt>
              <dd className="text-gray-900 dark:text-gray-100 sm:col-span-2">
                {presetLabel(provider.preset || DEFAULT_PRESET_ID)}
              </dd>
              <dt className="font-medium text-gray-700 dark:text-gray-300">
                {t(`${K}.bindAccount`, 'Bind account')}
              </dt>
              <dd className="text-gray-900 dark:text-gray-100 sm:col-span-2">
                {provider.hasBindAccount
                  ? t(`${K}.bindAccountSet`, 'Configured')
                  : t(`${K}.bindAccountNone`, 'None')}
              </dd>
            </dl>
          )}

          <div className="border-t border-gray-200 dark:border-gray-700 pt-3">
            <button
              type="button"
              onClick={() => setOverridesOpen(open => !open)}
              aria-expanded={overridesOpen}
              aria-controls="pd-source-overrides"
              className="inline-flex items-center min-h-[24px] text-sm font-medium text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 focus:outline-hidden focus:ring-2 focus:ring-action-ring rounded-sm"
            >
              <Icon
                name={overridesOpen ? 'chevron-up' : 'chevron-down'}
                size="sm"
                className="mr-1"
              />
              {t(`${K}.overrides`, 'Override provider settings')}
            </button>
            <div id="pd-source-overrides" hidden={!overridesOpen} className="mt-3 space-y-4">
              <p className={HELP_CLASS}>
                {t(
                  `${K}.overridesHelp`,
                  'Leave a field empty to use the value of the sign-in provider.'
                )}
              </p>
              <DirectFields
                form={form}
                update={update}
                provider={provider}
                presetOptions={presetOptions}
                presetLabel={presetLabel}
                errors={errors}
                optional
              />
            </div>
          </div>
        </>
      ) : (
        <DirectFields
          form={form}
          update={update}
          presetOptions={presetOptions}
          presetLabel={presetLabel}
          errors={errors}
        />
      )}
    </EditorSection>
  );
}

/**
 * URL, base DN, directory type and StartTLS. Required for a direct
 * connection; optional overrides when a sign-in provider is reused, with the
 * provider's values as placeholders.
 */
function DirectFields({
  form,
  update,
  provider,
  presetOptions,
  presetLabel,
  errors,
  optional = false
}) {
  const { t } = useTranslation();
  const providerPreset = provider?.preset || DEFAULT_PRESET_ID;
  const required = !optional && (
    <span className="text-red-700 dark:text-red-400 ml-0.5" aria-hidden="true">
      *
    </span>
  );
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="md:col-span-2">
        <label htmlFor="pd-url" className={LABEL_CLASS}>
          {t(`${K}.url`, 'URL')}
          {required}
        </label>
        <input
          id="pd-url"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          required={!optional}
          value={form.url}
          onChange={e => update({ url: e.target.value })}
          placeholder={optional ? provider?.url || '' : 'ldaps://ldap.example.org:636'}
          aria-describedby="pd-url-help"
          aria-invalid={errors.url ? 'true' : undefined}
          className={MONO_INPUT_CLASS}
        />
        <p id="pd-url-help" className={HELP_CLASS}>
          {t(
            `${K}.urlHelp`,
            'ldaps://host:636 for TLS. ldap://host:389 needs StartTLS — or plain text allowed under Network, which is not recommended.'
          )}
        </p>
        <FieldError message={errors.url} />
      </div>
      <div>
        <label htmlFor="pd-base-dn" className={LABEL_CLASS}>
          {t(`${K}.baseDn`, 'Base DN')}
          {required}
        </label>
        <input
          id="pd-base-dn"
          type="text"
          autoComplete="off"
          spellCheck={false}
          required={!optional}
          value={form.baseDn}
          onChange={e => update({ baseDn: e.target.value })}
          placeholder={optional ? provider?.baseDn || '' : 'dc=example,dc=org'}
          aria-invalid={errors.baseDn ? 'true' : undefined}
          className={MONO_INPUT_CLASS}
        />
        <FieldError message={errors.baseDn} />
      </div>
      <div>
        <label htmlFor="pd-preset" className={LABEL_CLASS}>
          {t(`${K}.preset`, 'Directory type')}
        </label>
        <select
          id="pd-preset"
          value={optional ? form.preset : form.preset || DEFAULT_PRESET_ID}
          onChange={e => update({ preset: e.target.value })}
          aria-describedby="pd-preset-help"
          className={INPUT_CLASS}
        >
          {optional && (
            <option value="">
              {t(`${K}.presetInherit`, 'As the provider ({{preset}})', {
                preset: presetLabel(providerPreset)
              })}
            </option>
          )}
          {presetOptions.map(preset => (
            <option key={preset.id} value={preset.id}>
              {presetLabel(preset.id)}
            </option>
          ))}
        </select>
        <p id="pd-preset-help" className={HELP_CLASS}>
          {t(
            `${K}.presetHelp`,
            'Sets which entries are people and where each field is read from. See Search and mapping below.'
          )}
        </p>
      </div>
      <div className="md:col-span-2">
        {optional ? (
          <>
            <label htmlFor="pd-starttls" className={LABEL_CLASS}>
              {t(`${K}.starttls`, 'StartTLS')}
            </label>
            <select
              id="pd-starttls"
              value={form.starttls}
              onChange={e => update({ starttls: e.target.value })}
              className={INPUT_CLASS}
            >
              <option value="inherit">
                {provider?.starttls
                  ? t(`${K}.starttlsInheritOn`, 'As the provider (on)')
                  : t(`${K}.starttlsInheritOff`, 'As the provider (off)')}
              </option>
              <option value="on">{t(`${K}.starttlsOn`, 'On')}</option>
              <option value="off">{t(`${K}.starttlsOff`, 'Off')}</option>
            </select>
          </>
        ) : (
          <ChoiceField
            id="pd-starttls"
            type="checkbox"
            checked={form.starttls === 'on'}
            onChange={checked => update({ starttls: checked ? 'on' : 'off' })}
            label={t(`${K}.starttlsLabel`, 'Use StartTLS (encrypt ldap:// connections)')}
            help={t(
              `${K}.starttlsHelp`,
              'Upgrades an ldap:// connection to TLS before anything is searched. Not needed for ldaps://.'
            )}
          />
        )}
      </div>
    </div>
  );
}

export default SourceSection;

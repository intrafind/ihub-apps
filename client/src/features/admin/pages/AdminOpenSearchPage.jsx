// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Badge from '../../../shared/components/Badge';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadGate from '../components/AdminLoadGate';
import AdminSaveBar from '../components/AdminSaveBar';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import {
  CALLOUT_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  RADIO_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';

/** What a saved secret reads back as. */
const SECRET_MARKER = '***REDACTED***';

const CARD_CLASS = 'rounded-lg border border-line bg-surface p-6 shadow-xs';

/** The form from the GET/PUT answer. */
function toForm(data) {
  const authentication = data.apiKey ? 'apiKey' : data.username ? 'basic' : 'none';
  return {
    url: data.url || '',
    authentication,
    username: data.username || '',
    password: data.password || '',
    apiKey: data.apiKey || '',
    storage: data.notifications?.storage || 'local',
    notificationsIndex: data.notifications?.notificationsIndex || '',
    statesIndex: data.notifications?.statesIndex || ''
  };
}

/** The PUT body from the form: only the fields of the chosen authentication. */
function toBody(form) {
  return {
    url: form.url.trim(),
    username: form.authentication === 'basic' ? form.username.trim() : '',
    password: form.authentication === 'basic' ? form.password || null : null,
    apiKey: form.authentication === 'apiKey' ? form.apiKey || null : null,
    notifications: {
      storage: form.storage,
      notificationsIndex: form.notificationsIndex.trim(),
      statesIndex: form.statesIndex.trim()
    }
  };
}

/** One line of the test result per failure reason. */
function failureText(t, reason) {
  const texts = {
    unauthorized: t(
      'admin.opensearch.test.unauthorized',
      'OpenSearch refused the credentials. Check the user and password or the API key.'
    ),
    forbidden: t(
      'admin.opensearch.test.forbidden',
      'The credentials are valid, but this user may not read the cluster. Give it read and write access to the notification indexes.'
    ),
    certificate: t(
      'admin.opensearch.test.certificate',
      'The server certificate is not trusted. Add the host to the SSL whitelist under Security, or install the CA certificate.'
    ),
    unreachable: t(
      'admin.opensearch.test.unreachable',
      'iHub cannot reach this address. Check the URL, the port and the firewall.'
    ),
    timeout: t('admin.opensearch.test.timeout', 'OpenSearch did not answer within 10 seconds.'),
    not_opensearch: t(
      'admin.opensearch.test.notOpenSearch',
      'Something answered at this address, but it is not OpenSearch.'
    )
  };
  return (
    texts[reason] ||
    t('admin.opensearch.test.error', 'The connection failed. The server log has the details.')
  );
}

/** What the test found for one notification index. */
function IndexLine({ index }) {
  const { t } = useTranslation();
  let tone = 'success';
  let text = t('admin.opensearch.test.indexOk', 'found, data version {{version}}', {
    version: index.dataModelVersion
  });
  if (index.exists === false) {
    tone = 'warning';
    text = t(
      'admin.opensearch.test.indexMissing',
      'not found. iFinder creates it when its notification center starts.'
    );
  } else if (index.exists === null) {
    tone = 'warning';
    text = t('admin.opensearch.test.indexUnreadable', 'could not be read with these credentials');
  } else if (!index.compatible) {
    tone = 'warning';
    text = t(
      'admin.opensearch.test.indexVersion',
      'found, but data version {{version}} instead of {{expected}}',
      { version: index.dataModelVersion ?? '–', expected: index.expectedVersion }
    );
  }
  return (
    <li className="flex items-start gap-2" data-testid={`opensearch-index-${index.role}`}>
      <Icon
        name={tone === 'success' ? 'check-circle' : 'exclamation-triangle'}
        className={`mt-0.5 h-4 w-4 shrink-0 ${tone === 'success' ? 'text-success' : 'text-warning'}`}
      />
      <span>
        <code className="font-mono">{index.name}</code>: {text}
      </span>
    </li>
  );
}

/**
 * Admin → Platform → OpenSearch (`/admin/opensearch`): the connection to an
 * OpenSearch cluster (for example iFinder's) and what uses it. Today that is
 * where the notification center keeps notifications: in iHub, in iFinder's
 * notification indexes in OpenSearch, or (later) through iFinder's API.
 * Secrets are stored encrypted and read back masked. Changes apply without a
 * restart.
 */
function AdminOpenSearchPage() {
  const { t } = useTranslation();
  const notificationsOn = useFeatureFlags().isEnabled('notifications', false);
  // Results are said through the page's one live region, not a region of their own.
  const announce = useAnnounce();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  // A test answer for settings that have changed since it started is dropped.
  const testGenerationRef = useRef(0);
  const { blocker, isDirty } = useUnsavedChanges(saved, form);

  const apply = next => {
    const loaded = toForm(next);
    setData(next);
    setForm(loaded);
    setSaved(loaded);
  };
  const load = useAdminConfigLoad({
    sources: {
      opensearch: {
        load: async () => (await makeAdminApiCall('/admin/opensearch/config')).data,
        onLoad: apply
      }
    }
  });

  const update = (field, value) => {
    // The storage choice does not change what the test checked.
    if (field !== 'storage') {
      testGenerationRef.current += 1;
      setTestResult(null);
    }
    setMessage(null);
    setForm(prev => ({ ...prev, [field]: value }));
  };

  // Emptying the field of a saved secret keeps the saved one; switching the
  // sign-in to "None" or the other kind removes it.
  const updateSecret = (field, value) =>
    update(field, value === '' && saved?.[field] === SECRET_MARKER ? SECRET_MARKER : value);

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const response = await makeAdminApiCall('/admin/opensearch/config', {
        method: 'PUT',
        body: toBody(form)
      });
      apply(response.data);
      const text = t('admin.opensearch.saved', 'Saved. It applies right away, without a restart.');
      setMessage({ tone: 'success', text });
      announce(text);
    } catch (error) {
      const text = getAdminApiErrorMessage(error);
      setMessage({ tone: 'danger', text });
      announce(text);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    const generation = ++testGenerationRef.current;
    setTesting(true);
    setTestResult(null);
    try {
      const body = toBody(form);
      const response = await makeAdminApiCall('/admin/opensearch/_test', {
        method: 'POST',
        body: {
          url: body.url,
          username: body.username,
          ...(body.password ? { password: body.password } : {}),
          ...(body.apiKey ? { apiKey: body.apiKey } : {}),
          notificationsIndex: body.notifications.notificationsIndex,
          statesIndex: body.notifications.statesIndex
        }
      });
      if (generation === testGenerationRef.current) {
        setTestResult(response.data);
        announce(
          response.data.ok
            ? t('admin.opensearch.test.connectedShort', 'Connection works.')
            : failureText(t, response.data.reason)
        );
      }
    } catch (error) {
      if (generation === testGenerationRef.current) {
        const text = getAdminApiErrorMessage(error);
        setTestResult({ ok: false, message: text });
        announce(text);
      }
    } finally {
      if (generation === testGenerationRef.current) setTesting(false);
    }
  };

  const env = data?.environment || {};
  const envBadge = (
    <Badge tone="neutral" shape="rounded">
      {t('admin.opensearch.envForced', 'Set by the server')}
    </Badge>
  );
  const storageOptions = [
    {
      id: 'local',
      label: t('admin.opensearch.storage.local', 'In iHub'),
      help: t(
        'admin.opensearch.storage.localHelp',
        "Default. Notifications stay in iHub's own storage."
      )
    },
    {
      id: 'opensearch',
      label: t(
        'admin.opensearch.storage.opensearch',
        "In iFinder's notification center (OpenSearch)"
      ),
      help: t(
        'admin.opensearch.storage.opensearchHelp',
        "iHub writes its notifications into iFinder's notification indexes with the connection above, so people also see them in the iFinder search bar."
      ),
      preview: true
    },
    {
      id: 'ifinder',
      label: t('admin.opensearch.storage.ifinder', 'Through the iFinder API'),
      help: t(
        'admin.opensearch.storage.ifinderHelp',
        'Needs an iFinder release that can send notifications to single people over its API.'
      )
    }
  ];
  const available = id => data?.notifications?.options?.find(o => o.id === id)?.available;

  return (
    <div className="min-h-screen bg-sunken">
      <div className="border-b border-line bg-surface shadow-xs">
        <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
          <h1 className="text-3xl font-bold text-fg">
            {t('admin.opensearch.title', 'OpenSearch')}
          </h1>
          <p className="mt-2 text-fg-tertiary">
            {t(
              'admin.opensearch.description',
              "Connect iHub to an OpenSearch cluster, for example your iFinder's, and choose what iHub keeps there."
            )}
          </p>
        </div>
      </div>

      <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        {load.status !== 'ready' || !form ? (
          <AdminLoadGate load={load} resourceLabel={t('admin.opensearch.title', 'OpenSearch')}>
            {() => null}
          </AdminLoadGate>
        ) : (
          <>
            {message && (
              <p className={CALLOUT_CLASS[message.tone]} data-testid="opensearch-message">
                {message.text}
              </p>
            )}

            <section className={CARD_CLASS} aria-labelledby="opensearch-connection">
              <h2 id="opensearch-connection" className="text-lg font-semibold text-fg">
                {t('admin.opensearch.connection', 'Connection')}
              </h2>
              <p className={HELP_CLASS}>
                {t(
                  'admin.opensearch.connectionHelp',
                  'One connection for every feature that uses OpenSearch. The password and API key are stored encrypted.'
                )}
              </p>

              <div className="mt-4 space-y-4">
                <div>
                  <label htmlFor="opensearch-url" className={LABEL_CLASS}>
                    {t('admin.opensearch.url', 'URL')} {env.url && envBadge}
                  </label>
                  <input
                    id="opensearch-url"
                    type="url"
                    className={MONO_INPUT_CLASS}
                    placeholder="https://opensearch.example.internal:9200"
                    value={form.url}
                    disabled={env.url}
                    onChange={event => update('url', event.target.value)}
                  />
                </div>

                <fieldset>
                  <legend className={LABEL_CLASS}>
                    {t('admin.opensearch.authentication', 'Sign-in')}
                  </legend>
                  <div className="flex flex-wrap gap-x-6 gap-y-2">
                    {[
                      ['none', t('admin.opensearch.auth.none', 'None')],
                      ['basic', t('admin.opensearch.auth.basic', 'User and password')],
                      ['apiKey', t('admin.opensearch.auth.apiKey', 'API key')]
                    ].map(([id, label]) => (
                      <label key={id} className="flex items-center gap-2 text-sm text-fg-emphasis">
                        <input
                          type="radio"
                          name="opensearch-authentication"
                          className={RADIO_CLASS}
                          checked={form.authentication === id}
                          onChange={() => update('authentication', id)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>

                {form.authentication === 'basic' && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="opensearch-username" className={LABEL_CLASS}>
                        {t('admin.opensearch.username', 'User')} {env.username && envBadge}
                      </label>
                      <input
                        id="opensearch-username"
                        className={INPUT_CLASS}
                        autoComplete="off"
                        value={form.username}
                        disabled={env.username}
                        onChange={event => update('username', event.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="opensearch-password" className={LABEL_CLASS}>
                        {t('admin.opensearch.password', 'Password')} {env.password && envBadge}
                      </label>
                      <input
                        id="opensearch-password"
                        type="password"
                        className={INPUT_CLASS}
                        autoComplete="new-password"
                        placeholder={
                          form.password === SECRET_MARKER
                            ? t('admin.opensearch.secretSaved', 'Saved – type to replace')
                            : ''
                        }
                        value={form.password === SECRET_MARKER ? '' : form.password}
                        disabled={env.password}
                        onChange={event => updateSecret('password', event.target.value)}
                      />
                    </div>
                  </div>
                )}

                {form.authentication === 'apiKey' && (
                  <div>
                    <label htmlFor="opensearch-api-key" className={LABEL_CLASS}>
                      {t('admin.opensearch.apiKey', 'API key')} {env.apiKey && envBadge}
                    </label>
                    <input
                      id="opensearch-api-key"
                      type="password"
                      className={MONO_INPUT_CLASS}
                      autoComplete="off"
                      placeholder={
                        form.apiKey === SECRET_MARKER
                          ? t('admin.opensearch.secretSaved', 'Saved – type to replace')
                          : ''
                      }
                      value={form.apiKey === SECRET_MARKER ? '' : form.apiKey}
                      disabled={env.apiKey}
                      onChange={event => updateSecret('apiKey', event.target.value)}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    className={SECONDARY_BUTTON_CLASS}
                    onClick={() => void handleTest()}
                    disabled={testing || !form.url.trim()}
                    data-testid="opensearch-test"
                  >
                    <Icon
                      name="arrow-path"
                      className={`h-4 w-4 ${testing ? 'animate-spin' : ''}`}
                    />
                    {testing
                      ? t('admin.opensearch.testing', 'Testing…')
                      : t('admin.opensearch.test.button', 'Test connection')}
                  </button>
                </div>

                {testResult && (
                  <div
                    className={CALLOUT_CLASS[testResult.ok ? 'success' : 'danger']}
                    data-testid="opensearch-test-result"
                  >
                    {testResult.ok ? (
                      <>
                        <p className="font-medium">
                          {t(
                            'admin.opensearch.test.connected',
                            'Connected to {{name}} ({{distribution}} {{version}}) in {{ms}} ms.',
                            {
                              name: testResult.cluster.name || '–',
                              distribution:
                                testResult.cluster.distribution === 'opensearch'
                                  ? 'OpenSearch'
                                  : testResult.cluster.distribution,
                              version: testResult.cluster.version,
                              ms: testResult.durationMs
                            }
                          )}
                        </p>
                        <p className="mt-2">
                          {t('admin.opensearch.test.indexes', "iFinder's notification indexes:")}
                        </p>
                        <ul className="mt-1 space-y-1">
                          {testResult.indexes.map(index => (
                            <IndexLine key={index.role} index={index} />
                          ))}
                        </ul>
                      </>
                    ) : (
                      <p>{testResult.message || failureText(t, testResult.reason)}</p>
                    )}
                  </div>
                )}
              </div>
            </section>

            <section className={CARD_CLASS} aria-labelledby="opensearch-notifications">
              <h2 id="opensearch-notifications" className="text-lg font-semibold text-fg">
                {t('admin.opensearch.notifications', 'Where notifications are kept')}{' '}
                {env.notificationStorage && envBadge}
              </h2>
              <p className={HELP_CLASS}>
                {t(
                  'admin.opensearch.notificationsHelp',
                  'Applies right away, without a restart. Notifications stored before stay where they are and are not moved.'
                )}
              </p>
              {!notificationsOn && (
                <p className={`mt-3 ${CALLOUT_CLASS.info}`}>
                  {t(
                    'admin.opensearch.notificationsOff',
                    'The notification center is switched off. Turn it on under'
                  )}{' '}
                  <Link to="/admin/features" className="underline">
                    {t('admin.nav.features', 'Features')}
                  </Link>
                  .
                </p>
              )}

              <fieldset className="mt-4 space-y-3" disabled={env.notificationStorage}>
                <legend className="sr-only">
                  {t('admin.opensearch.notifications', 'Where notifications are kept')}
                </legend>
                {storageOptions.map(option => {
                  const isAvailable = available(option.id) !== false;
                  const inputId = `opensearch-storage-option-${option.id}`;
                  return (
                    <div
                      key={option.id}
                      className={`flex items-start gap-3 rounded-md border p-3 ${form.storage === option.id ? 'border-primary bg-primary-subtle' : 'border-line'} ${isAvailable ? '' : 'opacity-70'}`}
                      data-testid={`opensearch-storage-${option.id}`}
                    >
                      <input
                        id={inputId}
                        type="radio"
                        name="opensearch-storage"
                        className={`mt-1 ${RADIO_CLASS}`}
                        checked={form.storage === option.id}
                        disabled={!isAvailable}
                        aria-describedby={`${inputId}-help`}
                        onChange={() => update('storage', option.id)}
                      />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            htmlFor={inputId}
                            className={`text-sm font-medium text-fg ${isAvailable ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                          >
                            {option.label}
                          </label>
                          {option.preview && (
                            <Badge tone="info" shape="rounded">
                              {t('admin.features.preview', 'Preview')}
                            </Badge>
                          )}
                          {!isAvailable && (
                            <Badge tone="neutral" shape="rounded">
                              {t('admin.opensearch.notAvailable', 'Not available yet')}
                            </Badge>
                          )}
                        </div>
                        <p id={`${inputId}-help`} className="mt-0.5 text-sm text-fg-tertiary">
                          {option.help}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </fieldset>

              {form.storage === 'opensearch' && (
                <details className="mt-4">
                  <summary className="cursor-pointer text-sm font-medium text-fg-secondary">
                    {t('admin.opensearch.indexNames', 'Index names')}
                  </summary>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="opensearch-notifications-index" className={LABEL_CLASS}>
                        {t('admin.opensearch.notificationsIndex', 'Notifications')}
                      </label>
                      <input
                        id="opensearch-notifications-index"
                        className={MONO_INPUT_CLASS}
                        placeholder={data.notifications.defaultNotificationsIndex}
                        value={form.notificationsIndex}
                        onChange={event => update('notificationsIndex', event.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="opensearch-states-index" className={LABEL_CLASS}>
                        {t('admin.opensearch.statesIndex', 'Read and dismissed states')}
                      </label>
                      <input
                        id="opensearch-states-index"
                        className={MONO_INPUT_CLASS}
                        placeholder={data.notifications.defaultStatesIndex}
                        value={form.statesIndex}
                        onChange={event => update('statesIndex', event.target.value)}
                      />
                    </div>
                  </div>
                  <p className={HELP_CLASS}>
                    {t(
                      'admin.opensearch.indexNamesHelp',
                      "Leave empty for iFinder's names. Change them only if your iFinder uses other ones."
                    )}
                  </p>
                </details>
              )}
            </section>
          </>
        )}
      </div>

      <AdminSaveBar
        dirty={saved !== null && isDirty}
        saving={saving}
        onSave={() => void handleSave()}
        onDiscard={() => {
          setForm(saved);
          setTestResult(null);
          setMessage(null);
        }}
        message={message?.tone === 'danger' ? message.text : undefined}
      />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

export default AdminOpenSearchPage;

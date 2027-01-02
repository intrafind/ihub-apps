// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { useAuth } from '../../../../shared/contexts/AuthContext';
import { listCredentials } from '../../../../api/adminApi';
import { fetchModels } from '../../../../api/endpoints/models';
import {
  cancelImport,
  fetchSwitchOverAssistant,
  startImport
} from '../../../../api/switchOversAdminApi';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { isFullAdmin } from '../../utils/adminAccess';
import {
  CALLOUT_CLASS,
  CHECKBOX_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';
import { countLines } from './ReportLines';
import {
  JobProgress,
  PartLinks,
  assistantName,
  isActive,
  langOf,
  partsOf,
  switchOverError
} from './switchOverUi';

/** Which iHub model answers in place of each old one. */
function ModelChoices({ names, value, onChange }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [models, setModels] = useState([]);
  useEffect(() => {
    let wanted = true;
    fetchModels()
      .then(items => wanted && setModels(items))
      .catch(() => {});
    return () => {
      wanted = false;
    };
  }, []);
  return (
    <fieldset>
      <legend className="text-sm font-semibold text-fg-strong">
        {t('admin.switchOver.import.models')}
      </legend>
      <p className="mb-2 text-sm text-fg-muted">{t('admin.switchOver.import.modelsHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {names.map((name, index) => (
          <div key={name}>
            <label htmlFor={`${id}-${index}`} className={`${LABEL_CLASS} wrap-anywhere`}>
              {name}
            </label>
            <select
              id={`${id}-${index}`}
              className={INPUT_CLASS}
              value={value[name] || ''}
              onChange={event => onChange({ ...value, [name]: event.target.value })}
            >
              <option value="">{t('admin.switchOver.import.defaultModel')}</option>
              {models.map(model => (
                <option key={model.id} value={model.id}>
                  {getLocalizedContent(model.name, i18n.language) || model.id}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Stored credentials for the connections that need a sign-in; full admins only. The address of a
 * connection comes from the export, so it stands with each choice.
 */
function CredentialChoices({ runId, keys, language, value, onChange }) {
  const { t } = useTranslation();
  const id = useId();
  const [loaded, setLoaded] = useState(null);
  const wantedKeys = keys.join('\n');
  useEffect(() => {
    let wanted = true;
    Promise.all([
      listCredentials(),
      Promise.all(wantedKeys.split('\n').map(key => fetchSwitchOverAssistant(runId, key)))
    ])
      .then(([credentials, assistants]) => {
        const connections = assistants.flatMap(({ key, integrations }) =>
          integrations
            .filter(({ signIn }) => signIn !== 'none')
            .map(integration => ({ ...integration, assistant: key }))
        );
        if (wanted) setLoaded({ credentials, connections });
      })
      .catch(() => wanted && setLoaded({ credentials: [], connections: [] }));
    return () => {
      wanted = false;
    };
  }, [runId, wantedKeys]);

  if (!loaded || loaded.connections.length === 0) return null;
  return (
    <fieldset>
      <legend className="text-sm font-semibold text-fg-strong">
        {t('admin.switchOver.import.credentials')}
      </legend>
      <p className="mb-2 text-sm text-fg-muted">{t('admin.switchOver.import.credentialsHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {loaded.connections.map((connection, index) => (
          <div key={connection.id}>
            <label htmlFor={`${id}-${index}`} className={`${LABEL_CLASS} wrap-anywhere`}>
              {getLocalizedContent(connection.name, language) || connection.id}
            </label>
            <select
              id={`${id}-${index}`}
              className={INPUT_CLASS}
              value={value[connection.id]?.credential || ''}
              disabled={!connection.host}
              aria-describedby={`${id}-${index}-host`}
              onChange={event =>
                onChange({
                  ...value,
                  [connection.id]: event.target.value && {
                    credential: event.target.value,
                    host: connection.host,
                    assistant: connection.assistant
                  }
                })
              }
            >
              <option value="">{t('admin.switchOver.import.noCredential')}</option>
              {loaded.credentials.map(credential => (
                <option key={credential.id} value={credential.id}>
                  {credential.id}
                </option>
              ))}
            </select>
            <p id={`${id}-${index}-host`} className="mt-1 text-sm text-fg-muted wrap-anywhere">
              {connection.host
                ? t('admin.switchOver.import.leadsTo', { host: connection.host })
                : t('admin.switchOver.import.leadsNowhere')}
            </p>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

/** What the last import did, one line per assistant that failed or never started. */
function ImportResult({ run, job }) {
  const { t, i18n } = useTranslation();
  const connections = job.assistants.flatMap(({ integrationIds = [] }) => integrationIds);
  const earlier = job.assistants.flatMap(entry => partsOf(entry.earlier || {}));
  const names = new Map(run.assistants.map(assistant => [assistant.key, assistant]));
  const done = job.assistants.filter(({ state }) => state === 'done').length;
  const rest = job.assistants.filter(({ state }) => state !== 'done');
  return (
    <div
      className={rest.length > 0 ? CALLOUT_CLASS.warning : CALLOUT_CLASS.success}
      data-testid="switch-over-import-result"
    >
      <p className="font-medium">
        {t('admin.switchOver.import.result', { count: job.assistants.length, done })}
      </p>
      {done > 0 && <p>{t('admin.switchOver.import.switchedOff')}</p>}
      {connections.length > 0 && (
        <div className="mt-2">
          <p>{t('admin.switchOver.import.connectionsOff', { count: connections.length })}</p>
          <PartLinks parts={connections.map(id => ({ type: 'integration', id }))} />
        </div>
      )}
      {earlier.length > 0 && (
        <div className="mt-2">
          <p>{t('admin.switchOver.import.earlier')}</p>
          <PartLinks parts={earlier} />
        </div>
      )}
      {rest.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 wrap-anywhere">
          {rest.map(entry => (
            <li key={entry.key}>
              {assistantName(names.get(entry.key), t)}:{' '}
              {entry.error ? (
                <span lang={langOf('en', i18n.language)}>{entry.error}</span>
              ) : (
                t('admin.switchOver.import.notStarted')
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const withValues = choices =>
  Object.fromEntries(Object.entries(choices).filter(([, value]) => value));

/**
 * The import, below the losses: it says once more how much is lost and asks
 * for a tick before the button works.
 *
 * @param {Object} props
 * @param {Object} props.run - The switch-over
 * @param {Object[]} props.chosen - The chosen assistants
 * @param {Object[]} props.lines - Report lines of the chosen assistants and the export
 * @param {Object|null} props.job - The last import
 * @param {(job: Object) => void} props.onJob - An import was started or stopped
 */
export default function ImportPanel({ run, chosen, lines, job, onJob }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const announce = useAnnounce();
  const [models, setModels] = useState({});
  const [credentials, setCredentials] = useState({});
  const [readFor, setReadFor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const fullAdmin = isFullAdmin(user);
  const keys = chosen.map(({ key }) => key);
  // The admin sees which key goes where before anything is sent.
  const sent = Object.entries(credentials).filter(
    ([, choice]) => choice && keys.includes(choice.assistant)
  );
  const selection = JSON.stringify([keys, sent]);
  const { lost, manual } = useMemo(() => countLines(lines), [lines]);
  const mustRead = lost + manual + sent.length > 0;
  // A tick stands for the choice it was made for: another choice loses other things.
  const read = readFor === selection;
  const oldModels = [...new Set(chosen.map(({ model }) => model).filter(Boolean))];
  const withConnections = chosen.filter(({ integrations }) => integrations > 0);

  const act = async request => {
    setBusy(true);
    setError(null);
    try {
      onJob(await request());
    } catch (failure) {
      const text = switchOverError(failure, t, i18n.language);
      setError(text);
      announce(text);
    } finally {
      setBusy(false);
    }
  };

  const start = event => {
    event.preventDefault();
    if (keys.length === 0 || (mustRead && !read)) return;
    void act(async () => {
      const started = await startImport(run.id, {
        assistants: keys,
        models: withValues(Object.fromEntries(oldModels.map(name => [name, models[name]]))),
        ...(fullAdmin &&
          withConnections.length > 0 && {
            credentials: Object.fromEntries(
              sent.map(([id, { credential, host }]) => [id, { credential, host }])
            )
          })
      });
      announce(t('admin.switchOver.import.started'));
      return started;
    });
  };

  if (isActive(job)) {
    return (
      <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
        <JobProgress
          job={job}
          label={t('admin.switchOver.import.progress')}
          text={t('admin.switchOver.import.progressText', job.progress)}
        />
        {error && <div className={CALLOUT_CLASS.danger}>{error}</div>}
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          disabled={busy || job.cancelRequested}
          onClick={() => act(() => cancelImport(run.id, job.id))}
        >
          {t('admin.switchOver.import.stop')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {job && <ImportResult run={run} job={job} />}
      {run.leftovers?.length > 0 && (
        <div className={CALLOUT_CLASS.warning} data-testid="switch-over-leftovers">
          <p>{t('admin.switchOver.import.leftovers')}</p>
          <PartLinks parts={run.leftovers} />
        </div>
      )}
      {keys.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('admin.switchOver.import.chooseFirst')}</p>
      ) : (
        <form
          onSubmit={start}
          className="space-y-5 rounded-lg border border-line bg-surface p-4"
          data-testid="switch-over-import"
        >
          {oldModels.length > 0 && (
            <ModelChoices names={oldModels} value={models} onChange={setModels} />
          )}
          {withConnections.length > 0 &&
            (fullAdmin ? (
              <CredentialChoices
                runId={run.id}
                keys={withConnections.map(({ key }) => key)}
                language={run.language}
                value={credentials}
                onChange={setCredentials}
              />
            ) : (
              <div className={CALLOUT_CLASS.info}>
                {t('admin.switchOver.import.needsFullAdmin')}
              </div>
            ))}
          <p className="text-sm text-fg">{t('admin.switchOver.import.what')}</p>
          {mustRead && (
            <div className={lost > 0 ? CALLOUT_CLASS.danger : CALLOUT_CLASS.warning}>
              <p className="font-semibold">
                {[
                  lost > 0 && t('admin.switchOver.import.lost', { count: lost }),
                  manual > 0 && t('admin.switchOver.import.manual', { count: manual })
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
              {sent.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 wrap-anywhere">
                  {sent.map(([id, { credential, host }]) => (
                    <li key={id}>{t('admin.switchOver.import.sendsTo', { credential, host })}</li>
                  ))}
                </ul>
              )}
              <label className="mt-2 flex items-start gap-2">
                <input
                  type="checkbox"
                  className={`${CHECKBOX_CLASS} mt-0.5`}
                  checked={read}
                  onChange={event => setReadFor(event.target.checked ? selection : null)}
                />
                {t(
                  sent.length > 0
                    ? 'admin.switchOver.import.readWithCredentials'
                    : 'admin.switchOver.import.read'
                )}
              </label>
            </div>
          )}
          {error && <div className={CALLOUT_CLASS.danger}>{error}</div>}
          <button
            type="submit"
            className={PRIMARY_BUTTON_CLASS}
            disabled={busy || (mustRead && !read)}
          >
            {t('admin.switchOver.import.submit', { count: keys.length })}
          </button>
        </form>
      )}
    </div>
  );
}

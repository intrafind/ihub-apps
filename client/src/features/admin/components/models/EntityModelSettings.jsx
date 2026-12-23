// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import {
  fetchEntityCatalogue,
  fetchEntityModelFiles,
  installEntityModelFiles
} from '../../../../api/entityModelsAdminApi';
import { ENTITY_KINDS } from '../../../../../../shared/guardrails/kinds.js';
import {
  ENTITY_MODEL_FILES,
  MAX_BROWSER_MODEL_BYTES
} from '../../../../../../shared/guardrails/entityModels.js';
import LinesTextarea from '../LinesTextarea';
import {
  CALLOUT_CLASS,
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';

/** How often the state of the files is read again while they install. */
const POLL_MS = 2000;

/** "118 MB". */
const megabytes = (bytes, language) =>
  Number.isFinite(bytes)
    ? `${Math.max(1, Math.round(bytes / 1_000_000)).toLocaleString(language)} MB`
    : null;

/** Why an install failed, by the code the server records. */
const INSTALL_ERRORS = {
  CHECKSUM_MISMATCH:
    'A file differs from the one iHub expects, so nothing was installed. Try again later.',
  SIZE_MISMATCH:
    'A file has another size than iHub expects, so nothing was installed. Try again later.',
  DOWNLOAD_FAILED: 'The download failed. Check the proxy settings and try again.',
  WRITE_FAILED: 'The files could not be stored. Check the free disk space and try again.'
};

const hasText = value =>
  Boolean(value) && Object.values(value).some(text => String(text || '').trim());

/** The model's entity types and the kinds they count as, as rows the admin edits. */
const rowsOf = kinds => Object.entries(kinds || {});
const kindsOf = rows =>
  Object.fromEntries(
    rows.filter(([type, kind]) => type.trim() && kind).map(([t, k]) => [t.trim(), k])
  );

/**
 * Where the files of a saved model stand, with its install (`onnx` models).
 */
function EntityModelFiles({ modelId, catalogueId }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [files, setFiles] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setFiles(await fetchEntityModelFiles(modelId));
      setError(null);
    } catch (loadError) {
      setError(getAdminApiErrorMessage(loadError, t));
    }
  }, [modelId, t]);

  useEffect(() => {
    load();
  }, [load]);

  const installing = files?.state === 'installing';
  useEffect(() => {
    if (!installing) return undefined;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [installing, load]);

  const install = async () => {
    setBusy(true);
    try {
      await installEntityModelFiles(modelId);
      announce(
        t('admin.models.entities.installStarted', 'Downloading the files. You can leave this page.')
      );
      await load();
    } catch (installError) {
      setError(getAdminApiErrorMessage(installError, t));
    } finally {
      setBusy(false);
    }
  };

  const progress = files?.progress;
  const percent =
    progress?.totalBytes > 0 ? Math.floor((progress.bytes / progress.totalBytes) * 100) : 0;
  // The install reads the saved model: a catalogue entry chosen but not saved is not offered yet.
  const canInstall =
    files?.installable && (files.state === 'missing' || files.state === 'failed') && !busy;

  return (
    <div className="space-y-2" data-testid="entity-model-files">
      <p className={LABEL_CLASS}>{t('admin.models.entities.files', 'Model files')}</p>
      {files?.state === 'installed' && (
        <p className="text-sm text-fg-secondary">
          {t('admin.models.entities.filesInstalled', 'Installed ({{size}}).', {
            size: megabytes(files.bytes, i18n.language)
          })}
        </p>
      )}
      {installing && (
        <div className="space-y-1">
          <p className="text-sm text-fg-secondary">
            {t('admin.models.entities.filesInstalling', 'Downloading and checking: {{percent}} %', {
              percent
            })}
          </p>
          <progress
            className="w-full"
            max={100}
            value={percent}
            aria-label={t('admin.models.entities.progress', 'Download')}
          />
        </div>
      )}
      {files?.state === 'failed' && (
        <p className={CALLOUT_CLASS.danger}>
          {t(
            `admin.models.entities.installError.${INSTALL_ERRORS[files.error] ? files.error : 'DOWNLOAD_FAILED'}`,
            INSTALL_ERRORS[files.error] || INSTALL_ERRORS.DOWNLOAD_FAILED
          )}
        </p>
      )}
      {files?.state === 'incomplete' && (
        <p className={CALLOUT_CLASS.warning}>
          {t(
            'admin.models.entities.filesIncomplete',
            'The folder contents/data/entity-models/{{id}}/ lacks some of {{files}}. Add them, or delete the folder on the server to install the files again.',
            { files: ENTITY_MODEL_FILES.join(', '), id: modelId }
          )}
        </p>
      )}
      {files?.state === 'missing' && (
        <p className="text-sm text-fg-secondary">
          {files.installable
            ? t(
                'admin.models.entities.filesMissingCatalogue',
                'Not installed yet. Install downloads {{size}} from the model page and checks every file against the checksum iHub pins.',
                { size: megabytes(files.totalBytes, i18n.language) }
              )
            : t(
                'admin.models.entities.filesMissingPlace',
                'Not there yet. Place {{files}} in the folder contents/data/entity-models/{{id}}/ on the server.',
                { files: ENTITY_MODEL_FILES.join(', '), id: modelId }
              )}
        </p>
      )}
      {!files?.installable && catalogueId && files && files.state !== 'installed' && (
        <p className={HELP_CLASS}>
          {t(
            'admin.models.entities.saveFirst',
            'Save the model first: the install reads the saved model.'
          )}
        </p>
      )}
      {canInstall && (
        <button
          type="button"
          className={PRIMARY_BUTTON_CLASS}
          onClick={install}
          data-testid="entity-model-install"
        >
          {files.state === 'failed'
            ? t('admin.models.entities.retry', 'Try again')
            : t('admin.models.entities.install', 'Install files')}
        </button>
      )}
      {files?.usedBy?.length > 0 && (
        <p className={HELP_CLASS}>
          {t('admin.models.entities.usedBy', 'Used by guardrails: {{ids}}', {
            ids: files.usedBy.join(', ')
          })}
        </p>
      )}
      {error && <p className={CALLOUT_CLASS.danger}>{error}</p>}
    </div>
  );
}

/**
 * The settings of an entity model (`modelType: "entities"`, #4434): the
 * catalogue entry it starts from, which of its entity types is which kind,
 * how sure it must be, where it runs, its licence, and its files.
 *
 * @param {Object} props
 * @param {Object} props.model - The model as the form holds it
 * @param {(model: Object) => void} props.onChange
 * @param {boolean} props.isNewModel
 */
export default function EntityModelSettings({ model, onChange, isNewModel }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const settings = model.entities || { kinds: {} };
  const runsInIhub = model.provider === 'onnx';
  const [catalogue, setCatalogue] = useState(null);
  const [rows, setRows] = useState(() => rowsOf(settings.kinds));

  // Another source of the kinds (a catalogue entry, the JSON editor) replaces the rows.
  const kindsKey = JSON.stringify(settings.kinds || {});
  const [shownKey, setShownKey] = useState(kindsKey);
  if (kindsKey !== shownKey && kindsKey !== JSON.stringify(kindsOf(rows))) {
    setShownKey(kindsKey);
    setRows(rowsOf(settings.kinds));
  }

  useEffect(() => {
    if (!runsInIhub) return undefined;
    let cancelled = false;
    fetchEntityCatalogue()
      .then(items => {
        if (!cancelled) setCatalogue(items);
      })
      .catch(() => {
        if (!cancelled) setCatalogue([]);
      });
    return () => {
      cancelled = true;
    };
  }, [runsInIhub]);

  const setSettings = patch => {
    const next = { ...settings, ...patch };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
        delete next[key];
      }
    }
    onChange({ ...model, entities: next });
  };

  const setRowsAndKinds = next => {
    setRows(next);
    const kinds = kindsOf(next);
    setShownKey(JSON.stringify(kinds));
    setSettings({ kinds });
  };

  const chooseCatalogue = catalogueId => {
    if (!catalogueId) {
      const { catalogueId: _dropped, ...rest } = settings;
      onChange({ ...model, entities: rest });
      return;
    }
    const item = (catalogue || []).find(entry => entry.id === catalogueId);
    if (!item) return;
    const template = item.model;
    onChange({
      ...model,
      id: isNewModel && !model.id ? template.id : model.id,
      name: hasText(model.name) ? model.name : template.name,
      description: hasText(model.description) ? model.description : template.description,
      entities: { ...template.entities }
    });
  };

  const number = value => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const integer = value => {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) ? parsed : undefined;
  };
  const chosen = (catalogue || []).find(entry => entry.id === settings.catalogueId) || null;
  const usedKinds = new Set(rows.map(([, kind]) => kind));

  return (
    <fieldset className="space-y-5" data-testid="entity-model-settings">
      <legend className="text-base font-medium text-fg">
        {t('admin.models.entities.title', 'Entity model')}
      </legend>
      <p className={HELP_CLASS}>
        {t(
          'admin.models.entities.intro',
          'Finds names, addresses, organisations and dates of birth for guardrails. Nobody chats with it, and it is offered in no model list of the chat. A guardrail uses it with "Add an entity model".'
        )}
      </p>

      {runsInIhub && (
        <div>
          <label htmlFor={`${id}-catalogue`} className={LABEL_CLASS}>
            {t('admin.models.entities.catalogue', 'Model from the catalogue')}
          </label>
          <select
            id={`${id}-catalogue`}
            className={INPUT_CLASS}
            value={settings.catalogueId || ''}
            onChange={event => chooseCatalogue(event.target.value)}
            aria-describedby={`${id}-catalogue-help`}
            data-testid="entity-model-catalogue"
          >
            <option value="">
              {t('admin.models.entities.catalogueNone', 'None: I place the files myself')}
            </option>
            {(catalogue || []).map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.name} ({megabytes(entry.bytes, i18n.language)})
              </option>
            ))}
            {settings.catalogueId && catalogue && !chosen && (
              <option value={settings.catalogueId}>{settings.catalogueId}</option>
            )}
          </select>
          <p id={`${id}-catalogue-help`} className={HELP_CLASS}>
            {chosen
              ? t(
                  'admin.models.entities.catalogueChosen',
                  'Licence {{licence}}, trained on {{count}} data sets that allow commercial use. iHub downloads the files only when you install them.',
                  {
                    licence: chosen.licence?.model || '-',
                    count: chosen.licence?.trainingData?.length || 0
                  }
                )
              : t(
                  'admin.models.entities.catalogueHelp',
                  'iHub offers models whose licence and training data allow commercial use. The licence of a model you place yourself is your decision.'
                )}
          </p>
        </div>
      )}

      <div>
        <p className={LABEL_CLASS}>{t('admin.models.entities.kinds', 'Entity types')}</p>
        <p className={HELP_CLASS}>
          {t(
            'admin.models.entities.kindsHelp',
            'Which of the model’s entity types counts as which kind. Types not listed are ignored.'
          )}
        </p>
        <div className="mt-2 space-y-2">
          {rows.map(([type, kind], index) => (
            <div
              key={index}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,12rem)_auto] items-center gap-2"
            >
              <input
                type="text"
                className={`${INPUT_CLASS} font-mono`}
                value={type}
                maxLength={100}
                placeholder="PERSON"
                aria-label={t('admin.models.entities.kindType', 'Entity type of the model')}
                onChange={event =>
                  setRowsAndKinds(
                    rows.map((row, at) => (at === index ? [event.target.value, row[1]] : row))
                  )
                }
              />
              <select
                className={INPUT_CLASS}
                value={kind}
                aria-label={t('admin.models.entities.kindKind', 'Counts as')}
                onChange={event =>
                  setRowsAndKinds(
                    rows.map((row, at) => (at === index ? [row[0], event.target.value] : row))
                  )
                }
              >
                {[...new Set([...ENTITY_KINDS, kind])].filter(Boolean).map(each => (
                  <option key={each} value={each}>
                    {t(`guardrails.kindNames.${each}`, each)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={SECONDARY_BUTTON_CLASS}
                onClick={() => setRowsAndKinds(rows.filter((_, at) => at !== index))}
                aria-label={t('admin.models.entities.kindRemove', 'Remove this entity type')}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="text-sm text-primary-fg hover:underline"
            onClick={() =>
              setRows([
                ...rows,
                ['', ENTITY_KINDS.find(kind => !usedKinds.has(kind)) || ENTITY_KINDS[0]]
              ])
            }
          >
            {t('admin.models.entities.kindAdd', '+ Add an entity type')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor={`${id}-score`} className={LABEL_CLASS}>
            {t('admin.models.entities.minScore', 'Minimum confidence')}
          </label>
          <input
            id={`${id}-score`}
            type="number"
            className={INPUT_CLASS}
            min={0}
            max={1}
            step={0.05}
            value={settings.minScore ?? ''}
            onChange={event => setSettings({ minScore: number(event.target.value) })}
          />
        </div>
        {runsInIhub ? (
          <>
            <div>
              <label htmlFor={`${id}-tokens`} className={LABEL_CLASS}>
                {t('admin.models.entities.maxTokens', 'Tokens per window')}
              </label>
              <input
                id={`${id}-tokens`}
                type="number"
                className={INPUT_CLASS}
                min={16}
                max={4096}
                placeholder="512"
                value={settings.maxTokens ?? ''}
                onChange={event => setSettings({ maxTokens: integer(event.target.value) })}
              />
            </div>
            <div>
              <label htmlFor={`${id}-threads`} className={LABEL_CLASS}>
                {t('admin.models.entities.threads', 'CPU cores')}
              </label>
              <input
                id={`${id}-threads`}
                type="number"
                className={INPUT_CLASS}
                min={1}
                max={64}
                placeholder="2"
                value={settings.runtime?.threads ?? ''}
                onChange={event => {
                  const runtime = { ...settings.runtime, threads: integer(event.target.value) };
                  if (runtime.threads === undefined) delete runtime.threads;
                  setSettings({ runtime: Object.keys(runtime).length ? runtime : undefined });
                }}
              />
            </div>
            <div>
              <label htmlFor={`${id}-device`} className={LABEL_CLASS}>
                {t('admin.models.entities.device', 'Runs on')}
              </label>
              <select
                id={`${id}-device`}
                className={INPUT_CLASS}
                value={settings.runtime?.device || 'cpu'}
                onChange={event =>
                  setSettings({ runtime: { ...settings.runtime, device: event.target.value } })
                }
              >
                <option value="cpu">{t('admin.models.entities.deviceCpu', 'CPU')}</option>
                <option value="gpu">
                  {t('admin.models.entities.deviceGpu', 'GPU (CUDA), when there is one')}
                </option>
              </select>
            </div>
          </>
        ) : (
          <div>
            <label htmlFor={`${id}-chars`} className={LABEL_CLASS}>
              {t('admin.models.entities.maxChars', 'Characters per request')}
            </label>
            <input
              id={`${id}-chars`}
              type="number"
              className={INPUT_CLASS}
              min={200}
              max={100000}
              placeholder="2000"
              value={settings.maxChars ?? ''}
              onChange={event => setSettings({ maxChars: integer(event.target.value) })}
            />
          </div>
        )}
      </div>

      {runsInIhub && (
        <div>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="checkbox"
              className={`${CHECKBOX_CLASS} mt-0.5`}
              checked={settings.browser === true}
              aria-describedby={`${id}-browser-help`}
              onChange={event => setSettings({ browser: event.target.checked || undefined })}
              data-testid="entity-model-browser"
            />
            {t('admin.models.entities.browser', 'Also offer it to browsers')}
          </label>
          <p id={`${id}-browser-help`} className={HELP_CLASS}>
            {t(
              'admin.models.entities.browserHelp',
              'Guardrails with the check in the browser can then find names while a message is typed. The files may have {{size}} together. If several models are offered, browsers use the first by ID. Needs the feature "Find names in the browser".',
              { size: megabytes(MAX_BROWSER_MODEL_BYTES, i18n.language) }
            )}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-languages`} className={LABEL_CLASS}>
            {t('admin.models.entities.languages', 'Languages (one code per line)')}
          </label>
          <LinesTextarea
            id={`${id}-languages`}
            className={`${INPUT_CLASS} font-mono`}
            rows={2}
            lines={settings.languages || []}
            onLines={lines =>
              setSettings({
                languages: lines.map(line => line.trim().toLowerCase()).filter(Boolean)
              })
            }
          />
        </div>
        <div>
          <label htmlFor={`${id}-source`} className={LABEL_CLASS}>
            {t('admin.models.entities.source', 'Model page')}
          </label>
          <input
            id={`${id}-source`}
            type="url"
            className={INPUT_CLASS}
            value={settings.source || ''}
            onChange={event => setSettings({ source: event.target.value.trim() })}
          />
        </div>
        <div>
          <label htmlFor={`${id}-licence`} className={LABEL_CLASS}>
            {t('admin.models.entities.licence', 'Licence of the model')}
          </label>
          <input
            id={`${id}-licence`}
            type="text"
            className={INPUT_CLASS}
            maxLength={200}
            value={settings.licence?.model || ''}
            onChange={event => {
              const licence = { ...settings.licence, model: event.target.value };
              setSettings({ licence: licence.model || licence.trainingData ? licence : undefined });
            }}
          />
        </div>
        <div>
          <label htmlFor={`${id}-data`} className={LABEL_CLASS}>
            {t('admin.models.entities.trainingData', 'Training data (one per line)')}
          </label>
          <LinesTextarea
            id={`${id}-data`}
            className={INPUT_CLASS}
            rows={3}
            lines={settings.licence?.trainingData || []}
            onLines={lines => {
              const licence = { model: '', ...settings.licence, trainingData: lines.slice(0, 20) };
              if (!licence.trainingData.length) delete licence.trainingData;
              setSettings({ licence });
            }}
          />
        </div>
      </div>

      {runsInIhub &&
        (isNewModel ? (
          <p className={HELP_CLASS}>
            {t(
              'admin.models.entities.filesAfterSave',
              'Save the model once to install its files or to see whether they are there.'
            )}
          </p>
        ) : (
          <EntityModelFiles modelId={model.id} catalogueId={settings.catalogueId} />
        ))}
    </fieldset>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import {
  CALLOUT_CLASS,
  DANGER_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import {
  fetchEntityModels,
  installEntityModel,
  removeEntityModel
} from '../../../api/guardrailsAdminApi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';

/** How often the page asks for the state while a model installs. */
const POLL_MS = 2000;

/** "118 MB": the size of a model's files. */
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

const STATE_TEXT = {
  available: 'Not installed',
  installing: 'Installing',
  installed: 'Installed',
  failed: 'Install failed',
  missing: 'Missing'
};

const ORIGIN_TEXT = {
  catalogue: 'Offered by iHub',
  placed: 'Placed by hand',
  service: 'NER service',
  missing: 'Not found'
};

const STATE_STYLE = {
  installed: 'bg-success-subtle text-success',
  installing: 'bg-info-subtle text-info',
  failed: 'bg-danger-subtle text-danger',
  missing: 'bg-warning-subtle text-warning',
  available: 'bg-surface-muted text-fg-muted'
};

function StateBadge({ state }) {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
        STATE_STYLE[state] || STATE_STYLE.available
      }`}
    >
      {t(`admin.guardrails.entityModels.state.${state}`, STATE_TEXT[state] || state)}
    </span>
  );
}

/**
 * Admin → Guardrails → Entity models (`/admin/guardrails/entity-models`,
 * #4434 slice 4): the models iHub offers to download, with their licences,
 * and the models placed by hand. A model is downloaded, checked against the
 * checksums iHub pins, and only then used by guardrails.
 */
export default function AdminGuardrailEntityModelsPage() {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [models, setModels] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [removing, setRemoving] = useState(null);

  const say = next => {
    setNotice(next);
    if (next?.text) announce(next.text);
  };

  const load = useCallback(async () => {
    try {
      setModels(await fetchEntityModels());
      setLoadError(null);
    } catch (error) {
      setLoadError(getAdminApiErrorMessage(error, t));
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  const installing = (models || []).some(model => model.state === 'installing');
  useEffect(() => {
    if (!installing) return undefined;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [installing, load]);

  const install = async model => {
    setBusy(model.id);
    try {
      await installEntityModel(model.id);
      say({
        type: 'info',
        text: t('admin.guardrails.entityModels.installStarted', {
          name: model.name,
          defaultValue: 'Downloading {{name}}. You can leave this page.'
        })
      });
      await load();
    } catch (error) {
      say({ type: 'danger', text: getAdminApiErrorMessage(error, t) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    const model = removing;
    setRemoving(null);
    if (!model) return;
    setBusy(model.id);
    try {
      await removeEntityModel(model.id);
      say({
        type: 'success',
        text: t('admin.guardrails.entityModels.removed', {
          name: model.name,
          defaultValue: '{{name}} was removed.'
        })
      });
      await load();
    } catch (error) {
      say({ type: 'danger', text: getAdminApiErrorMessage(error, t) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-guardrail-entity-models"
    >
      <nav
        aria-label={t('admin.docs.breadcrumb', 'Breadcrumb')}
        className="mb-2 flex gap-2 text-sm"
      >
        <Link to="/admin/guardrails" className="text-fg-muted hover:underline">
          {t('admin.nav.guardrails', 'Guardrails')}
        </Link>
      </nav>
      <h1 className="text-2xl font-bold text-fg-strong">
        {t('admin.guardrails.entityModels.title', 'Entity models')}
      </h1>
      <p className="mt-1 mb-6 max-w-3xl text-sm text-fg-muted">
        {t(
          'admin.guardrails.entityModels.subtitle',
          'Models that find names, addresses, organisations and dates of birth in text, on this server. A guardrail uses one with "Add an entity model". iHub downloads a model only when you install it, and checks every file against a pinned checksum.'
        )}
      </p>

      {notice && (
        <div className={`${CALLOUT_CLASS[notice.type] || CALLOUT_CLASS.info} mb-4`}>
          {notice.text}
        </div>
      )}

      {loadError && !models ? (
        <AdminLoadError
          framed={false}
          title={t('admin.guardrails.entityModels.loadError', 'The models could not be loaded')}
          message={loadError}
          action={{ label: t('common.retry', 'Retry'), onClick: load }}
        />
      ) : !models ? (
        <AdminPageSkeleton rows={2} hasHeader={false} />
      ) : (
        <ul
          className="space-y-4"
          aria-label={t('admin.guardrails.entityModels.title', 'Entity models')}
        >
          {models.map(model => {
            const size = megabytes(model.bytes, i18n.language);
            const progress =
              model.state === 'installing' && model.progress?.totalBytes
                ? Math.floor((model.progress.bytes / model.progress.totalBytes) * 100)
                : null;
            return (
              <li
                key={model.id}
                className="rounded-lg border border-line bg-surface p-4"
                data-testid={`entity-model-${model.id}`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-fg-strong">{model.name}</h2>
                      <StateBadge state={model.state} />
                    </div>
                    <p className="mt-1 text-sm text-fg-muted">
                      {[
                        model.kinds?.length
                          ? model.kinds
                              .map(kind => t(`guardrails.kindNames.${kind}`, kind))
                              .join(', ')
                          : null,
                        size,
                        model.languages?.length ? model.languages.join(', ').toUpperCase() : null,
                        t(
                          `admin.guardrails.entityModels.origin.${model.origin}`,
                          ORIGIN_TEXT[model.origin] || model.origin
                        )
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {model.licence?.model && (
                      <p className="mt-1 text-sm text-fg">
                        {t('admin.guardrails.entityModels.licence', {
                          licence: model.licence.model,
                          defaultValue: 'Licence: {{licence}}'
                        })}
                        {model.source && (
                          <>
                            {' · '}
                            <a
                              href={model.source}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-link hover:underline"
                            >
                              {t('admin.guardrails.entityModels.source', 'Model page')}
                            </a>
                          </>
                        )}
                      </p>
                    )}
                    {model.licence?.trainingData?.length > 0 && (
                      <details className="mt-1 text-sm">
                        <summary className="cursor-pointer text-fg-muted">
                          {t('admin.guardrails.entityModels.trainingData', {
                            count: model.licence.trainingData.length,
                            defaultValue: 'Trained on {{count}} data sets'
                          })}
                        </summary>
                        <ul className="mt-1 list-disc pl-5 text-fg-muted">
                          {model.licence.trainingData.map(entry => (
                            <li key={entry}>{entry}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {model.usedBy?.length > 0 && (
                      <p className="mt-1 text-sm text-fg-muted">
                        {t('admin.guardrails.entityModels.usedBy', {
                          count: model.usedBy.length,
                          defaultValue: 'Used by {{count}} guardrails'
                        })}
                        {': '}
                        {model.usedBy.map((id, index) => (
                          <span key={id}>
                            {index > 0 && ', '}
                            <Link
                              to={`/admin/guardrails/${encodeURIComponent(id)}`}
                              className="text-link hover:underline"
                            >
                              {id}
                            </Link>
                          </span>
                        ))}
                      </p>
                    )}
                    {model.state === 'failed' && (
                      <p className="mt-1 text-sm text-danger">
                        {t(
                          `admin.guardrails.entityModels.error.${
                            INSTALL_ERRORS[model.error] ? model.error : 'DOWNLOAD_FAILED'
                          }`,
                          INSTALL_ERRORS[model.error] || INSTALL_ERRORS.DOWNLOAD_FAILED
                        )}
                      </p>
                    )}
                    {model.state === 'missing' && (
                      <p className="mt-1 text-sm text-warning">
                        {t(
                          'admin.guardrails.entityModels.missingHelp',
                          'A guardrail names this model, but it is not installed. The guardrail fails as set under "If the check fails or runs out of time".'
                        )}
                      </p>
                    )}
                    {progress !== null && (
                      <div className="mt-2 max-w-md">
                        <div
                          className="h-2 w-full overflow-hidden rounded bg-surface-muted"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={progress}
                          aria-label={t('admin.guardrails.entityModels.progress', 'Download')}
                        >
                          <div className="h-2 bg-primary" style={{ width: `${progress}%` }} />
                        </div>
                        <p className="mt-1 text-xs text-fg-muted">{progress} %</p>
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {(model.state === 'available' || model.state === 'failed') &&
                      model.origin === 'catalogue' && (
                        <button
                          type="button"
                          className={PRIMARY_BUTTON_CLASS}
                          disabled={busy === model.id}
                          onClick={() => install(model)}
                          data-testid={`entity-model-install-${model.id}`}
                        >
                          <Icon name="arrow-down-tray" size="sm" />
                          {model.state === 'failed'
                            ? t('admin.guardrails.entityModels.retry', 'Try again')
                            : t('admin.guardrails.entityModels.install', 'Install')}
                        </button>
                      )}
                    {(model.state === 'installed' || model.state === 'failed') && (
                      <button
                        type="button"
                        className={
                          model.state === 'failed' ? SECONDARY_BUTTON_CLASS : DANGER_BUTTON_CLASS
                        }
                        disabled={busy === model.id || model.usedBy?.length > 0}
                        title={
                          model.usedBy?.length > 0
                            ? t(
                                'admin.guardrails.entityModels.inUse',
                                'Guardrails use this model. Change them first.'
                              )
                            : undefined
                        }
                        onClick={() =>
                          model.state === 'failed' ? removeFailed(model) : setRemoving(model)
                        }
                      >
                        <Icon name="trash" size="sm" />
                        {model.state === 'failed'
                          ? t('admin.guardrails.entityModels.dismiss', 'Dismiss')
                          : t('admin.guardrails.entityModels.remove', 'Remove')}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-6 max-w-3xl text-sm text-fg-muted">
        {t(
          'admin.guardrails.entityModels.placeHelp',
          'Another model, or an NER service you run: place its folder under contents/data/entity-models/. The evaluation measures any model before you use it.'
        )}{' '}
        <Link to="/admin/guardrails/evaluation" className="text-link hover:underline">
          {t('admin.guardrails.evaluation.title', 'Evaluation')}
        </Link>
      </p>

      <ConfirmDialog
        isOpen={removing !== null}
        title={t('admin.guardrails.entityModels.removeTitle', 'Remove this model?')}
        message={t('admin.guardrails.entityModels.removeMessage', {
          name: removing?.name || '',
          defaultValue: 'The files of {{name}} are deleted. You can install it again later.'
        })}
        confirmLabel={t('admin.guardrails.entityModels.remove', 'Remove')}
        denyLabel={t('common.cancel', 'Cancel')}
        danger
        onConfirm={remove}
        onDeny={() => setRemoving(null)}
      />
    </div>
  );

  async function removeFailed(model) {
    setBusy(model.id);
    try {
      await removeEntityModel(model.id);
      await load();
    } catch (error) {
      say({ type: 'danger', text: getAdminApiErrorMessage(error, t) });
    } finally {
      setBusy(null);
    }
  }
}

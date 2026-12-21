// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminEditPageShell from '../../../shared/components/AdminEditPageShell';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import AdminSaveBar from '../components/AdminSaveBar';
import AdminLoadError from '../components/AdminLoadError';
import { CALLOUT_CLASS, SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import { useAdminResourceEditor } from '../hooks/useAdminResourceEditor';
import GuardrailForm from '../components/guardrails/GuardrailForm';
import {
  blankGuardrail,
  guardrailName,
  isActing,
  modeSwitchText,
  toSaveable
} from '../components/guardrails/guardrailUi';
import {
  createGuardrail,
  fetchGuardrail,
  fetchGuardrails,
  saveGuardrail
} from '../../../api/guardrailsAdminApi';
import { fetchGuardrailSummary } from '../../../api/usageReportsAdminApi';
import { fetchLastEvalResult } from '../../../api/guardrailEvalAdminApi';
import LastEvaluationBadge from '../components/guardrails/LastEvaluationBadge';
import { canEvaluate, EVALUATED_TYPES } from '../components/guardrails/evalUi';
import {
  fetchAdminApps,
  fetchAdminGroups,
  fetchAdminModels,
  getAdminApiErrorMessage
} from '../../../api/adminApi';

/**
 * Admin → Guardrails → one guardrail (`/admin/guardrails/:id`, `new`). A
 * save that makes a guardrail start warning or blocking asks first and shows
 * what it found in the last 7 days.
 */
/** The value as text with sorted object keys, so equal settings compare equal. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    // Like the server's canonical JSON: a key set to undefined is no key.
    return `{${Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort((a, b) => a.localeCompare(b))
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Whether the form changed what the last evaluation measured (not only the action). */
function patternDetectorsChanged(saved, edited) {
  const evaluated = guardrail =>
    canonical((guardrail?.detectors || []).filter(detector => EVALUATED_TYPES.has(detector.type)));
  return evaluated(saved) !== evaluated(edited);
}

export default function AdminGuardrailEditPage() {
  const { t, i18n } = useTranslation();
  const { guardrailId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const etagRef = useRef(null);
  const formRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const announce = useAnnounce();
  const [choices, setChoices] = useState({ apps: [], models: [], groups: {} });
  const [takenIds, setTakenIds] = useState([]);
  // The hits of 7 days; null until loaded and when they cannot be.
  const [stats, setStats] = useState(null);
  // The newest evaluation result: `null` when never evaluated, `undefined` until known.
  const [lastResult, setLastResult] = useState(undefined);
  const [confirming, setConfirming] = useState(false);

  const {
    data: guardrail,
    setData: setGuardrail,
    initialData,
    isDirty,
    loading,
    error,
    isNew,
    save,
    blocker
  } = useAdminResourceEditor({
    resourceId: guardrailId,
    loadResource: async id => {
      const { guardrail: loaded, etag } = await fetchGuardrail(id);
      etagRef.current = etag;
      return loaded;
    },
    makeDefault: () => {
      const template = location.state?.template;
      return template ? { ...blankGuardrail(), ...template, id: '' } : blankGuardrail();
    },
    saveResource: async (data, id) => {
      const body = toSaveable(data);
      const saved =
        id === 'new'
          ? await createGuardrail(body, etagRef.current)
          : await saveGuardrail(id, body, etagRef.current);
      etagRef.current = saved.etag;
    }
  });

  useEffect(() => {
    let active = true;
    void Promise.allSettled([fetchAdminApps(), fetchAdminModels(), fetchAdminGroups()]).then(
      ([apps, models, groups]) => {
        if (!active) return;
        setChoices({
          apps: apps.status === 'fulfilled' ? apps.value : [],
          models: models.status === 'fulfilled' ? models.value : [],
          groups: groups.status === 'fulfilled' ? groups.value?.groups || {} : {}
        });
      }
    );
    fetchGuardrailSummary({ range: '7d' })
      .then(summary => {
        if (!active) return;
        // Not recording (usage tracking off): the impact is unknown, not zero.
        if (summary?.recording === false) return;
        const row = (summary?.byGuardrail || []).find(entry => entry.key === guardrailId);
        // A guardrail without a row found nothing; `null` stays for "not loaded".
        setStats(
          row
            ? {
                events: row.blocked + row.warned + (row.masked || 0) + row.observed,
                people: row.people
              }
            : { events: 0, people: 0 }
        );
      })
      .catch(() => {});
    if (!isNew) {
      fetchLastEvalResult(guardrailId)
        .then(result => active && setLastResult(result))
        .catch(() => {});
    }
    if (isNew) {
      fetchGuardrails()
        .then(({ items, etag }) => {
          if (!active) return;
          setTakenIds(items.map(item => item.id));
          etagRef.current = etag;
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [guardrailId, isNew]);

  const doSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await save();
      navigate('/admin/guardrails');
    } catch (err) {
      const text =
        err?.response?.status === 412
          ? t(
              'admin.guardrails.edit.conflict',
              'Someone else changed the guardrails since you opened this page. Copy your changes, reload the page and apply them again.'
            )
          : err?.response?.status === 409
            ? t('admin.guardrails.edit.idTaken', 'Another guardrail has this id.')
            : getAdminApiErrorMessage(err);
      setSaveError(text);
      announce(text);
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async event => {
    event.preventDefault();
    if (!isNew && !isActing(initialData) && isActing(guardrail)) {
      setConfirming(true);
      return;
    }
    if (isNew && isActing(guardrail)) {
      setConfirming(true);
      return;
    }
    await doSave();
  };

  if (error) {
    return (
      <AdminLoadError
        title={t('admin.guardrails.edit.loadError', 'The guardrail could not be loaded')}
        message={error}
        action={{
          label: t('admin.guardrails.edit.back', 'Back to guardrails'),
          onClick: () => navigate('/admin/guardrails')
        }}
      />
    );
  }

  const switchText = guardrail ? modeSwitchText({ next: guardrail, stats, t }) : null;
  const title = isNew
    ? t('admin.guardrails.edit.createTitle', 'New guardrail')
    : guardrailName(guardrail, i18n.language) || guardrailId;

  return (
    <AdminEditPageShell
      loading={loading}
      breadcrumbs={[
        { label: t('documentTitle.admin', 'Admin'), href: '/admin' },
        { label: t('admin.nav.guardrails', 'Guardrails'), href: '/admin/guardrails' },
        { label: title }
      ]}
      blocker={blocker}
    >
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-fg-strong">{title}</h1>
          <p className="mt-1 text-sm text-fg-muted">
            {t(
              'admin.guardrails.edit.subtitle',
              'Changes apply to the next model call. Try a sample at the end of the page before you switch to warn or block.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/admin/guardrails')}
          className={SECONDARY_BUTTON_CLASS}
        >
          <Icon name="arrow-left" size="sm" />
          {t('admin.guardrails.edit.back', 'Back to guardrails')}
        </button>
      </div>

      {saveError && <div className={`${CALLOUT_CLASS.danger} mb-6`}>{saveError}</div>}

      <form ref={formRef} onSubmit={handleSubmit} noValidate>
        <ImplicitSubmit disabled={saving} />
        {guardrail && (
          <GuardrailForm
            value={guardrail}
            onChange={setGuardrail}
            isNew={isNew}
            takenIds={takenIds}
            choices={choices}
          />
        )}
      </form>

      <AdminSaveBar
        dirty={isDirty || (isNew && Boolean(location.state?.template))}
        saving={saving}
        saveLabel={isNew ? t('admin.ui.saveBar.create', 'Create') : undefined}
        onSave={() => formRef.current?.requestSubmit()}
        onDiscard={() => {
          setGuardrail(initialData);
          setSaveError(null);
        }}
      />

      <ConfirmDialog
        isOpen={confirming}
        title={switchText?.title || ''}
        message={switchText?.message}
        consequences={switchText ? [switchText.consequence] : []}
        details={
          <LastEvaluationBadge
            guardrailId={guardrailId}
            result={
              isNew
                ? undefined
                : lastResult && patternDetectorsChanged(initialData, guardrail)
                  ? { ...lastResult, stale: true }
                  : lastResult
            }
            variant="confirm"
            canEvaluate={canEvaluate(guardrail)}
          />
        }
        confirmLabel={t('admin.guardrails.switch.confirm', 'Save and apply')}
        denyLabel={t('common.cancel', 'Cancel')}
        onConfirm={() => {
          setConfirming(false);
          void doSave();
        }}
        onDeny={() => setConfirming(false)}
      />
    </AdminEditPageShell>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Switch from '../../../shared/components/Switch';
import { fetchAgentSettings, fetchModels, saveAgentSettings } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { errorMessage } from '../../tasks/utils/taskFormat';

/**
 * "Your settings" on a provided agent: the fields its publisher left open
 * (the model, the skills switch), which the person sets for themselves only.
 * Nobody else's runs change.
 *
 * @param {Object} props
 * @param {Object} props.agent - The agent as `GET /api/agents/{id}` returns it.
 */
export default function AgentUserSettings({ agent }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const open = agent.userSettableFields || [];
  const openKey = open.join(',');
  const agentSkills = agent.skills === true;
  const [models, setModels] = useState([]);
  const [values, setValues] = useState({ model: '', skills: agent.skills === true });
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [storedSkills, setStoredSkills] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchAgentSettings(agent.id)
      .then(found => {
        if (cancelled) return;
        setStoredSkills(found?.values?.skills !== undefined);
        setValues({
          model: found?.values?.model || '',
          skills: found?.values?.skills ?? agentSkills
        });
      })
      .catch(err => !cancelled && setError(errorMessage(err, t('agents.provided.loadFailed'))));
    if (openKey.split(',').includes('model')) {
      fetchModels()
        .then(list => !cancelled && setModels(Array.isArray(list) ? list : []))
        .catch(() => !cancelled && setModels([]));
    }
    return () => {
      cancelled = true;
    };
  }, [agent.id, openKey, agentSkills, t]);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await saveAgentSettings(agent.id, {
        ...(open.includes('model') ? { model: values.model || null } : {}),
        // Skills only when changed or already set: otherwise the person keeps
        // following the agent's own setting.
        ...(open.includes('skills') && (storedSkills || values.skills !== agentSkills)
          ? { skills: values.skills }
          : {})
      });
      announce(t('agents.provided.saved'));
    } catch (err) {
      const message = errorMessage(err, t('agents.provided.saveFailed'));
      setError(message);
      announce(message);
    } finally {
      setSaving(false);
    }
  }

  const modelName = modelId => {
    const model = models.find(entry => entry.id === modelId);
    return model ? getLocalizedContent(model.name, i18n.language) || model.id : modelId;
  };

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="mt-4 rounded-xl border border-line p-4"
      data-testid="agent-user-settings"
    >
      <h2 id={`${id}-heading`} className="text-sm font-semibold text-fg">
        {t('agents.provided.settingsTitle')}
      </h2>
      <p className="mt-0.5 text-xs text-fg-tertiary">{t('agents.provided.settingsHint')}</p>
      <form onSubmit={save} className="mt-3 space-y-3">
        {open.includes('model') && (
          <div>
            <label htmlFor={`${id}-model`} className="block text-sm font-medium text-fg">
              {t('agents.editor.model')}
            </label>
            <select
              id={`${id}-model`}
              value={values.model}
              onChange={e => setValues(prev => ({ ...prev, model: e.target.value }))}
              className="mt-1 block w-full sm:w-80 rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
            >
              <option value="">
                {agent.model
                  ? t('agents.provided.agentModel', { name: modelName(agent.model) })
                  : t('agents.editor.defaultModel')}
              </option>
              {models.map(model => (
                <option key={model.id} value={model.id}>
                  {getLocalizedContent(model.name, i18n.language) || model.id}
                </option>
              ))}
            </select>
          </div>
        )}
        {open.includes('skills') && (
          <Switch
            checked={values.skills}
            onChange={value => setValues(prev => ({ ...prev, skills: value }))}
            label={t('admin.agentEditor.open.skills')}
          />
        )}
        {error && <p className="text-sm text-danger">{error}</p>}
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-medium text-on-primary bg-primary hover:bg-primary-hover disabled:opacity-60"
        >
          {saving ? t('common.saving') : t('agents.provided.save')}
        </button>
      </form>
    </section>
  );
}

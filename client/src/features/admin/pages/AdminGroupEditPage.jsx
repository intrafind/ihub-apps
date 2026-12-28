// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Navigate, useParams, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import DualModeEditor from '../../../shared/components/DualModeEditor';
import GroupFormEditor from '../components/GroupFormEditor';
import { getAdminApiErrorMessage, makeAdminApiCall } from '../../../api/adminApi';
import { etagOf, isConfigConflict } from '../../../api/adminConfigRevision';
import { getSchemaByType } from '../../../utils/schemaService';
import AdminLoadError from '../components/AdminLoadError';
import GroupMembersSection from '../components/GroupMembersSection';
import UsageLimitsEditor, { normalizeUsageLimits } from '../components/UsageLimitsEditor';
import GroupRetentionEditor from '../components/GroupRetentionEditor';
import GroupSubAgentLimitsEditor from '../components/GroupSubAgentLimitsEditor';
import { useAdminResourceEditor } from '../hooks/useAdminResourceEditor';
import AdminEditPageShell from '../../../shared/components/AdminEditPageShell';
import AdminSaveBar from '../components/AdminSaveBar';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import useSaveAttempts from '../hooks/useSaveAttempts';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { FIELD_KEYS } from '../utils/fieldErrors';
import { GOVERNANCE_GROUP_ID } from '../../../../../shared/governance.js';
import { groupCloneDraft } from '../utils/groupClone';

function GroupEditor() {
  const { t } = useTranslation();
  const { groupId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  // The save was refused (412) because groups.json changed after this form loaded it.
  const [conflict, setConflict] = useState(false);
  // The revision (`ETag`) of groups.json this form was loaded from; a save sends it as
  // `If-Match`, so it cannot overwrite a change someone else saved in between.
  const revisionRef = useRef(null);
  // Bumped by Discard, so editors that keep their own view state start over.
  const [editorGeneration, setEditorGeneration] = useState(0);
  // A retention field on "Delete after" without a valid number: saving would
  // drop it silently, so the page refuses until it is fixed.
  const [retentionInvalid, setRetentionInvalid] = useState(false);
  const [subAgentLimitsInvalid, setSubAgentLimitsInvalid] = useState(false);
  const subAgentsOn = useFeatureFlags().isEnabled('subAgents', false);
  const [resources, setResources] = useState({
    apps: [],
    models: [],
    prompts: [],
    workflows: [],
    skills: []
  });
  const [jsonSchema, setJsonSchema] = useState(null);
  // Every group, so the editor can show what this one inherits.
  const [allGroups, setAllGroups] = useState({});
  // What the form reports (`{ isValid, errors }`) and in which mode the editor is: a save
  // from the form waits until the form is valid.
  const [formValidation, setFormValidation] = useState({ isValid: true, errors: [] });
  const [editorMode, setEditorMode] = useState('form');
  // Save attempts that the form refused; from the first one on every error shows.
  // Counted per resource: another resource or a blank "new" form opens without errors.
  const [saveAttempts, countSaveAttempt] = useSaveAttempts(groupId);
  // The ID the server refused as taken (409).
  const [refusedId, setRefusedId] = useState(null);
  const isNewGroup = groupId === 'new';
  const takenIds = useMemo(() => {
    const ids = isNewGroup ? Object.keys(allGroups) : [];
    return refusedId ? [...ids, refusedId] : ids;
  }, [allGroups, isNewGroup, refusedId]);

  const loadResource = useCallback(async id => {
    const response = await makeAdminApiCall('/admin/groups');
    const data = response.data;
    revisionRef.current = etagOf(response);

    const groupData = data.groups[id];
    if (!groupData) {
      throw new Error('Group not found');
    }
    setAllGroups(data.groups || {});

    return groupData;
  }, []);

  const makeDefault = useCallback(() => {
    const defaults = {
      id: '',
      name: '',
      description: '',
      permissions: {
        apps: [],
        prompts: [],
        models: [],
        integrations: [],
        adminAccess: false
      },
      mappings: [],
      inherits: [],
      enabled: true
    };
    const template = location.state?.templateGroup;
    // A clone from the list opens with the original's settings, a proposed
    // `<id>-copy` and no external mappings (see groupCloneDraft).
    return template ? groupCloneDraft(defaults, template, location.state?.cloneId) : defaults;
  }, [location.state]);

  const saveResource = useCallback(async (data, id) => {
    const method = id === 'new' ? 'POST' : 'PUT';
    const url = id === 'new' ? '/admin/groups' : `/admin/groups/${id}`;

    const headers = { 'Content-Type': 'application/json' };
    if (method === 'PUT' && revisionRef.current) headers['If-Match'] = revisionRef.current;
    const response = await makeAdminApiCall(url, {
      method,
      headers,
      // `null` clears limits, retention and run limits saved before; the server drops empty parts.
      body: {
        ...data,
        usageLimits: normalizeUsageLimits(data.usageLimits),
        retention: data.retention ?? null,
        runLimits: data.runLimits ?? null
      }
    });
    // A later save from this form builds on what it just wrote.
    revisionRef.current = etagOf(response) ?? revisionRef.current;
  }, []);

  const {
    data: group,
    setData: setGroup,
    initialData,
    isDirty,
    loading,
    error,
    save,
    reload,
    blocker
  } = useAdminResourceEditor({ resourceId: groupId, loadResource, makeDefault, saveResource });

  useEffect(() => {
    void loadResources();
    void loadSchema();
    if (groupId === 'new') void loadAllGroups();
  }, [groupId]);

  const loadResources = async () => {
    try {
      const response = await makeAdminApiCall('/admin/groups/resources');
      const data = response.data;
      setResources(data);
    } catch (error) {
      console.error('Failed to load resources:', error);
    }
  };

  const loadAllGroups = async () => {
    try {
      const response = await makeAdminApiCall('/admin/groups');
      setAllGroups(response.data?.groups || {});
    } catch (error) {
      console.error('Failed to load groups:', error);
    }
  };

  const loadSchema = async () => {
    try {
      const schema = await getSchemaByType('group');
      setJsonSchema(schema);
    } catch (error) {
      console.error('Failed to load group schema:', error);
    }
  };

  const handleSave = async data => {
    if (!data) data = group;

    // The form names what is missing at its fields and in its summary.
    if (editorMode === 'form' && !formValidation.isValid) {
      countSaveAttempt();
      return;
    }

    if (!data.id || !data.name) {
      setSaveError(
        t('admin.groups.validation.idAndNameRequired', 'Group ID and name are required')
      );
      return;
    }

    if (subAgentLimitsInvalid) {
      setSaveError(
        t(
          'admin.groups.subAgents.fixErrors',
          'Enter a number in the allowed range for each sub-agent limit, or leave it empty.'
        )
      );
      return;
    }

    if (retentionInvalid) {
      setSaveError(
        t(
          'admin.groups.retention.fixErrors',
          'Enter a number for each retention value you set, or choose Default.'
        )
      );
      return;
    }

    try {
      setSaving(true);
      setSaveError(null);
      setConflict(false);
      await save();
      // A new group opens on its own page, where its members are added; an
      // edited one goes back to the list.
      navigate(
        groupId === 'new' ? `/admin/groups/${encodeURIComponent(data.id)}` : '/admin/groups'
      );
    } catch (err) {
      // A taken ID belongs to the ID field: the form says it there and in its summary.
      // The JSON mode shows no form, so there the page says it.
      if (isNewGroup && err?.response?.status === 409) {
        setRefusedId(data.id);
        countSaveAttempt();
        if (editorMode === 'form') return;
        setSaveError(t(FIELD_KEYS.idTaken));
        return;
      }
      // Someone else saved the groups after this page loaded them: nothing was written, and
      // the page keeps the admin's edits until they reload.
      if (isConfigConflict(err)) {
        setConflict(true);
        return;
      }
      setSaveError(getAdminApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  /** Load the group as it is stored now (dropping this form's edits) after a conflict. */
  const handleReloadAfterConflict = async () => {
    try {
      await reload();
      setConflict(false);
      setSaveError(null);
      setEditorGeneration(generation => generation + 1);
    } catch (err) {
      setSaveError(getAdminApiErrorMessage(err));
    }
  };

  const handleDiscard = () => {
    setGroup(initialData);
    setSaveError(null);
    setConflict(false);
    setEditorGeneration(generation => generation + 1);
  };

  const handleDataChange = newData => {
    setGroup(newData);
  };

  const handleFormSubmit = async e => {
    e.preventDefault();
    await handleSave(group);
  };

  if (error) {
    return <AdminLoadError title={t('common.error', 'Error')} message={error} action={null} />;
  }

  return (
    <AdminEditPageShell
      loading={loading}
      outerClassName="min-h-screen bg-gray-50 dark:bg-gray-900"
      breadcrumbs={[
        { label: t('documentTitle.admin', 'Admin'), href: '/admin' },
        { label: t('admin.nav.groups', 'Groups'), href: '/admin/groups' },
        {
          label:
            groupId === 'new'
              ? t('admin.breadcrumbs.newGroup', 'New Group')
              : (group?.name ?? groupId)
        }
      ]}
      blocker={blocker}
    >
      <div className="mb-8">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {groupId === 'new'
                ? t('admin.groups.edit.createTitle', 'Create New Group')
                : t('admin.groups.edit.editTitle', 'Edit Group')}
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {groupId === 'new'
                ? t(
                    'admin.groups.edit.createDesc',
                    'Create a new user group with permissions and external mappings'
                  )
                : t(
                    'admin.groups.edit.editDesc',
                    'Edit group settings, permissions, and external mappings'
                  )}
            </p>
          </div>
          <div className="flex space-x-3">
            {groupId !== 'new' && (
              <button
                type="button"
                onClick={() => {
                  const dataStr = JSON.stringify(group, null, 2);
                  const dataUri =
                    'data:application/json;charset=utf-8,' + encodeURIComponent(dataStr);
                  const exportFileDefaultName = `group-${group.id}.json`;
                  const linkElement = document.createElement('a');
                  linkElement.setAttribute('href', dataUri);
                  linkElement.setAttribute('download', exportFileDefaultName);
                  linkElement.click();
                }}
                className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
              >
                <Icon name="download" className="h-4 w-4 mr-2" />
                {t('common.download')}
              </button>
            )}
            <button
              onClick={() => navigate('/admin/groups')}
              className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
            >
              <Icon name="arrow-left" className="h-4 w-4 mr-2" />
              {t('admin.groups.edit.backToList', 'Back to Groups')}
            </button>
          </div>
        </div>
      </div>

      {conflict && (
        <div
          role="alert"
          className="mb-6 bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-800 rounded-md p-4"
        >
          <div className="flex">
            <div className="shrink-0">
              <Icon name="warning" size="md" className="text-yellow-500" />
            </div>
            <div className="ml-3">
              <h3 className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                {t('admin.groups.edit.conflict.title', 'Changed by someone else')}
              </h3>
              <p className="mt-2 text-sm text-yellow-700 dark:text-yellow-300">
                {t(
                  'admin.groups.edit.conflict.message',
                  'The groups were changed by someone else after you opened this page. Nothing was saved. Reload to see the current version, then make your changes again.'
                )}
              </p>
              <button
                type="button"
                onClick={handleReloadAfterConflict}
                className="mt-3 inline-flex items-center px-3 py-1.5 border border-yellow-300 dark:border-yellow-700 text-sm font-medium rounded-md text-yellow-800 dark:text-yellow-100 bg-white dark:bg-yellow-900/50 hover:bg-yellow-100 dark:hover:bg-yellow-900 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-yellow-500"
              >
                {t('admin.groups.edit.conflict.reload', 'Reload')}
              </button>
            </div>
          </div>
        </div>
      )}

      {saveError && (
        <div className="mb-6 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-md p-4">
          <div className="flex">
            <div className="shrink-0">
              <Icon name="warning" size="md" className="text-red-400" />
            </div>
            <div className="ml-3">
              <h3 className="text-sm font-medium text-red-800 dark:text-red-200">
                {t('common.error', 'Error')}
              </h3>
              <div className="mt-2 text-sm text-red-700 dark:text-red-300">{saveError}</div>
            </div>
          </div>
        </div>
      )}

      {/* noValidate: the form's own messages come first (see handleSave). */}
      <form onSubmit={handleFormSubmit} noValidate className="space-y-8">
        <ImplicitSubmit disabled={saving} />
        <DualModeEditor
          value={group}
          savedValue={initialData}
          onChange={handleDataChange}
          formComponent={GroupFormEditor}
          onValidationChange={setFormValidation}
          onModeChange={setEditorMode}
          formProps={{
            resources,
            groups: allGroups,
            jsonSchema,
            isNewGroup,
            showAllErrors: saveAttempts > 0,
            summaryFocusKey: saveAttempts,
            takenIds
          }}
          jsonSchema={jsonSchema}
          title={
            groupId === 'new'
              ? t('admin.groups.edit.createTitle', 'Create New Group')
              : t('admin.groups.edit.editTitle', 'Edit Group')
          }
        />

        {groupId === 'new' ? (
          <p className="text-sm text-gray-600 dark:text-gray-400" data-testid="group-members-hint">
            {t(
              'admin.groups.members.saveFirst',
              'Save the group first, then add its members here.'
            )}
          </p>
        ) : (
          <GroupMembersSection
            groupId={groupId}
            hasExternalMappings={(group?.mappings || []).length > 0}
          />
        )}

        <UsageLimitsEditor
          key={editorGeneration}
          level="group"
          value={group?.usageLimits}
          modelIds={group?.permissions?.models}
          onChange={usageLimits =>
            setGroup(prev => {
              const next = { ...prev };
              if (usageLimits) next.usageLimits = usageLimits;
              else delete next.usageLimits;
              return next;
            })
          }
        />

        <GroupRetentionEditor
          key={`retention-${editorGeneration}`}
          value={group?.retention}
          onValidityChange={valid => setRetentionInvalid(!valid)}
          onChange={retention =>
            setGroup(prev => {
              const next = { ...prev };
              if (retention) next.retention = retention;
              else delete next.retention;
              return next;
            })
          }
        />

        {subAgentsOn && (
          <GroupSubAgentLimitsEditor
            key={`sub-agents-${editorGeneration}`}
            value={group?.runLimits}
            onValidityChange={valid => setSubAgentLimitsInvalid(!valid)}
            onChange={runLimits =>
              setGroup(prev => {
                const next = { ...prev };
                if (runLimits) next.runLimits = runLimits;
                else delete next.runLimits;
                return next;
              })
            }
          />
        )}
      </form>

      <AdminSaveBar
        dirty={isDirty}
        saving={saving}
        onSave={() => void handleSave(group)}
        onDiscard={handleDiscard}
      />
    </AdminEditPageShell>
  );
}

/** The Governance group has a page of its own; every other group opens in the editor. */
function AdminGroupEditPage() {
  const { groupId } = useParams();
  if (groupId === GOVERNANCE_GROUP_ID) return <Navigate to="/admin/governance" replace />;
  return <GroupEditor />;
}

export default AdminGroupEditPage;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useFilterState } from '../hooks/useFilterState';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import AdminUserSkillsTab from '../components/AdminUserSkillsTab';
import { SaveSectionsBar, SaveSectionsProvider } from '../components/SaveSections';
import SystemSkillBadge from '../components/SystemSkillBadge';
import {
  deleteSkill,
  fetchSkillDependants,
  exportSkill,
  fetchAdminSkills,
  getAdminApiErrorMessage,
  importSkill,
  toggleSkill
} from '../../../api/adminApi';
import AdminLoadError from '../components/AdminLoadError';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AdminStatusNotice from '../components/AdminStatusNotice';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { deleteConfirmText } from '../utils/confirmText';
import { skillDeleteConsequences } from '../utils/deleteDependants';
/** The tabs of the page, as `?tab=` names them. */
const TABS = ['skills', 'user'];

/**
 * AdminSkillsPage - List page for managing installed skills.
 *
 * Two tabs (`?tab=`):
 * - **Skills** (`skills`): all installed (global) skills in a searchable,
 *   filterable table with actions for toggling enabled/disabled state,
 *   exporting, deleting, and importing new skills from .zip archives.
 * - **User skills** (`user`): the personal skills users shared with groups or
 *   everyone, and the settings for personal skills (see AdminUserSkillsTab).
 *
 * Follows the same layout conventions as AdminPromptsPage.
 */
function AdminSkillsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState(TABS.includes(requestedTab) ? requestedTab : 'skills');
  // The user-skills tab stays mounted (hidden) once opened: its unsaved settings, and the page's
  // save bar and leave-guard that carry them, survive a switch to the other tab.
  const [userOpened, setUserOpened] = useState(activeTab === 'user');

  const [skills, setSkills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchTerm, setSearchTerm] = useFilterState('q', '');
  const [filterEnabled, setFilterEnabled] = useFilterState('enabled', 'all');
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');
  const headingRef = useRef(null);
  const importInputRef = useRef(null);
  // Id of the latest list request (see loadSkills).
  const loadRequestRef = useRef(0);
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();

  useEffect(() => {
    void loadSkills();
  }, []);

  // Keep the open tab in the URL, so a reload or a shared link lands on it.
  useEffect(() => {
    setSearchParams(
      prev => {
        const next = new URLSearchParams(prev);
        if (activeTab === 'skills') next.delete('tab');
        else next.set('tab', activeTab);
        return next;
      },
      { replace: true }
    );
  }, [activeTab, setSearchParams]);

  /**
   * Fetches the full list of skills from the admin API and stores
   * them in local state. Only the first load shows the full-page spinner
   * (`loading` starts true); a reload after a change keeps the page, and with
   * it an open confirmation, mounted.
   */
  const loadSkills = async () => {
    // Toggles in quick succession start overlapping reloads; only the latest
    // one may set the list, or an older response could overwrite a newer one.
    const requestId = ++loadRequestRef.current;
    const isLatest = () => requestId === loadRequestRef.current;
    try {
      setError(null);
      const data = await fetchAdminSkills();
      if (!isLatest()) return;
      const skillsArray = Array.isArray(data) ? data : [];
      setSkills(skillsArray);

      if (skillsArray.length === 0) {
        console.warn('No skills returned from API');
      }
    } catch (err) {
      if (!isLatest()) return;
      console.error('Error loading skills:', err);
      setError(getAdminApiErrorMessage(err));
      setSkills([]);
    } finally {
      if (isLatest()) setLoading(false);
    }
  };

  /**
   * Toggles a skill between enabled and disabled states, then reloads.
   * @param {string} skillName - The unique name identifier of the skill
   */
  const handleToggleSkill = async skillName => {
    try {
      await toggleSkill(skillName);
      await loadSkills();
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  };

  /**
   * Asks for a named confirmation, then deletes the skill and reloads the list.
   * A failure stays in the dialog; success is announced in the status line.
   * @param {string} skillName - The unique name identifier of the skill
   */
  const handleDeleteSkill = async skillName => {
    setNotice('');
    // What names the skill (apps, agents, groups); a failed check still opens the dialog.
    const dependants = await fetchSkillDependants(skillName).catch(() => null);
    requestConfirm({
      ...deleteConfirmText({ typeKey: 'skill', typeFallback: 'skill', name: skillName, t }),
      consequences: skillDeleteConsequences(dependants, { t, language: i18n.language }),
      action: async () => {
        await deleteSkill(skillName);
        await loadSkills();
        setNotice(
          t('admin.skills.deletedNamed', {
            name: skillName,
            defaultValue: 'Skill "{{name}}" deleted.'
          })
        );
      },
      // The row's Delete button is gone: keep keyboard focus on the page.
      focusAfterSuccess: headingRef
    });
  };

  /**
   * Triggers a download of the skill package as a .zip file.
   * @param {string} skillName - The unique name identifier of the skill
   */
  const handleExportSkill = async skillName => {
    try {
      await exportSkill(skillName);
    } catch (err) {
      setError(
        t('admin.skills.exportError', 'Failed to export skill: {{error}}', { error: err.message })
      );
    }
  };

  /**
   * Handles uploading a .zip skill package via a hidden file input.
   * @param {Event} event - The change event from the file input
   */
  const handleImportSkill = async event => {
    const file = event.target.files[0];
    if (!file) return;

    if (!file.name.endsWith('.zip')) {
      setError(t('admin.skills.invalidFileType', 'Please select a .zip file'));
      return;
    }

    const upload = overwrite => {
      const formData = new FormData();
      formData.append('skill', file);
      if (overwrite) formData.append('overwrite', 'true');
      return importSkill(formData);
    };

    setNotice('');
    setUploading(true);
    try {
      await upload(false);
      await loadSkills();
    } catch (err) {
      const conflict = err?.response?.data?.code === 'CONFLICT';
      if (conflict) {
        const name = err.response.data.details?.skillName || file.name.replace(/\.zip$/i, '');
        requestConfirm({
          title: t('admin.skills.importReplaceTitle', {
            name,
            defaultValue: 'Replace skill "{{name}}"?'
          }),
          message: t(
            'admin.skills.importReplaceConsequence',
            'A skill with this name is already installed. Its files are replaced by the ones in the zip.'
          ),
          irreversible: true,
          danger: true,
          confirmLabel: t('admin.skills.importReplace', 'Replace'),
          action: async () => {
            await upload(true);
            await loadSkills();
            setNotice(
              t('admin.skills.importReplaced', {
                name,
                defaultValue: 'Skill "{{name}}" replaced.'
              })
            );
          },
          focusAfterSuccess: headingRef
        });
      } else {
        setError(
          `${t('admin.skills.importFailed', 'Failed to import skill')}: ${getAdminApiErrorMessage(err)}`
        );
      }
    } finally {
      // Reset so the same file can be chosen again.
      event.target.value = '';
      setUploading(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /*  Filtering & sorting                                                */
  /* ------------------------------------------------------------------ */

  const filteredSkills = skills.filter(skill => {
    const name = skill.displayName || skill.name || '';
    const description = skill.description || '';

    const matchesSearch =
      searchTerm === '' ||
      name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      description.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (skill.name || '').toLowerCase().includes(searchTerm.toLowerCase());

    const matchesFilter =
      filterEnabled === 'all' ||
      (filterEnabled === 'enabled' && skill.enabled !== false) ||
      (filterEnabled === 'disabled' && skill.enabled === false);

    return matchesSearch && matchesFilter;
  });

  const sortedSkills = [...filteredSkills].sort((a, b) => {
    const aName = a.displayName || a.name || '';
    const bName = b.displayName || b.name || '';
    return aName.localeCompare(bName);
  });

  /* ------------------------------------------------------------------ */
  /*  Render: loading state                                              */
  /* ------------------------------------------------------------------ */

  if (loading && activeTab === 'skills' && !userOpened) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  /* ------------------------------------------------------------------ */
  /*  Render: error-only state (before skills loaded)                    */
  /* ------------------------------------------------------------------ */

  if (error && skills.length === 0 && activeTab === 'skills' && !userOpened) {
    return (
      <AdminLoadError
        title={t('admin.skills.loadError', 'Error loading skills')}
        message={error}
        framed={false}
      />
    );
  }

  /* ------------------------------------------------------------------ */
  /*  Render: main page                                                  */
  /* ------------------------------------------------------------------ */

  return (
    <SaveSectionsProvider>
      <div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Page header */}
          <div className="sm:flex sm:items-center">
            <div className="sm:flex-auto">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="text-2xl font-semibold text-gray-900 dark:text-gray-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 rounded-sm"
              >
                {activeTab === 'user'
                  ? t('admin.skills.userSkills.title', 'User Skills')
                  : t('admin.skills.title', 'Skill Management')}
              </h1>
              <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
                {activeTab === 'user'
                  ? t(
                      'admin.skills.userSkills.subtitle',
                      'Skills your users wrote and shared with groups or everyone'
                    )
                  : t(
                      'admin.skills.subtitle',
                      'Install, configure, and manage skills for your $t(product.name)'
                    )}
              </p>
            </div>
            {activeTab === 'skills' && (
              <div className="mt-4 sm:mt-0 sm:ml-16 sm:flex-none">
                <div className="flex flex-wrap gap-2">
                  {/* Import / Upload skill button */}
                  <div>
                    {/* Hidden: the button opens the file picker, so it also works by keyboard. */}
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".zip"
                      onChange={handleImportSkill}
                      className="hidden"
                      aria-label={t('admin.skills.importSkillTitle', 'Import Skill (.zip)')}
                      disabled={uploading}
                    />
                    <button
                      type="button"
                      onClick={() => importInputRef.current?.click()}
                      className="inline-flex items-center justify-center rounded-md border border-transparent bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
                      disabled={uploading}
                      title={t('admin.skills.importSkillTitle', 'Import Skill (.zip)')}
                    >
                      <Icon
                        name={uploading ? 'refresh' : 'upload'}
                        className={`h-4 w-4 mr-2 ${uploading ? 'animate-spin' : ''}`}
                      />
                      {uploading
                        ? t('admin.skills.uploading', 'Uploading...')
                        : t('admin.skills.importSkill', 'Import Skill')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="mt-6 border-b border-gray-200 dark:border-gray-700">
            <nav
              className="-mb-px flex space-x-8"
              aria-label={t('admin.skills.tabs.label', 'Skill views')}
            >
              {TABS.map(tab => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    if (tab === 'user') setUserOpened(true);
                    setActiveTab(tab);
                  }}
                  aria-current={activeTab === tab ? 'page' : undefined}
                  className={`whitespace-nowrap pb-4 px-1 border-b-2 font-medium text-sm ${
                    activeTab === tab
                      ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-300'
                  }`}
                >
                  <Icon
                    name={tab === 'user' ? 'users' : 'sparkles'}
                    className="inline-block h-5 w-5 mr-2"
                  />
                  {tab === 'user'
                    ? t('admin.skills.tabs.userSkills', 'User skills')
                    : t('admin.skills.tabs.skills', 'Skills')}
                </button>
              ))}
            </nav>
          </div>

          {userOpened && (
            <div hidden={activeTab !== 'user'}>
              <AdminUserSkillsTab onGlobalSkillsChanged={loadSkills} />
            </div>
          )}
          {activeTab !== 'user' && (
            <>
              {/* Inline error banner (shown alongside data; the only place a reload error shows once the user tab is open) */}
              {error && (skills.length > 0 || userOpened) && (
                <AdminLoadError
                  message={error}
                  framed={false}
                  className="mt-4"
                  action={{ label: t('common.dismiss', 'Dismiss'), onClick: () => setError(null) }}
                />
              )}

              <AdminStatusNotice
                message={notice}
                onDismiss={() => setNotice('')}
                className="mt-4"
              />

              {/* Search and filter controls */}
              <div className="mt-8 flex flex-col sm:flex-row gap-4">
                <div className="flex-1">
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Icon name="search" className="h-5 w-5 text-gray-500" />
                    </div>
                    <input
                      type="text"
                      className="block w-full pl-10 pr-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md leading-5 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-fg-subtle focus:outline-hidden focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      placeholder={t('admin.skills.searchPlaceholder', 'Search skills...')}
                      aria-label={t('admin.skills.searchPlaceholder', 'Search skills...')}
                      value={searchTerm}
                      onChange={e => setSearchTerm(e.target.value)}
                    />
                  </div>
                </div>
                <div className="sm:w-48">
                  <select
                    value={filterEnabled}
                    onChange={e => setFilterEnabled(e.target.value)}
                    aria-label={t('admin.skills.filterStatus', 'Filter by status')}
                    className="block w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md shadow-xs bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  >
                    <option value="all">{t('admin.skills.filterAll', 'All Skills')}</option>
                    <option value="enabled">
                      {t('admin.skills.filterEnabled', 'Enabled Only')}
                    </option>
                    <option value="disabled">
                      {t('admin.skills.filterDisabled', 'Disabled Only')}
                    </option>
                  </select>
                </div>
              </div>

              {/* Skills table */}
              <div className="mt-8 flex flex-col">
                <div className="-my-2 -mx-4 overflow-x-auto sm:-mx-6 lg:-mx-8">
                  <div className="inline-block min-w-full py-2 align-middle md:px-6 lg:px-8">
                    <div className="overflow-hidden shadow-sm ring-1 ring-black/5 md:rounded-lg">
                      <table className="min-w-full divide-y divide-gray-300 dark:divide-gray-700">
                        <thead className="bg-gray-50 dark:bg-gray-800">
                          <tr>
                            <th
                              scope="col"
                              className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider"
                            >
                              {t('admin.skills.table.name', 'Name')}
                            </th>
                            <th
                              scope="col"
                              className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider"
                            >
                              {t('admin.skills.table.description', 'Description')}
                            </th>
                            <th
                              scope="col"
                              className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider"
                            >
                              {t('admin.skills.table.version', 'Version')}
                            </th>
                            <th
                              scope="col"
                              className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider"
                            >
                              {t('admin.skills.table.status', 'Status')}
                            </th>
                            <th scope="col" className="relative px-6 py-3">
                              <span className="sr-only">
                                {t('admin.skills.table.actions', 'Actions')}
                              </span>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-700">
                          {sortedSkills.map(skill => (
                            <tr
                              key={skill.name}
                              className="hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer"
                              onClick={() => navigate(`/admin/skills/${skill.name}`)}
                            >
                              {/* Name cell */}
                              <td className="px-6 py-4">
                                <div className="flex items-center">
                                  <div className="shrink-0 h-8 w-8">
                                    <div className="h-8 w-8 rounded-full bg-indigo-100 dark:bg-indigo-900 flex items-center justify-center">
                                      <Icon
                                        name="sparkles"
                                        className="h-4 w-4 text-indigo-600 dark:text-indigo-400"
                                      />
                                    </div>
                                  </div>
                                  <div className="ml-4">
                                    <div className="text-sm font-medium text-gray-900 dark:text-gray-100 flex items-center gap-2">
                                      {skill.displayName || skill.name}
                                      {skill.isSystem && <SystemSkillBadge />}
                                    </div>
                                    <div className="text-sm text-gray-500 dark:text-gray-400">
                                      {skill.name}
                                    </div>
                                  </div>
                                </div>
                              </td>

                              {/* Description cell */}
                              <td className="px-6 py-4">
                                <div className="text-sm text-gray-900 dark:text-gray-100 max-w-xs truncate">
                                  {skill.description || '-'}
                                </div>
                              </td>

                              {/* Version cell */}
                              <td className="px-6 py-4 text-sm text-gray-900 dark:text-gray-100">
                                {skill.metadata?.version ? (
                                  <code className="text-xs bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded-sm">
                                    {skill.metadata.version}
                                  </code>
                                ) : (
                                  <span className="text-gray-500">-</span>
                                )}
                              </td>

                              {/* Status cell */}
                              <td className="px-6 py-4">
                                <span
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                    skill.enabled !== false
                                      ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300'
                                      : 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-300'
                                  }`}
                                >
                                  {skill.enabled !== false
                                    ? t('admin.skills.enabled', 'Enabled')
                                    : t('admin.skills.disabled', 'Disabled')}
                                </span>
                              </td>

                              {/* Actions cell */}
                              <td className="px-6 py-4 text-right text-sm font-medium">
                                <div className="flex items-center justify-end space-x-2">
                                  {/* Toggle enabled/disabled */}
                                  {!skill.isSystem && (
                                    <button
                                      onClick={e => {
                                        e.stopPropagation();
                                        void handleToggleSkill(skill.name);
                                      }}
                                      className={`p-2 rounded-full ${
                                        skill.enabled !== false
                                          ? 'text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30'
                                          : 'text-green-700 hover:bg-green-50 dark:hover:bg-green-900/30'
                                      }`}
                                      title={
                                        skill.enabled !== false
                                          ? t('admin.skills.disable', 'Disable')
                                          : t('admin.skills.enable', 'Enable')
                                      }
                                    >
                                      <Icon
                                        name={skill.enabled !== false ? 'eye-slash' : 'eye'}
                                        className="h-4 w-4"
                                      />
                                    </button>
                                  )}

                                  {/* Export */}
                                  <button
                                    onClick={e => {
                                      e.stopPropagation();
                                      void handleExportSkill(skill.name);
                                    }}
                                    className="p-2 text-green-700 hover:bg-green-50 dark:hover:bg-green-900/30 rounded-full"
                                    title={t('admin.skills.exportTitle', 'Export Skill')}
                                  >
                                    <Icon name="download" className="h-4 w-4" />
                                  </button>

                                  {/* Edit / view detail */}
                                  <button
                                    onClick={e => {
                                      e.stopPropagation();
                                      navigate(`/admin/skills/${skill.name}`);
                                    }}
                                    className="p-2 text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 rounded-full"
                                    title={
                                      skill.isSystem
                                        ? t('admin.skills.view', 'View')
                                        : t('admin.skills.edit', 'Edit')
                                    }
                                  >
                                    <Icon
                                      name={skill.isSystem ? 'eye' : 'pencil'}
                                      className="h-4 w-4"
                                    />
                                  </button>

                                  {/* Delete (system skills ship with iHub and cannot be removed) */}
                                  {!skill.isSystem && (
                                    <button
                                      onClick={e => {
                                        e.stopPropagation();
                                        void handleDeleteSkill(skill.name);
                                      }}
                                      className="p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-full"
                                      title={t('admin.skills.delete', 'Delete')}
                                    >
                                      <Icon name="trash" className="h-4 w-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>

                      {/* Empty state */}
                      {sortedSkills.length === 0 && (
                        <div className="text-center py-12 bg-gray-50 dark:bg-gray-800">
                          <Icon
                            name="sparkles"
                            className="mx-auto h-12 w-12 text-gray-500 dark:text-gray-400"
                          />
                          <h3 className="mt-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                            {t('admin.skills.noSkills', 'No skills found')}
                          </h3>
                          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                            {t(
                              'admin.skills.noSkillsDescription',
                              'Get started by importing a skill package.'
                            )}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
        <ConfirmDialog {...confirmDialogProps} />
        <SaveSectionsBar leaveGuard />
      </div>
    </SaveSectionsProvider>
  );
}

export default AdminSkillsPage;

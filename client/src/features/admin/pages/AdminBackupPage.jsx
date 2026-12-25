// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import UploadConfigButton from '../components/UploadConfigButton';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import BackupSectionsField, { DEFAULT_BACKUP_SECTIONS } from '../components/BackupSectionsField';
import { formatBytes } from '../utils/systemResourcesFormat';

/**
 * The text of a failed import: what the server says happened to the live configuration, plus
 * how to fix the cause (`details.hint`, `details.reason`) when it knows.
 *
 * @param {Error} error - The failed request
 * @param {Function} t - i18next `t`
 * @returns {string}
 */
function importErrorText(error, t) {
  const data = error?.response?.data;
  if (data?.code !== 'IMPORT_FAILED') return apiErrorMessage(error, t, error?.message);
  const { hint, reason } = data.details || {};
  return [data.detail, hint, reason && `(${reason})`].filter(Boolean).join(' ');
}

/**
 * The token an admin types to confirm an import: the host this admin UI is
 * served from. It names the instance whose contents will be replaced, so a
 * restore meant for staging can't be confirmed on production by reflex.
 *
 * @returns {string}
 */
export function importConfirmationToken() {
  return window.location.host;
}

/**
 * Admin → Backup & Restore. Export downloads the chosen parts of the `contents/`
 * folder as a ZIP; Import replaces the parts such a ZIP contains.
 *
 * Choosing a file never uploads it (PL-B1): it opens a type-to-confirm dialog
 * naming the file, its size and what happens to the current contents; only
 * the confirm button sends `POST /admin/backup/_import`.
 */
function AdminBackupPage() {
  const { t } = useTranslation();
  const user = useOptionalAuth()?.user;
  // Only a member of the Governance group exports what other people wrote.
  const mayIncludeContent = user?.isGovernance === true;
  const [sections, setSections] = useState(DEFAULT_BACKUP_SECTIONS);
  const [exportLoading, setExportLoading] = useState(false);
  const [importLoading, setImportLoading] = useState(false);
  const [importMessage, setImportMessage] = useState('');
  // The ZIP the admin picked, waiting for the typed confirmation.
  const [pendingFile, setPendingFile] = useState(null);
  const [importError, setImportError] = useState(null);

  const handleExportConfig = async () => {
    setExportLoading(true);
    try {
      const include = encodeURIComponent(sections.join(','));
      const response = await makeAdminApiCall(`/admin/backup/export?include=${include}`, {
        method: 'GET',
        responseType: 'blob'
      });

      const blob = response.data;
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');

      const contentDisposition = response.headers['content-disposition'];
      const filenameMatch = contentDisposition && contentDisposition.match(/filename="(.+)"/);
      const filename = filenameMatch
        ? filenameMatch[1]
        : `ihub-config-backup-${new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-')}.zip`;

      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (error) {
      setImportMessage({
        type: 'error',
        text: t('admin.system.exportError', 'Failed to export configuration: {{error}}', {
          error: error.message
        })
      });
    } finally {
      setExportLoading(false);
    }
  };

  /**
   * The picker's change handler: checks the file type and opens the
   * confirmation. Nothing is uploaded here.
   *
   * @param {Event} event - Change event of the file input.
   */
  const handleFileChosen = event => {
    const file = event.target.files?.[0];
    // Reset the input so choosing the same file again opens the dialog again.
    event.target.value = '';
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.zip')) {
      setImportMessage({
        type: 'error',
        text: t('admin.system.importInvalidFile', 'Please select a ZIP file')
      });
      return;
    }

    setImportMessage('');
    setImportError(null);
    setPendingFile(file);
  };

  const cancelImport = () => {
    setPendingFile(null);
    setImportError(null);
  };

  /** Uploads the confirmed ZIP. Errors stay in the dialog so the admin can retry or cancel. */
  const handleImportConfirmed = async () => {
    const file = pendingFile;
    if (!file) return;

    setImportLoading(true);
    setImportError(null);

    try {
      const formData = new FormData();
      formData.append('backup', file);

      const response = await makeAdminApiCall('/admin/backup/_import', {
        method: 'POST',
        body: formData
      });

      const data = response.data || {};
      setPendingFile(null);
      setImportMessage({
        type: 'success',
        text: t(
          'admin.system.importSuccess',
          'Configuration imported successfully! {{fileCount}} files imported. Current configuration backed up as: {{backup}}',
          { fileCount: data.importedFiles, backup: data.backupPath }
        )
      });
    } catch (error) {
      setImportError(
        t('admin.system.importError', 'Failed to import configuration: {{error}}', {
          error: importErrorText(error, t)
        })
      );
    } finally {
      setImportLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
          {t('admin.nav.backup', 'Backup & Restore')}
        </h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          {t('admin.backup.description', 'Export and import your platform configuration')}
        </p>
      </div>

      <div className="space-y-6">
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xs border border-gray-200 dark:border-gray-700 p-6">
          <div className="flex items-start space-x-4">
            <div className="shrink-0 mt-1">
              <div className="p-3 rounded-full bg-green-100 dark:bg-green-900/50">
                <Icon name="archive-box" size="lg" className="text-green-700 dark:text-green-400" />
              </div>
            </div>
            <div className="flex-1">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
                {t('admin.system.backupTitle', 'Configuration Backup & Import')}
              </h3>
              <p className="text-gray-600 dark:text-gray-400 mb-4">
                {t(
                  'admin.system.backupDesc',
                  'Export your complete configuration as a ZIP file for disaster recovery, or import a configuration backup to restore your system. This includes all apps, models, groups, custom pages, and frontend customizations (CSS, HTML, etc.).'
                )}
              </p>

              <div
                className="bg-amber-50 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-700 rounded-md p-4 mb-4"
                data-testid="backup-sensitivity-callout"
              >
                <div className="flex">
                  <Icon
                    name="exclamation-triangle"
                    size="md"
                    className="text-amber-700 dark:text-amber-300 mt-0.5 mr-3 shrink-0"
                  />
                  <div>
                    <h4 className="text-sm font-medium text-amber-900 dark:text-amber-200">
                      {t('admin.backup.sensitivity.title', 'Store the export like a key')}
                    </h4>
                    <p className="text-sm text-amber-900 dark:text-amber-200 mt-1">
                      {sections.includes('keys')
                        ? t('admin.backup.sensitivity.body')
                        : t('admin.backup.sensitivity.bodyWithoutKeys')}
                    </p>
                  </div>
                </div>
              </div>

              <BackupSectionsField
                value={sections}
                onChange={setSections}
                mayIncludeContent={mayIncludeContent}
                disabled={exportLoading}
              />

              {importMessage && (
                <div
                  className={`p-4 rounded-md mb-4 ${
                    importMessage.type === 'success'
                      ? 'bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800'
                      : 'bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800'
                  }`}
                >
                  <div className="flex">
                    <Icon
                      name={importMessage.type === 'success' ? 'check' : 'warning'}
                      size="md"
                      className={`mt-0.5 mr-3 ${importMessage.type === 'success' ? 'text-green-500' : 'text-red-700'}`}
                    />
                    <p
                      className={`text-sm ${importMessage.type === 'success' ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}
                    >
                      {importMessage.text}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-4">
                <button
                  onClick={handleExportConfig}
                  disabled={exportLoading || sections.length === 0}
                  className={`inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-xs text-white ${
                    exportLoading || sections.length === 0
                      ? 'bg-gray-400 cursor-not-allowed'
                      : 'bg-green-700 hover:bg-green-800 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-green-500'
                  }`}
                >
                  {exportLoading ? (
                    <>
                      <svg
                        className="animate-spin -ml-1 mr-3 h-4 w-4 text-white"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                        />
                      </svg>
                      {t('admin.system.exporting', 'Creating Backup...')}
                    </>
                  ) : (
                    <>
                      <Icon name="download" size="md" className="mr-2" />
                      {t('admin.system.exportConfig', 'Export Configuration')}
                    </>
                  )}
                </button>

                <UploadConfigButton
                  accept=".zip,application/zip"
                  onChange={handleFileChosen}
                  uploading={importLoading}
                  label={t('admin.system.importConfig', 'Import Configuration')}
                  uploadingLabel={t('admin.system.importing', 'Importing Configuration...')}
                />
              </div>

              <div className="mt-4 text-sm text-gray-500 dark:text-gray-400">
                <p>
                  {t(
                    'admin.system.backupNote',
                    'Note: Imports will automatically create a backup of your current configuration before replacing it.'
                  )}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(pendingFile)}
        title={t('admin.backup.importConfirm.title', {
          name: pendingFile?.name || '',
          defaultValue: 'Replace all contents with "{{name}}"?'
        })}
        message={t('admin.backup.importConfirm.message')}
        consequences={
          pendingFile
            ? [
                t('admin.backup.importConfirm.file', {
                  name: pendingFile.name,
                  size: formatBytes(pendingFile.size),
                  defaultValue: 'File: {{name}} ({{size}})'
                }),
                t(
                  'admin.backup.importConfirm.preImportCopy',
                  'Current contents are kept as a pre-import copy in contents/.backups (the last 3 are kept).'
                ),
                t(
                  'admin.backup.importConfirm.signIn',
                  'Users, passwords and keys come from the file: you may have to sign in again.'
                )
              ]
            : []
        }
        typedConfirmation={{
          token: importConfirmationToken(),
          label: t('admin.backup.importConfirm.typeHost', "To confirm, type this server's address")
        }}
        confirmLabel={t('admin.backup.importConfirm.action', 'Import and replace')}
        busyLabel={t('admin.system.importing', 'Importing Configuration...')}
        danger
        busy={importLoading}
        error={importError}
        onConfirm={handleImportConfirmed}
        onDeny={cancelImport}
      />
    </div>
  );
}

export default AdminBackupPage;

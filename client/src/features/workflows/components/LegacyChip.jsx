// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The "Legacy" chip of a workflow or a run on the old node types. The server
 * says which ones are (`legacy` on a workflow or an execution, `engine` on a
 * run); the chip only shows it.
 */
function LegacyChip({ t }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning"
      title={t(
        'admin.workflows.legacy.chipTitle',
        'Uses the old node types and stops running when the old workflow engine is removed'
      )}
    >
      {t('admin.workflows.legacy.chip', 'Legacy')}
    </span>
  );
}

export default LegacyChip;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/**
 * The last step: the checked, redacted copy to download, the label map (once),
 * and what is kept until when.
 */
export default function RedactionResult({ job, onDownload, onDelete, onNew }) {
  const { t, i18n } = useTranslation();
  const expires = job.expiresAt
    ? new Date(job.expiresAt).toLocaleString(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    : null;
  const changes = job.userChanges || {};
  const redacted = Object.values(job.counts || {}).reduce((sum, count) => sum + count, 0);

  return (
    <section
      aria-labelledby="redaction-ready-title"
      className="rounded-lg border border-line bg-surface p-6"
      data-testid="redaction-ready"
    >
      <h2
        id="redaction-ready-title"
        className="text-lg font-semibold text-fg-strong flex items-center gap-2"
      >
        <Icon name="check-circle" className="h-6 w-6 text-success" aria-hidden="true" />
        {t('redaction.readyTitle')}
      </h2>
      <p className="mt-2 text-fg-secondary">{t('redaction.readyText', { count: redacted })}</p>
      {(changes.removed > 0 || changes.added > 0) && (
        <p className="mt-1 text-sm text-fg-muted">
          {[
            changes.removed > 0 && t('redaction.readyRemoved', { count: changes.removed }),
            changes.added > 0 && t('redaction.readyAdded', { count: changes.added })
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onDownload('result')}
          className="px-4 py-2 rounded-control bg-primary hover:bg-primary-hover text-on-primary font-medium flex items-center gap-2"
          data-testid="redaction-download"
        >
          <Icon name="download" className="h-5 w-5" aria-hidden="true" />
          {t('redaction.download', { name: job.resultName })}
        </button>
        {job.hasMapping && (
          <button
            type="button"
            onClick={() => onDownload('mapping')}
            className="px-4 py-2 rounded-control border border-button-secondary-border bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg flex items-center gap-2"
            data-testid="redaction-download-mapping"
          >
            <Icon name="table-cells" className="h-5 w-5" aria-hidden="true" />
            {t('redaction.downloadMapping')}
          </button>
        )}
      </div>
      {job.hasMapping && <p className="mt-2 text-sm text-fg-muted">{t('redaction.mappingOnce')}</p>}

      <p className="mt-5 text-sm text-fg-muted">
        {job.hasOriginal
          ? t('redaction.keptWithOriginal', { when: expires })
          : t('redaction.keptResultOnly', { when: expires })}
      </p>

      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
        <button
          type="button"
          onClick={onNew}
          className="px-4 py-2 rounded-control border border-button-secondary-border bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg"
        >
          {t('redaction.another')}
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="px-4 py-2 rounded-control text-danger hover:bg-danger-subtle flex items-center gap-2"
        >
          <Icon name="trash" className="h-5 w-5" aria-hidden="true" />
          {t('redaction.deleteNow')}
        </button>
      </div>
    </section>
  );
}

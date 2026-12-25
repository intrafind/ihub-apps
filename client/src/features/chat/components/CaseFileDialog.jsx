// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Icon from '../../../shared/components/Icon';
import { fetchCaseFile } from '../../../api/endpoints/runs';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { caseFileText, saveCaseFile } from '../../../utils/caseFile';

/**
 * "Save for support…": one answer as a case file (`docs/case-files.md`). The
 * person picks whether it holds the texts, sees the whole file as it will be
 * saved, and with texts confirms having read it. Nothing is sent anywhere.
 *
 * @param {Object} props
 * @param {string} props.runId - The run that gave the answer
 * @param {() => void} props.onClose
 * @returns {JSX.Element}
 */
export default function CaseFileDialog({ runId, onClose }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const baseId = useId();
  const [content, setContent] = useState('none');
  const [checked, setChecked] = useState(false);
  /** What was loaded, and for which choice: a late answer never shows under the other one. */
  const [loaded, setLoaded] = useState({ content: null });
  const { file, error } = loaded.content === content ? loaded : {};
  const withTexts = content === 'masked';

  useEffect(() => {
    let current = true;
    fetchCaseFile(runId, content).then(
      result => current && setLoaded({ content, file: result }),
      failure =>
        current &&
        setLoaded({
          content,
          error: failure?.code === 'EVIDENCE_NOT_RECORDED' ? 'missing' : 'failed'
        })
    );
    return () => {
      current = false;
    };
  }, [runId, content]);

  const errorText =
    error === 'missing'
      ? t(
          'caseFile.missing',
          'iHub kept no record of how this answer was made, so it cannot be saved.'
        )
      : t('caseFile.failed', 'The file could not be created. Please try again.');
  useEffect(() => {
    if (error) announce(errorText);
  }, [error, errorText, announce]);

  const choices = [
    {
      id: 'none',
      label: t('caseFile.withoutTexts', 'Without texts'),
      hint: t(
        'caseFile.withoutTextsHint',
        'The steps, tools, times and errors of this answer. No questions, answers or documents.'
      )
    },
    {
      id: 'masked',
      label: t('caseFile.withTexts', 'With texts'),
      hint: t(
        'caseFile.withTextsHint',
        'Also this chat up to the answer, the documents it used and the instructions of the app. E-mail addresses, phone, bank, card and tax numbers, links, keys and your own name are replaced.'
      )
    }
  ];

  return (
    <Modal isOpen onClose={onClose} labelledBy={`${baseId}-title`} zIndexClassName="z-[70]">
      <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
        <div className="min-w-0">
          <h2 id={`${baseId}-title`} className="text-lg font-semibold text-fg">
            {t('caseFile.title', 'Save for support')}
          </h2>
          <p className="mt-1 text-sm text-fg-secondary">
            {t(
              'caseFile.subtitle',
              'Saves this answer as a file on your device, so that somebody can find out what went wrong. Nothing is sent.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close', 'Close')}
          className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-muted hover:text-fg"
        >
          <Icon name="x" size="sm" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
        <fieldset className="space-y-2">
          <legend className="sr-only">{t('caseFile.choice', 'What the file holds')}</legend>
          {choices.map(choice => (
            <div key={choice.id} className="flex items-start gap-3">
              <input
                id={`${baseId}-${choice.id}-input`}
                type="radio"
                name={`${baseId}-content`}
                className="mt-1 accent-primary"
                checked={content === choice.id}
                onChange={() => {
                  setContent(choice.id);
                  setChecked(false);
                  // What was read before is not the file that comes now.
                  setLoaded({ content: null });
                }}
                aria-describedby={`${baseId}-${choice.id}`}
              />
              <div>
                <label
                  htmlFor={`${baseId}-${choice.id}-input`}
                  className="block cursor-pointer text-sm font-medium text-fg"
                >
                  {choice.label}
                </label>
                <p id={`${baseId}-${choice.id}`} className="text-sm text-fg-secondary">
                  {choice.hint}
                </p>
              </div>
            </div>
          ))}
        </fieldset>

        {withTexts && (
          <p className="rounded-lg border border-warning bg-warning-subtle px-3 py-2 text-sm text-warning">
            {t(
              'caseFile.warning',
              'Names of other people, addresses and business secrets are not found automatically. Read the file before you give it to anyone.'
            )}
          </p>
        )}

        <div>
          <h3 id={`${baseId}-preview`} className="mb-1 text-sm font-medium text-fg">
            {t('caseFile.preview', 'The whole file')}
          </h3>
          {error ? (
            <p className="text-sm text-danger">{errorText}</p>
          ) : file ? (
            <pre
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
              tabIndex={0}
              role="region"
              aria-labelledby={`${baseId}-preview`}
              data-testid="case-file-preview"
              className="h-64 overflow-auto rounded-lg border border-line bg-surface-muted p-3 text-xs whitespace-pre-wrap break-words text-fg"
            >
              {caseFileText(file)}
            </pre>
          ) : (
            <p className="h-64 text-sm text-fg-secondary">
              {t('caseFile.loading', 'Creating the file…')}
            </p>
          )}
        </div>

        {withTexts && file && (
          <label className="flex cursor-pointer items-start gap-3 text-sm text-fg">
            <input
              type="checkbox"
              className="mt-0.5 accent-primary"
              checked={checked}
              onChange={event => setChecked(event.target.checked)}
            />
            {t(
              'caseFile.confirm',
              'I have read the file, and it holds nothing that must stay here.'
            )}
          </label>
        )}
      </div>

      <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-4 py-2 text-sm font-medium text-fg hover:bg-surface-muted"
        >
          {t('common.cancel', 'Cancel')}
        </button>
        <button
          type="button"
          disabled={!file || (withTexts && !checked)}
          onClick={() => {
            if (saveCaseFile(file)) onClose();
            else setLoaded({ content, error: 'failed' });
          }}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('caseFile.save', 'Save file')}
        </button>
      </div>
    </Modal>
  );
}

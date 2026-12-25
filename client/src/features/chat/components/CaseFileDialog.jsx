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
        'Also this chat up to the answer, the documents it used and the instructions of the app. E-mail addresses, numbers, links, keys and your own name are replaced.'
      )
    }
  ];

  return (
    <Modal isOpen onClose={onClose} labelledBy={`${baseId}-title`} zIndexClassName="z-[70]">
      <div className="flex items-start justify-between gap-4 border-b border-gray-200 px-6 py-4 dark:border-gray-700">
        <div className="min-w-0">
          <h2
            id={`${baseId}-title`}
            className="text-lg font-semibold text-gray-900 dark:text-gray-100"
          >
            {t('caseFile.title', 'Save for support')}
          </h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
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
          className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-300 dark:hover:bg-gray-700 dark:hover:text-gray-200"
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
                className="mt-1 accent-indigo-600"
                checked={content === choice.id}
                onChange={() => {
                  setContent(choice.id);
                  setChecked(false);
                }}
                aria-describedby={`${baseId}-${choice.id}`}
              />
              <div>
                <label
                  htmlFor={`${baseId}-${choice.id}-input`}
                  className="block cursor-pointer text-sm font-medium text-gray-900 dark:text-gray-100"
                >
                  {choice.label}
                </label>
                <p
                  id={`${baseId}-${choice.id}`}
                  className="text-sm text-gray-600 dark:text-gray-300"
                >
                  {choice.hint}
                </p>
              </div>
            </div>
          ))}
        </fieldset>

        {withTexts && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
            {t(
              'caseFile.warning',
              'Names of other people, addresses and business secrets are not found automatically. Read the file before you give it to anyone.'
            )}
          </p>
        )}

        <div>
          <h3
            id={`${baseId}-preview`}
            className="mb-1 text-sm font-medium text-gray-900 dark:text-gray-100"
          >
            {t('caseFile.preview', 'The whole file')}
          </h3>
          {error ? (
            <p className="text-sm text-red-700 dark:text-red-300">{errorText}</p>
          ) : file ? (
            <pre
              tabIndex={0}
              role="region"
              aria-labelledby={`${baseId}-preview`}
              data-testid="case-file-preview"
              className="h-64 overflow-auto rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs whitespace-pre-wrap break-words text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
            >
              {caseFileText(file)}
            </pre>
          ) : (
            <p className="h-64 text-sm text-gray-600 dark:text-gray-300">
              {t('caseFile.loading', 'Creating the file…')}
            </p>
          )}
        </div>

        {withTexts && file && (
          <label className="flex cursor-pointer items-start gap-3 text-sm text-gray-900 dark:text-gray-100">
            <input
              type="checkbox"
              className="mt-0.5 accent-indigo-600"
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

      <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4 dark:border-gray-700">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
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
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('caseFile.save', 'Save file')}
        </button>
      </div>
    </Modal>
  );
}

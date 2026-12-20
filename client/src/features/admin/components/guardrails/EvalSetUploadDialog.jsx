// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../../shared/components/Modal';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import {
  CALLOUT_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';
import { uploadEvalSet } from '../../../../api/guardrailEvalAdminApi';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { ImportProblems, SET_LANGUAGES, languageLabel } from './evalUi';

const TITLE_ID = 'eval-set-upload-title';
const MAX_BYTES = 5 * 1024 * 1024;

/** The format a file name suggests. */
const formatOf = fileName => (/\.csv$/i.test(fileName || '') ? 'csv' : 'jsonl');

/**
 * Upload own sample texts as a JSONL or CSV file (#4433, slice 4). A file
 * with problems is refused with a list that names each line and field; the
 * texts of the file never come back.
 *
 * @param {Object} props
 * @param {() => void} props.onClose
 * @param {(set: Object) => void} props.onUploaded - With the new set's metadata
 * @param {string} [props.defaultLanguage]
 */
export default function EvalSetUploadDialog({ onClose, onUploaded, defaultLanguage = 'en' }) {
  const { t } = useTranslation();
  const [file, setFile] = useState(null);
  const [name, setName] = useState('');
  const [language, setLanguage] = useState(
    SET_LANGUAGES.includes(defaultLanguage) ? defaultLanguage : 'en'
  );
  const [format, setFormat] = useState('jsonl');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [tooLarge, setTooLarge] = useState(false);
  const announce = useAnnounce();
  useEffect(() => {
    if (tooLarge) {
      announce(t('admin.guardrails.evaluation.upload.tooLarge', 'The file is larger than 5 MB.'));
    }
  }, [tooLarge, announce, t]);
  useEffect(() => {
    if (error) announce(getAdminApiErrorMessage(error));
  }, [error, announce]);

  const pick = event => {
    const chosen = event.target.files?.[0] || null;
    setFile(chosen);
    setError(null);
    setTooLarge(Boolean(chosen && chosen.size > MAX_BYTES));
    if (chosen) {
      setFormat(formatOf(chosen.name));
      if (!name.trim()) setName(chosen.name.replace(/\.[^.]+$/, '').slice(0, 100));
    }
  };

  const submit = async event => {
    event.preventDefault();
    if (!file || tooLarge || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const set = await uploadEvalSet({ file, name: name.trim(), language, format });
      onUploaded(set);
    } catch (uploadError) {
      setError(uploadError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} labelledBy={TITLE_ID} isDirty={Boolean(file) && !busy}>
      <form onSubmit={submit} noValidate className="space-y-4 px-6 py-5" data-testid="eval-upload">
        <h2 id={TITLE_ID} className="text-lg font-semibold text-fg-strong">
          {t('admin.guardrails.evaluation.upload.title', 'Upload sample texts')}
        </h2>
        <p className={HELP_CLASS}>
          {t(
            'admin.guardrails.evaluation.upload.hint',
            'A JSONL file with one text per line, or a CSV file with the columns id, text, kind and value. At most 5 MB and 2,000 texts.'
          )}
        </p>
        <div>
          <label htmlFor="eval-upload-file" className={LABEL_CLASS}>
            {t('admin.guardrails.evaluation.upload.file', 'File')}
          </label>
          <input
            id="eval-upload-file"
            type="file"
            accept=".jsonl,.json,.csv,.txt,text/csv,application/x-ndjson"
            onChange={pick}
            aria-invalid={tooLarge ? 'true' : undefined}
            aria-describedby={tooLarge ? 'eval-upload-file-error' : undefined}
            className="block w-full text-sm"
          />
          {tooLarge && (
            <p id="eval-upload-file-error" className="mt-1 text-sm text-danger-strong">
              {t('admin.guardrails.evaluation.upload.tooLarge', 'The file is larger than 5 MB.')}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="eval-upload-name" className={LABEL_CLASS}>
            {t('admin.guardrails.evaluation.setNameLabel', 'Name')}
          </label>
          <input
            id="eval-upload-name"
            type="text"
            value={name}
            maxLength={100}
            onChange={event => setName(event.target.value)}
            className={INPUT_CLASS}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="eval-upload-language" className={LABEL_CLASS}>
              {t('admin.guardrails.evaluation.setLanguageLabel', 'Language of the texts')}
            </label>
            <select
              id="eval-upload-language"
              value={language}
              onChange={event => setLanguage(event.target.value)}
              className={INPUT_CLASS}
            >
              {SET_LANGUAGES.map(code => (
                <option key={code} value={code}>
                  {languageLabel(code, t)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="eval-upload-format" className={LABEL_CLASS}>
              {t('admin.guardrails.evaluation.upload.format', 'Format')}
            </label>
            <select
              id="eval-upload-format"
              value={format}
              onChange={event => setFormat(event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="jsonl">JSONL</option>
              <option value="csv">CSV</option>
            </select>
          </div>
        </div>
        {error && (
          <div className={CALLOUT_CLASS.danger}>
            <p>{getAdminApiErrorMessage(error)}</p>
            <ImportProblems error={error} />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON_CLASS}>
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="submit"
            disabled={!file || tooLarge || !name.trim() || busy}
            className={PRIMARY_BUTTON_CLASS}
          >
            {busy
              ? t('admin.guardrails.evaluation.upload.busy', 'Uploading…')
              : t('admin.guardrails.evaluation.upload.submit', 'Upload')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import Modal from '../../../shared/components/Modal';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { createInvestigation } from '../api';
import { FIELD_CLASS } from './parts';
import Spoken from './Spoken';

/** Creates a case. Mount it only while open, so every opening starts empty. */
export default function NewCaseDialog({ onClose, onCreated }) {
  const { t, i18n } = useTranslation();
  const formId = useId();
  const titleRef = useRef(null);
  const [form, setForm] = useState({
    title: '',
    reference: '',
    language: i18n.language?.startsWith('de') ? 'de' : 'en'
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const set = field => event => setForm({ ...form, [field]: event.target.value });

  const submit = async event => {
    event.preventDefault();
    if (!form.title.trim()) {
      setError(t('investigation.new.titleMissing', 'Enter a title.'));
      titleRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onCreated(await createInvestigation(form));
    } catch (failure) {
      setError(apiErrorMessage(failure, t));
      setSaving(false);
    }
  };

  const label = 'mb-1 block text-sm font-medium text-fg';
  const input = `w-full ${FIELD_CLASS}`;
  return (
    <Modal
      isOpen
      // The case is being made: closing now would open it behind the person's back.
      onClose={saving ? () => {} : onClose}
      isDirty={!saving && Boolean(form.title || form.reference)}
      labelledBy={`${formId}-heading`}
      initialFocusRef={titleRef}
    >
      <form onSubmit={submit} noValidate>
        <div className="space-y-4 px-6 py-5">
          <h2 id={`${formId}-heading`} className="text-lg font-semibold text-fg-strong">
            {t('investigation.list.new', 'New case')}
          </h2>
          <div>
            <label htmlFor={`${formId}-title`} className={label}>
              {t('investigation.new.title', 'Title')}
            </label>
            <input
              id={`${formId}-title`}
              ref={titleRef}
              required
              maxLength={300}
              value={form.title}
              onChange={set('title')}
              aria-describedby={error ? `${formId}-error` : undefined}
              className={input}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-reference`} className={label}>
              {t('investigation.new.reference', 'Reference number (optional)')}
            </label>
            <input
              id={`${formId}-reference`}
              maxLength={200}
              value={form.reference}
              onChange={set('reference')}
              className={input}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-language`} className={label}>
              {t('investigation.new.language', 'Language of the report')}
            </label>
            <select
              id={`${formId}-language`}
              value={form.language}
              onChange={set('language')}
              className={input}
            >
              <option value="de">Deutsch</option>
              <option value="en">English</option>
            </select>
          </div>
          {error && (
            <Spoken onAppear id={`${formId}-error`} className="text-sm text-danger">
              {error}
            </Spoken>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="submit" loading={saving}>
            {t('investigation.new.create', 'Create case')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

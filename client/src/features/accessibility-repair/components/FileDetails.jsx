// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_TITLE_LENGTH } from '../../../../../shared/pdfAccessibility/repair.js';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Button from '../../../shared/components/Button';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useNotedDraft } from '../hooks/useNotedDraft';
import LanguageSelect from './LanguageSelect';

/** The title a screen reader says first, and the language it reads in. */
function FileDetails({ file, onSave, onDraft }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [draft, setDraft] = useState({ title: file.title, language: file.language });
  const [state, setState] = useState({});
  const changes = {
    ...(draft.title.trim() !== file.title ? { title: draft.title.trim() } : {}),
    ...(draft.language !== file.language ? { language: draft.language } : {})
  };

  useNotedDraft(onDraft, 'details', Object.keys(changes).length > 0);
  const canSave = Object.keys(changes).length > 0 && Boolean(draft.title.trim());

  const save = async event => {
    event.preventDefault();
    if (!canSave || state.busy) return;
    setState({ busy: true });
    try {
      await onSave(changes);
      setState({});
      announce(t('accessibilityRepair.saved'));
    } catch (error) {
      setState({ error: apiErrorMessage(error, t, t('accessibilityRepair.failed')) });
    }
  };

  return (
    <form onSubmit={save} className="space-y-3">
      <div>
        <label htmlFor={id} className="block text-sm font-medium text-fg">
          {t('accessibilityRepair.details.name')}
        </label>
        <input
          id={id}
          type="text"
          lang={draft.language}
          maxLength={MAX_TITLE_LENGTH}
          value={draft.title}
          onChange={event => setDraft({ ...draft, title: event.target.value })}
          aria-describedby={`${id}-hint`}
          className="mt-1 min-h-9 w-full rounded-control border border-line-control bg-surface px-3 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        />
        <p id={`${id}-hint`} className="mt-1 text-sm text-fg-muted">
          {t('accessibilityRepair.details.nameHint')}
        </p>
      </div>
      <LanguageSelect
        label={t('accessibilityRepair.details.language')}
        value={draft.language}
        onChange={language => setDraft({ ...draft, language })}
      />
      {state.error && <AnnouncedError message={state.error} />}
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        loading={state.busy}
        // Not `disabled`: after saving the focus stays on it.
        aria-disabled={!canSave}
      >
        {t('accessibilityRepair.details.save')}
      </Button>
    </form>
  );
}

export default FileDetails;

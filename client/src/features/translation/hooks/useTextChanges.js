// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { changeTranslationText } from '../../../api/endpoints/documentTranslations';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { fromField, toField } from '../utils/marks';

const without = (entries, id) => {
  const { [id]: _removed, ...rest } = entries;
  return rest;
};

/**
 * What a person changes in the texts: drafts that are not saved yet, the
 * change that runs, and the text before it.
 *
 * Drafts stay when the person looks at another slide.
 *
 * @param {Object} record - The translation.
 * @param {(record: Object) => void} onChange - Gets the translation after each change.
 */
export function useTextChanges(record, onChange) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [drafts, setDrafts] = useState({});
  const [states, setStates] = useState({});
  const [before, setBefore] = useState({});

  const send = async (text, change) => {
    setStates(all => ({ ...all, [text.id]: { busy: true } }));
    try {
      const changed = await changeTranslationText(record.id, text.id, change);
      setStates(all => without(all, text.id));
      onChange(changed);
      announce(t('documentTranslation.review.saved', { count: changed.counts?.open || 0 }));
      return true;
    } catch (error) {
      const message = apiErrorMessage(error, t, t('documentTranslation.failed'));
      setStates(all => ({ ...all, [text.id]: { error: message } }));
      announce(message);
      return false;
    }
  };

  const setDraft = (id, draft) => setDrafts(all => ({ ...all, [id]: draft }));

  return {
    drafts,
    states,
    canUndo: id => id in before,
    edit: text => setDraft(text.id, { value: toField(text.text), applyToAll: false, isNew: true }),
    setDraft: (id, draft) => setDraft(id, { ...draft, isNew: false }),
    cancel: id => {
      setDrafts(all => without(all, id));
      setStates(all => without(all, id));
    },
    save: async text => {
      const { value, applyToAll } = drafts[text.id];
      // What is wrong with the new text is an open place again.
      const change = { text: fromField(value.trim()), checked: false, applyToAll };
      if (!(await send(text, change))) return;
      setBefore(all => ({
        ...all,
        [text.id]: { text: text.text, checked: text.checked, applyToAll }
      }));
      setDrafts(all => without(all, text.id));
    },
    undo: async text => {
      if (await send(text, before[text.id])) setBefore(all => without(all, text.id));
    },
    setChecked: (text, checked) => send(text, { checked })
  };
}

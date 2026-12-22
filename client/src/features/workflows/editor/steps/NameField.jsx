// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TextField } from './stepFields';

/**
 * The name of a row of a named list (inputs, values, fields). It is typed into
 * a draft: a name another row already has is shown as such and not written, so
 * two rows never merge and none is lost while the person types.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string} [props.hint]
 * @param {string} props.name
 * @param {string[]} props.others - The names the other rows have.
 * @param {(name: string) => void} props.onRename
 */
function NameField({ label, hint, name, others, onRename }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const taken = draft !== name && others.includes(draft);
  return (
    <TextField
      label={label}
      hint={
        taken
          ? t('workflows.stepEditor.hints.nameTaken', 'Another entry already has this name.')
          : hint
      }
      invalid={taken || !draft}
      value={draft}
      onChange={text => {
        const clean = text.replace(/[^A-Za-z0-9_-]/g, '').replace(/^[0-9-]+/, '');
        setDraft(clean);
        if (clean && !others.includes(clean)) onRename(clean);
      }}
      onBlur={() => setDraft(name)}
    />
  );
}

export default NameField;

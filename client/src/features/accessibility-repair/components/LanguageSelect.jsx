// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { languageNamer } from '../../../shared/utils/languageName';

/** The official languages of the EU, and those often read in its public offices. */
const LANGUAGES = [
  ...['bg', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fi', 'fr', 'ga', 'hr', 'hu', 'it', 'lt'],
  ...['lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'sl', 'sv', 'ar', 'fa', 'ru', 'tr', 'uk', 'no']
];

/** A list of languages by name. A value that is not in it, such as `de-AT`, is added. */
function LanguageSelect({ label, value, onChange, empty }) {
  const { i18n } = useTranslation();
  const id = useId();
  const nameOf = languageNamer(i18n.language);
  const options = [...new Set([...LANGUAGES, value].filter(Boolean))]
    .map(tag => ({ tag, name: nameOf(tag) }))
    .sort((one, other) => one.name.localeCompare(other.name, i18n.language));
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={event => onChange(event.target.value)}
        className="mt-1 min-h-9 w-full rounded-control border border-line-control bg-surface px-3 py-1.5 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      >
        {empty && <option value="">{empty}</option>}
        {options.map(({ tag, name }) => (
          <option key={tag} value={tag}>
            {name}
          </option>
        ))}
      </select>
    </div>
  );
}

export default LanguageSelect;

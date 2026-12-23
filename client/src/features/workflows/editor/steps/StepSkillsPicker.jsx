// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { FIELD_LABEL_CLASS } from './stepFields';

/** One skill: its name, and what it is for. */
function SkillRow({ name, description, checked, onChange }) {
  return (
    <li className="px-2 py-1.5">
      <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={checked}
          onChange={event => onChange(event.target.checked)}
        />
        <span className="min-w-0">
          <span className="break-words font-medium">{name}</span>
          {description && (
            <span className="line-clamp-2 text-xs text-fg-muted" title={description}>
              {description}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}

/**
 * The skills an Agent step works with. A skill the installation does not offer
 * (any more) stays in the list until it is unticked.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string} props.hint
 * @param {string[]|undefined} props.skills - The step's `skills`.
 * @param {Array<{name: string, description?: string}>|null} props.catalog - Null while it is not
 *   loaded, or where skills are switched off.
 * @param {(skills: string[]|undefined) => void} props.onChange
 */
function StepSkillsPicker({ label, hint, skills, catalog, onChange }) {
  const { t } = useTranslation();
  const selected = Array.isArray(skills) ? skills : [];
  const offered = catalog || [];
  const gone = selected
    .filter(name => !offered.some(skill => skill.name === name))
    .map(name => ({
      name,
      title: catalog
        ? t('workflows.stepEditor.notAvailable', '{{name}} (not available)', { name })
        : name
    }));
  if (offered.length === 0 && gone.length === 0) return null;

  const toggle = (name, on) => {
    const next = on ? [...selected, name] : selected.filter(other => other !== name);
    onChange(next.length ? next : undefined);
  };

  return (
    <fieldset className="space-y-2" data-testid="step-skills">
      <legend className={FIELD_LABEL_CLASS}>{label}</legend>
      <p className="text-xs text-fg-muted">{hint}</p>
      <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-control border border-line">
        {[...gone, ...offered].map(({ name, title, description }) => (
          <SkillRow
            key={name}
            name={title || name}
            description={description}
            checked={selected.includes(name)}
            onChange={on => toggle(name, on)}
          />
        ))}
      </ul>
    </fieldset>
  );
}

export default StepSkillsPicker;

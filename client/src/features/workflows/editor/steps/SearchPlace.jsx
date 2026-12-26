// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { groupProjectOptions } from '../../utils/projectNodeConfig';
import { CheckboxField, NumberField, SelectField, TextField } from './stepFields';
import { localText, setField } from './stepText';
import { isRefValue } from './stepValues';

/**
 * Where a Find documents step searches: a project or a search profile, asked
 * at the start or always the same one, and whether a model searches again.
 *
 * @module features/workflows/editor/steps/SearchPlace
 */

/** The Start inputs of one type (`search`, `project`), as `[name, input]`. */
export function startInputsOfType(workflow, type) {
  const start = (workflow?.steps || []).find(entry => entry.kind === 'start');
  return Object.entries(start?.inputs || {}).filter(([, input]) => input?.type === type);
}

/** The translation keys of the groups of a project list. */
const PROJECT_GROUPS = Object.freeze({
  mine: ['projects.list.filters.mine', 'Mine'],
  shared: ['projects.list.filters.shared', 'Shared with me'],
  apps: ['projects.list.filters.apps', 'From apps']
});

/** What a select calls a project input, and a fixed project. */
const INPUT = 'project:';
const FIXED = 'fixed:';

/** The `project` of a step as a choice of a select. */
export function projectChoiceOf(project) {
  if (isRefValue(project)) return project.ref ? `${INPUT}${project.ref}` : '';
  return typeof project === 'string' && project ? `${FIXED}${project}` : '';
}

/** A choice of a select as the `project` of a step; undefined for anything else. */
export function projectOfChoice(choice) {
  if (choice?.startsWith(INPUT)) return { ref: choice.slice(INPUT.length) };
  if (choice?.startsWith(FIXED)) return choice.slice(FIXED.length);
  return undefined;
}

/**
 * The projects a step can search, for a select: the project inputs of Start,
 * and below them the projects this person may use.
 *
 * @param {Object} workflow
 * @param {string|{ref: string}|undefined} project - The step's `project`: it stays in the list.
 * @param {Object[]|null|undefined} projects - The projects of the catalog; null while they load.
 * @returns {{inputs: Array<[string, string]>, unlisted: Array<[string, string]>, groups: Object[]}}
 */
export function useProjectChoices(workflow, project, projects) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const inputs = startInputsOfType(workflow, 'project').map(([name, input]) => [
    `${INPUT}input.${name}`,
    t('workflows.stepEditor.askedProject', 'Asked at the start: “{{name}}”', {
      name: localText(input.label, language) || name
    })
  ]);
  const groups = groupProjectOptions(projects, language).map(({ group, options }) => ({
    id: group,
    label: t(...PROJECT_GROUPS[group]),
    options: options.map(({ id, name }) => [`${FIXED}${id}`, name])
  }));
  const current = projectChoiceOf(project);
  const listed = [...inputs, ...groups.flatMap(group => group.options)].some(
    ([value]) => value === current
  );
  const name = isRefValue(project) ? project.ref : project;
  const unlisted =
    current && !listed
      ? [
          [
            current,
            !projects
              ? name
              : t('workflows.stepEditor.notAvailable', '{{name}} (not available)', { name })
          ]
        ]
      : [];
  return { inputs, unlisted, groups };
}

/** The project a step searches: asked at the start, or always the same one. */
export function ProjectField({ step, workflow, onChange, projects }) {
  const { t } = useTranslation();
  const { inputs, unlisted, groups } = useProjectChoices(workflow, step.project, projects);
  const fixed = typeof step.project === 'string' && step.project;
  return (
    <SelectField
      label={t('workflows.stepEditor.fields.project', 'The project to search')}
      required
      value={projectChoiceOf(step.project)}
      options={[
        ['', t('workflows.stepEditor.chooseProject', 'Choose a project…')],
        ...unlisted,
        ...inputs
      ]}
      groups={groups}
      onChange={choice => onChange(setField(step, 'project', projectOfChoice(choice)))}
      hint={
        fixed
          ? t(
              'workflows.stepEditor.hints.projectFixed',
              'Every run searches this project. Whoever runs the workflow needs access to it.'
            )
          : t(
              'workflows.stepEditor.hints.project',
              'To ask for the project at each start, add an input of the type “Project” to Start. Without searches below, the step goes through every document of the project.'
            )
      }
    />
  );
}

/**
 * The iFinder search profile a step searches in. Nothing without a profile to
 * choose: then every search runs in the default one.
 *
 * @param {Object} props
 * @param {string|{ref: string}|undefined} props.value - The step's `profile`.
 * @param {(profile: string|undefined) => void} props.onChange
 * @param {Array<{id: string, name?: string}>|null|undefined} props.profiles - Null until loaded.
 * @param {() => void} [props.onShow] - Asks for the profiles; called when the field appears.
 */
export function ProfileField({ value, onChange, profiles, onShow }) {
  const { t } = useTranslation();
  useEffect(() => {
    onShow?.();
  }, [onShow]);
  const stored = isRefValue(value) ? value.ref : value;
  if (!profiles?.length && !stored) return null;
  const listed = profiles?.some(profile => profile.id === stored);
  return (
    <SelectField
      label={t('workflows.stepEditor.fields.profile', 'Search profile')}
      hint={t(
        'workflows.stepEditor.hints.profile',
        'Whoever runs the workflow needs access to this profile in iFinder.'
      )}
      value={stored}
      options={[
        ['', t('workflows.stepEditor.defaultProfile', 'Default search profile')],
        ...(stored && !listed
          ? [
              [
                stored,
                !profiles || isRefValue(value)
                  ? stored
                  : t('workflows.stepEditor.notAvailable', '{{name}} (not available)', {
                      name: stored
                    })
              ]
            ]
          : []),
        ...(profiles || []).map(profile => [profile.id, profile.name || profile.id])
      ]}
      onChange={next => next !== stored && onChange(next)}
    />
  );
}

/** Whether a model reads what was found and searches again for what is missing. */
export function RefineFields({ value, onChange }) {
  const { t } = useTranslation();
  const set = (field, next) => onChange(setField(value, field, next));
  return (
    <>
      <CheckboxField
        label={t('workflows.stepEditor.fields.refine', 'Search again for what is missing')}
        hint={t(
          'workflows.stepEditor.hints.refine',
          'After the searches, the model reads the titles found and adds searches until it has enough.'
        )}
        value={value}
        onChange={on =>
          onChange(
            on
              ? {
                  maxRounds: 2,
                  judge: t(
                    'workflows.stepEditor.refineJudge',
                    'Name searches for the topics that no document found so far covers.'
                  )
                }
              : undefined
          )
        }
      />
      {value && (
        <div className="space-y-3 rounded-control border border-line p-2" data-testid="step-refine">
          <NumberField
            label={t('workflows.stepEditor.fields.maxRounds', 'At most this many rounds')}
            required
            value={value.maxRounds}
            min={1}
            max={5}
            onChange={next => set('maxRounds', next)}
          />
          <TextField
            label={t('workflows.stepEditor.fields.judge', 'What the model looks for')}
            required
            rows={3}
            value={value.judge}
            onChange={next => set('judge', next)}
          />
        </div>
      )}
    </>
  );
}

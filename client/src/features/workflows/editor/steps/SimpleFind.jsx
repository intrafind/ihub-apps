// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import {
  projectChoiceOf,
  projectOfChoice,
  startInputsOfType,
  useProjectChoices
} from './SearchPlace';
import { PICKED_SEARCH_LIMIT, SIMPLE_FIND_LIMIT } from './simpleSteps';
import { SelectField, TextField } from './stepFields';
import { localText, setField } from './stepText';

/** The choice "Search for words"; a picked search is chosen by its reference. */
const WORDS = 'words';

/**
 * Find documents in a personal workflow, in words: where it looks (iFinder, a
 * search or a project asked at the start, or one of the person's projects)
 * and what it looks for.
 *
 * @param {Object} props
 * @param {Object} props.step
 * @param {Object} props.workflow
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 * @param {Object[]|null} [props.projects] - The projects this person may use.
 * @param {{ifinder: boolean, project: boolean}|null} [props.places] - Where documents can be
 *   searched here; null while it is not known.
 */
function SimpleFind({ step, workflow, onChange, projects: usable, places = null }) {
  const { t, i18n } = useTranslation();
  const picked = typeof step.search?.ref === 'string' ? step.search.ref : '';
  const inProject = step.source === 'project' ? projectChoiceOf(step.project) : '';
  const projects = useProjectChoices(workflow, inProject ? step.project : undefined, usable);
  const searches = startInputsOfType(workflow, 'search').map(([name, input]) => [
    `input.${name}`,
    t('workflows.simpleSteps.values.lookInSearch', 'In the search “{{name}}”', {
      name: localText(input.label, i18n.language) || name
    })
  ]);
  const options = [...searches, ...projects.unlisted, ...projects.inputs];
  const query = step.queries?.[0];
  // A search over all documents needs iFinder: without it the step would only fail.
  const noSearch = places !== null && !places.ifinder;
  const fails = noSearch && !inProject;

  const chooseWhere = choice => {
    const { search: _search, project: _project, ...rest } = step;
    const inIfinder = { ...rest, source: 'ifinder' };
    const project = projectOfChoice(choice);
    if (project) {
      const { profile: _profile, ...kept } = rest;
      onChange({ ...kept, source: 'project', project, limit: PICKED_SEARCH_LIMIT });
    } else if (choice && choice !== WORDS) {
      const { queries: _queries, ...kept } = inIfinder;
      onChange({
        ...kept,
        search: { ref: choice },
        limit: PICKED_SEARCH_LIMIT
      });
    } else onChange({ ...inIfinder, limit: SIMPLE_FIND_LIMIT });
  };

  const whereHint = () => {
    if (picked) {
      return t(
        'workflows.simpleSteps.hints.lookInSearch',
        'It goes through every document of the search picked at the start, up to 1,000.'
      );
    }
    if (!inProject) return undefined;
    return typeof step.project === 'string'
      ? t(
          'workflows.simpleSteps.hints.lookInFixedProject',
          'It searches the documents of this project. Without search words it goes through all of them, up to 1,000. Whoever runs the workflow needs access to the project.'
        )
      : t(
          'workflows.simpleSteps.hints.lookInProject',
          'It searches the documents of the project picked at the start. Without search words it goes through all of them, up to 1,000.'
        );
  };

  return (
    <>
      {fails && (
        <p
          data-testid="find-no-search"
          className="rounded-control bg-warning-subtle px-2 py-1 text-sm text-warning"
        >
          {t(
            'workflows.simpleSteps.hints.noSearch',
            'This step cannot run here: the search over all documents (iFinder) is not set up. Choose a project, or add an input of the type “Project” to Start.'
          )}
        </p>
      )}
      {(options.length > 0 || projects.groups.length > 0 || picked) && (
        <SelectField
          label={t('workflows.simpleSteps.fields.lookIn', 'Where should it look?')}
          hint={whereHint()}
          value={picked || inProject || WORDS}
          options={[
            ...(noSearch && !fails
              ? []
              : [[WORDS, t('workflows.simpleSteps.values.lookForWords', 'Search for words')]]),
            ...options
          ]}
          groups={projects.groups}
          onChange={chooseWhere}
        />
      )}
      {!picked && (
        <TextField
          label={t('workflows.simpleSteps.fields.lookFor', 'What should it look for?')}
          hint={
            inProject
              ? t(
                  'workflows.simpleSteps.hints.lookForInProject',
                  'Search words. Leave it empty to go through every document of the project.'
                )
              : t(
                  'workflows.simpleSteps.hints.lookFor',
                  'Search words, as you would type them into the search.'
                )
          }
          required={!inProject}
          value={typeof query === 'string' ? query : ''}
          onChange={words => {
            const rest = (step.queries || []).slice(1);
            // In a project an empty field means every document.
            const next = words || !inProject ? [words, ...rest] : rest;
            onChange(setField(step, 'queries', next));
          }}
        />
      )}
    </>
  );
}

export default SimpleFind;

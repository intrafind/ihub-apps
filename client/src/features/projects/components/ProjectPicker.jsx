// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import SearchPicker, { SearchPickerPanel } from '../../../shared/components/SearchPicker';
import { projectDisplayName, projectPickerSections } from '../utils/projectView';

/** The props of the shared picker for a list of projects, in the project sections. */
function useProjectOptions({ projects, isDisabled, describe }) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const sectionsOf = useCallback(
    search => {
      const labels = {
        mine: t('projects.picker.sections.mine', 'My projects'),
        shared: t('projects.picker.sections.shared', 'Shared with me'),
        admin: t('projects.picker.sections.admin', 'From the administrators')
      };
      return projectPickerSections(projects, { search, language }).map(section => ({
        id: section.id,
        label: labels[section.id],
        options: section.projects.map(project => ({
          id: project.id,
          label: projectDisplayName(project, language),
          detail: describe ? describe(project) : '',
          disabled: isDisabled ? isDisabled(project) : false
        }))
      }));
    },
    [projects, language, describe, isDisabled, t]
  );
  const texts = useMemo(
    () => ({
      search: t('projects.picker.search', 'Search projects'),
      noMatches: t('projects.picker.noMatches', 'No project matches.'),
      empty: t('projects.picker.empty', 'There is no project to choose.')
    }),
    [t]
  );
  return { sectionsOf, texts, icon: 'folder', testId: 'project-picker' };
}

/**
 * The project picker's panel: the shared {@link SearchPickerPanel} over
 * projects in sections (mine, shared with me, from the administrators). One
 * project is picked (`multiple: false`) or several are ticked
 * (`multiple: true`). Shown inline (in a dialog) or in {@link ProjectPicker}'s
 * popover.
 *
 * @param {Object} props - Those of {@link SearchPickerPanel} except the options, and:
 * @param {Array<Object>} props.projects - The projects to offer.
 * @param {(project: Object) => boolean} [props.isDisabled] - A project that cannot be picked now.
 * @param {(project: Object) => string} [props.describe] - A second line for a project.
 * @returns {JSX.Element}
 */
export function ProjectPickerPanel({ projects, isDisabled, describe, ...props }) {
  const options = useProjectOptions({ projects, isDisabled, describe });
  return <SearchPickerPanel {...options} {...props} />;
}

/**
 * The project picker in a popover: the shared {@link SearchPicker} over
 * projects, opened from a trigger button.
 *
 * @param {Object} props - Those of {@link SearchPicker} except the options, and
 *   `projects`, `isDisabled` and `describe` as in {@link ProjectPickerPanel}.
 * @returns {JSX.Element}
 */
function ProjectPicker({ projects, isDisabled, describe, ...props }) {
  const options = useProjectOptions({ projects, isDisabled, describe });
  return <SearchPicker {...options} {...props} />;
}

export default ProjectPicker;

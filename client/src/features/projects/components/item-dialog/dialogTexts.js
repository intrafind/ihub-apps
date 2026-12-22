// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of the "Add item" dialog that depend on what it adds to: a project
 * (`'project'`) or a scheduled task (`'task'`, "Add source").
 *
 * `option` labels the dialog's one checkbox. For a project it pins the item;
 * for a task it has the source read again before every run. Either way the tabs
 * hand it to the API as `pinned` of the request; the task's API
 * (`tasks/utils/taskSources.js`) turns it into `refreshOnRun`.
 *
 * @param {Function} t - i18next `t`.
 * @param {'project'|'task'} [variant]
 * @returns {{title: string, option: string, projectTab: string|null, cloudHint: string,
 *   cloudAdd: string, linkHint: string, linkNoProjects: string, linkNoItems: string,
 *   linkAlready: string, linkSubmitNone: string, linkSubmit: (count: number) => string}}
 *   `projectTab` null: the tab is named after its item kind.
 */
export function itemDialogTexts(t, variant = 'project') {
  if (variant === 'task') {
    return {
      title: t('scheduledTasks.sources.dialogTitle', 'Add source'),
      option: t('scheduledTasks.sources.refresh', 'Read again before every run'),
      projectTab: t('scheduledTasks.sources.projectTab', 'Project'),
      cloudHint: t(
        'scheduledTasks.sources.cloudHint',
        'The files are read with your account, now and before every run if you keep the option on.'
      ),
      cloudAdd: t('scheduledTasks.sources.cloudAdd', 'Add to task'),
      linkHint: t(
        'scheduledTasks.sources.projectHint',
        'Use a whole project or single documents of it. A run reads them with your access.'
      ),
      linkNoProjects: t('scheduledTasks.sources.noProjects', 'There is no project you can use.'),
      linkNoItems: t(
        'scheduledTasks.sources.noItems',
        'This project has no documents a task can read.'
      ),
      linkAlready: t('scheduledTasks.sources.already', 'Already added'),
      linkSubmitNone: t('scheduledTasks.sources.submitDocumentsNone', 'Add documents'),
      linkSubmit: count =>
        t('scheduledTasks.sources.submitDocuments', {
          count,
          defaultValue_one: 'Add {{count}} document',
          defaultValue_other: 'Add {{count}} documents'
        })
    };
  }
  return {
    title: t('projects.addItem.title', 'Add item'),
    option: t('projects.addItem.pinned', 'Pinned (always in the prompt)'),
    projectTab: null,
    cloudHint: t(
      'projects.addItem.cloudHint',
      'The text of each picked file is taken now, with your account. Refresh an item later to take it again.'
    ),
    cloudAdd: t('projects.addItem.cloudAdd', 'Add to project'),
    linkHint: t(
      'projects.addItem.linkHint',
      'Linked documents are not copied: chats read the original, so changes there show here too. Someone who uses this project sees a linked document only if they may use its project as well.'
    ),
    linkNoProjects: t('projects.addItem.linkNoProjects', 'There is no other project you can use.'),
    linkNoItems: t('projects.addItem.linkNoItems', 'This project has no documents.'),
    linkAlready: t('projects.addItem.linkAlready', 'Already linked'),
    linkSubmitNone: t('projects.addItem.linkSubmitNone', 'Link documents'),
    linkSubmit: count => t('projects.addItem.linkSubmit', 'Link {{count}} documents', { count })
  };
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import GroupMultiSelect from './GroupMultiSelect';
import LinesTextarea from './LinesTextarea';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  SECONDARY_BUTTON_CLASS
} from './formStyles';
import { toggleIn } from '../utils/modelRoutingForm';

/** Whether an entry can be saved: it must name at least one group that reviews. */
export function reviewerEntryComplete(entry) {
  return Array.isArray(entry?.groups) && entry.groups.length > 0;
}

/**
 * Admin → Models → Routing: reviewer groups of approval requests (#4515).
 * Each entry names the groups whose members review and the requests they see:
 * by the chat's level, the app and the requester's groups. An empty field
 * means "any". Admins review every request anyway.
 *
 * @param {Object} props
 * @param {Array<Object>} props.reviewers - `review.reviewers`
 * @param {Array<{id: string}>} props.levels - The levels of the settings
 * @param {(id: string) => string} props.levelName
 * @param {Array<{id: string, name?: string}>} [props.availableGroups] - The groups of
 *   groups.json, offered in the group fields
 * @param {(reviewers: Array<Object>) => void} props.onChange
 */
export default function RoutingReviewersEditor({
  reviewers = [],
  levels = [],
  levelName,
  availableGroups = [],
  onChange
}) {
  const { t } = useTranslation();
  // Stable keys for the entries, which carry no id: one per entry, removed with it.
  const keys = useRef({ next: 0, list: [] }).current;
  while (keys.list.length < reviewers.length) keys.list.push(keys.next++);
  if (keys.list.length > reviewers.length) keys.list.length = reviewers.length;
  const remove = index => {
    keys.list.splice(index, 1);
    onChange(reviewers.filter((_, at) => at !== index));
  };
  const change = (index, patch) =>
    onChange(reviewers.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));

  return (
    <div className="space-y-3" data-testid="routing-reviewers">
      <div>
        <h3 className="text-sm font-medium text-fg">
          {t('admin.modelRouting.reviewers.title', 'Reviewer groups')}
        </h3>
        <p className={HELP_CLASS}>
          {t(
            'admin.modelRouting.reviewers.help',
            'Business experts who review requests besides the administrators. They see only the requests that match their entry and get no other admin rights. Leave a field empty to match everything.'
          )}
        </p>
      </div>
      {reviewers.map((entry, index) => {
        const groupsMissing = !reviewerEntryComplete(entry);
        // Levels the entry names that the settings no longer have: shown so they can be unticked.
        const unknownLevels = (entry.levels || []).filter(
          id => !levels.some(level => level.id === id)
        );
        return (
          <fieldset
            key={keys.list[index]}
            className="space-y-3 rounded-md border border-border p-4"
            data-testid={`routing-reviewer-${index}`}
          >
            <legend className="sr-only">
              {entry.name ||
                t('admin.modelRouting.reviewers.entry', 'Reviewer group {{number}}', {
                  number: index + 1
                })}
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLASS} htmlFor={`reviewer-name-${index}`}>
                  {t('admin.modelRouting.reviewers.name', 'Name')}
                </label>
                <input
                  id={`reviewer-name-${index}`}
                  className={INPUT_CLASS}
                  value={entry.name || ''}
                  maxLength={200}
                  onChange={event => change(index, { name: event.target.value })}
                />
              </div>
              <div>
                <GroupMultiSelect
                  id={`reviewer-groups-${index}`}
                  label={t('admin.modelRouting.reviewers.groups', 'Groups that review')}
                  value={entry.groups || []}
                  onChange={groups => change(index, { groups })}
                  availableGroups={availableGroups}
                  commitOnBlur
                  invalid={groupsMissing}
                  describedBy={`reviewer-groups-help-${index}`}
                />
                <p
                  id={`reviewer-groups-help-${index}`}
                  className={groupsMissing ? 'mt-1 text-xs text-danger' : HELP_CLASS}
                >
                  {groupsMissing
                    ? t(
                        'admin.modelRouting.reviewers.groupsMissing',
                        'Name at least one group, or remove this reviewer group, to save.'
                      )
                    : t(
                        'admin.modelRouting.reviewers.groupsHelp',
                        'Pick groups from the list. Members of groups that inherit from a group count too.'
                      )}
                </p>
              </div>
            </div>
            <div>
              <span className={LABEL_CLASS} id={`reviewer-levels-${index}`}>
                {t('admin.modelRouting.reviewers.levels', 'Levels')}
              </span>
              <div
                className="mt-1 flex flex-wrap gap-x-4 gap-y-2"
                role="group"
                aria-labelledby={`reviewer-levels-${index}`}
              >
                {levels.map(level => (
                  <label key={level.id} className="inline-flex items-center gap-2 text-sm text-fg">
                    <input
                      type="checkbox"
                      className={CHECKBOX_CLASS}
                      checked={(entry.levels || []).includes(level.id)}
                      onChange={() => change(index, { levels: toggleIn(entry.levels, level.id) })}
                    />
                    {levelName(level.id)}
                  </label>
                ))}
                {unknownLevels.map(id => (
                  <label key={id} className="inline-flex items-center gap-2 text-sm text-danger">
                    <input
                      type="checkbox"
                      className={CHECKBOX_CLASS}
                      checked
                      onChange={() => change(index, { levels: toggleIn(entry.levels, id) })}
                    />
                    {t('admin.modelRouting.reviewers.unknownLevel', '{{id}} (no such level)', {
                      id
                    })}
                  </label>
                ))}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLASS} htmlFor={`reviewer-apps-${index}`}>
                  {t('admin.modelRouting.reviewers.apps', 'Apps (IDs)')}
                </label>
                <LinesTextarea
                  id={`reviewer-apps-${index}`}
                  rows={2}
                  className={MONO_INPUT_CLASS}
                  lines={entry.apps}
                  onLines={apps => change(index, { apps })}
                />
              </div>
              <div>
                <GroupMultiSelect
                  id={`reviewer-requester-groups-${index}`}
                  label={t(
                    'admin.modelRouting.reviewers.requesterGroups',
                    'Requests from these groups'
                  )}
                  value={entry.requesterGroups || []}
                  onChange={requesterGroups => change(index, { requesterGroups })}
                  availableGroups={availableGroups}
                  commitOnBlur
                />
              </div>
            </div>
            <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => remove(index)}>
              {t('admin.modelRouting.reviewers.remove', 'Remove reviewer group')}
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        className={SECONDARY_BUTTON_CLASS}
        data-testid="routing-reviewer-add"
        onClick={() =>
          onChange([
            ...reviewers,
            { name: '', groups: [], levels: [], apps: [], requesterGroups: [] }
          ])
        }
      >
        {t('admin.modelRouting.reviewers.add', 'Add a reviewer group')}
      </button>
    </div>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Modal from '../../../shared/components/Modal';
import SearchPicker, { flatSections } from '../../../shared/components/SearchPicker';
import { AddButton, PickedHeading, RemoveButton } from '../../../shared/components/PickerFields';
import { CheckboxSwitch, actionNames } from '../../../shared/components/ConnectedSystemsField';

/** From this many actions on, the dialog has a search field. */
const SEARCH_FROM = 8;

const actionsOf = binding => (Array.isArray(binding?.actions) ? binding.actions : []);

/** The actions of a system as entries with a name, a title and a description. */
const actionEntries = system =>
  (Array.isArray(system?.actions) ? system.actions : [])
    .map(action => (typeof action === 'string' ? { name: action } : action))
    .filter(action => action?.name)
    .map(action => ({
      name: action.name,
      title: action.title || action.name,
      description: action.description
    }));

/** The names that are among the entries, in the order the system lists them. */
const namesIn = (entries, names) =>
  entries.map(entry => entry.name).filter(name => names.includes(name));

/**
 * The dialog that switches the actions of one connected system on and off.
 * Nothing changes before "Apply"; a system needs at least one action.
 */
function ActionsDialog({ system, selected, maxActions, onApply, onClose }) {
  const { t } = useTranslation();
  const titleId = useId();
  const entries = useMemo(() => actionEntries(system), [system]);
  // An action the system no longer offers is dropped.
  const [chosen, setChosen] = useState(() => namesIn(entries, selected));
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const shown = query
    ? entries.filter(entry =>
        `${entry.title} ${entry.name} ${entry.description || ''}`.toLowerCase().includes(query)
      )
    : entries;
  const full = chosen.length >= maxActions;
  const dirty = namesIn(entries, chosen).join('\n') !== namesIn(entries, selected).join('\n');
  const link =
    'text-sm font-medium text-primary-fg hover:underline focus:outline-hidden focus:ring-2 focus:ring-focus rounded-sm';

  // Outside the form in the DOM, so Enter in the dialog never submits it.
  return createPortal(
    <Modal
      isOpen
      onClose={onClose}
      isDirty={dirty}
      labelledBy={titleId}
      maxWidthClassName="max-w-xl"
      surfaceClassName="bg-surface"
    >
      {({ requestClose }) => (
        <>
          <div className="border-b border-line p-4 sm:p-5">
            <h2 id={titleId} className="text-lg font-semibold text-fg">
              {t('agents.editor.tools.actionsTitle', { name: system.label })}
            </h2>
            <p className="mt-1 text-sm text-fg-tertiary">
              {t('agents.editor.tools.actionsHint', { max: maxActions })}
            </p>
            {entries.length >= SEARCH_FROM && (
              <div
                data-focus-frame
                className="mt-3 flex items-center gap-2 rounded-lg border border-line-control bg-control px-3 focus-within:ring-2 focus-within:ring-focus"
              >
                <Icon name="search" size="sm" className="shrink-0 text-fg-tertiary" />
                <input
                  type="text"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  aria-label={t('agents.editor.tools.searchActions')}
                  placeholder={t('agents.editor.tools.searchActions')}
                  className="w-full border-0 bg-transparent py-2 text-sm text-fg placeholder-fg-subtle focus:outline-hidden focus:ring-0"
                />
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="flex-1 text-sm text-fg-secondary">
                {t('agents.editor.tools.actionsCount', {
                  on: chosen.length,
                  total: entries.length
                })}
              </span>
              <button
                type="button"
                className={link}
                onClick={() =>
                  setChosen(prev =>
                    [...new Set([...prev, ...shown.map(entry => entry.name)])].slice(0, maxActions)
                  )
                }
              >
                {t('agents.editor.tools.allOn')}
              </button>
              <button
                type="button"
                className={link}
                onClick={() =>
                  setChosen(prev => prev.filter(name => !shown.some(entry => entry.name === name)))
                }
              >
                {t('agents.editor.tools.allOff')}
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
            {shown.length === 0 && (
              <p className="text-sm text-fg-tertiary">{t('searchPicker.noMatches')}</p>
            )}
            {shown.map(entry => {
              const on = chosen.includes(entry.name);
              return (
                <CheckboxSwitch
                  key={entry.name}
                  checked={on}
                  disabled={!on && full}
                  onChange={checked =>
                    setChosen(prev =>
                      checked ? [...prev, entry.name] : prev.filter(name => name !== entry.name)
                    )
                  }
                  label={entry.title}
                  help={entry.description}
                />
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line p-4">
            {chosen.length === 0 && (
              <p className="flex-1 text-sm text-warning">{t('agents.editor.tools.noActions')}</p>
            )}
            <button
              type="button"
              onClick={requestClose}
              className="rounded-lg border border-button-secondary-border bg-button-secondary px-4 py-2 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={() => onApply(namesIn(entries, chosen))}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-60"
            >
              {t('agents.editor.tools.apply')}
            </button>
          </div>
        </>
      )}
    </Modal>,
    document.body
  );
}

/**
 * The connected systems an agent may use: one row per chosen system, which says
 * how many of its actions are on and opens a dialog to choose them. A button
 * opens the searchable list of all systems. Ticking a system there takes all
 * its actions, up to the limit.
 *
 * @param {Object} props
 * @param {Array<{id: string, label: string, actions: Array<string|{name: string,
 *   title?: string, description?: string}>, unavailable?: boolean}>} props.systems - The systems
 *   the person may use. An `unavailable` one is not offered; a binding to it says so.
 * @param {boolean} props.loaded - `systems` is loaded: a binding not in it is one the person can
 *   no longer use.
 * @param {Array<{id: string, actions?: string[]}>} props.bindings
 * @param {(bindings: Array<{id: string, actions?: string[]}>) => void} props.onChange
 * @param {number} props.max - The most systems.
 * @param {number} props.maxActions - The most actions of one system.
 */
export default function AgentSystemsField({
  systems,
  loaded,
  bindings,
  onChange,
  max,
  maxActions
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const fieldRef = useRef(null);
  const [editing, setEditing] = useState(null);
  const full = bindings.length >= max;
  const boundIds = useMemo(() => bindings.map(binding => binding.id), [bindings]);
  const label = t('agents.editor.tools.integrations');
  const sectionsOf = useMemo(
    () =>
      flatSections(
        systems
          .filter(system => !system.unavailable)
          .map(system => ({
            id: system.id,
            label: system.label,
            detail: t('agents.editor.tools.actionTotal', { count: actionNames(system).length }),
            disabled: full && !boundIds.includes(system.id)
          }))
      ),
    [systems, full, boundIds, t]
  );

  const toggle = id => {
    if (boundIds.includes(id)) {
      onChange(bindings.filter(binding => binding.id !== id));
      return;
    }
    const system = systems.find(entry => entry.id === id);
    if (!system || full) return;
    onChange([...bindings, { id, actions: actionNames(system).slice(0, maxActions) }]);
  };
  // The button that took the system out goes away with it: the focus moves on.
  const remove = id => {
    toggle(id);
    fieldRef.current?.querySelector('[aria-haspopup="listbox"]')?.focus();
  };
  const edited = systems.find(system => system.id === editing) || null;

  return (
    <fieldset
      ref={fieldRef}
      aria-describedby={hintId}
      data-testid="agent-systems"
      className="min-w-0"
    >
      <PickedHeading
        label={label}
        hint={t('agents.editor.tools.integrationsHint', { max, maxActions })}
        hintId={hintId}
        count={bindings.length}
        max={max}
      />
      {bindings.length > 0 && (
        <ul className="mt-2 space-y-2">
          {bindings.map(binding => {
            const system = systems.find(entry => entry.id === binding.id);
            const name = system?.label || binding.id;
            const hasActions = Boolean(system?.actions.length);
            return (
              <li
                key={binding.id}
                data-testid={`agent-system-${binding.id}`}
                className="flex items-center gap-2 rounded-lg border border-line bg-surface-muted py-2 ps-3 pe-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg" title={name}>
                    {name}
                  </p>
                  {hasActions && (
                    <p className="text-xs text-fg-tertiary">
                      {t('agents.editor.tools.actionsCount', {
                        on: namesIn(actionEntries(system), actionsOf(binding)).length,
                        total: actionNames(system).length
                      })}
                    </p>
                  )}
                  {system?.unavailable && (
                    <p className="text-xs text-warning">
                      {t('agents.editor.tools.systemUnavailable')}
                    </p>
                  )}
                  {!system && loaded && (
                    <p className="text-xs text-warning">{t('agents.editor.tools.systemGone')}</p>
                  )}
                </div>
                {hasActions && (
                  <button
                    type="button"
                    onClick={() => setEditing(binding.id)}
                    aria-label={t('agents.editor.tools.chooseActionsOf', { name })}
                    className="shrink-0 rounded-md px-2 py-1 text-sm font-medium text-primary-fg hover:bg-control-hover focus:outline-hidden focus:ring-2 focus:ring-focus"
                  >
                    {t('agents.editor.tools.chooseActions')}
                  </button>
                )}
                <RemoveButton name={name} onClick={() => remove(binding.id)} />
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-2">
        <SearchPicker
          multiple
          sectionsOf={sectionsOf}
          selectedIds={boundIds}
          onPick={toggle}
          label={label}
          texts={{ search: t('agents.editor.tools.searchSystems') }}
          footer={full ? t('agents.editor.tools.systemsFull', { max }) : undefined}
          renderTrigger={({ triggerProps }) => (
            <AddButton {...triggerProps}>{t('agents.editor.tools.addSystem')}</AddButton>
          )}
        />
      </div>
      {edited && (
        <ActionsDialog
          system={edited}
          selected={actionsOf(bindings.find(binding => binding.id === edited.id))}
          maxActions={maxActions}
          onClose={() => setEditing(null)}
          onApply={actions => {
            onChange(
              bindings.map(binding =>
                binding.id === edited.id ? { ...binding, actions } : binding
              )
            );
            setEditing(null);
          }}
        />
      )}
    </fieldset>
  );
}

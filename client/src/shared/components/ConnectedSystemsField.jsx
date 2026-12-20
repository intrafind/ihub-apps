// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  LABEL_CLASS
} from '../../features/admin/components/formStyles';

/** The names of the actions a connected system offers, as strings. */
export const actionNames = system =>
  (Array.isArray(system?.actions) ? system.actions : [])
    .map(action => (typeof action === 'string' ? action : action?.name))
    .filter(Boolean);

/**
 * One checkbox with its label and an optional line under it.
 *
 * @param {object} props
 * @param {boolean} props.checked
 * @param {(checked: boolean) => void} props.onChange
 * @param {string} props.label
 * @param {string} [props.help]
 * @param {boolean} [props.disabled=false]
 * @returns {JSX.Element}
 */
export function CheckboxSwitch({ checked, onChange, label, help, disabled = false }) {
  const id = useId();
  return (
    <div>
      <div className="flex items-center">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={event => onChange(event.target.checked)}
          aria-describedby={help ? `${id}-help` : undefined}
          disabled={disabled}
          className={CHECKBOX_CLASS}
        />
        <label htmlFor={id} className="ml-2 block text-sm text-fg">
          {label}
        </label>
      </div>
      {help && (
        <p id={`${id}-help`} className={`${HELP_CLASS} ml-6`}>
          {help}
        </p>
      )}
    </div>
  );
}

/**
 * The connected systems a personal app or an agent may use: one switch per
 * system, and under a system that is on, one switch per action. A system is
 * bound with the actions switched on (`{ id, actions }`); switching its last
 * action off unbinds it. Switching a system on takes all its actions.
 *
 * @param {object} props
 * @param {Array<{id: string, label?: string, actions?: Array<string|{name: string,
 *   title?: string, description?: string}>}>} props.systems - The systems that may be bound.
 * @param {Array<{id: string, actions: string[]}>} props.bindings - The systems bound now.
 * @param {(bindings: Array<{id: string, actions: string[]}>) => void} props.onChange
 * @param {string} props.legend
 * @param {string} [props.help]
 * @param {string} props.testIdPrefix - `<prefix>-<system id>` on each system.
 * @param {number} [props.max] - The most systems that may be bound; further ones cannot be
 *   switched on.
 * @param {number} [props.maxActions] - The most actions of one system: switching a system on
 *   takes its first ones, and further actions cannot be switched on.
 * @returns {JSX.Element|null}
 */
export default function ConnectedSystemsField({
  systems,
  bindings,
  onChange,
  legend,
  help,
  testIdPrefix,
  max = Infinity,
  maxActions = Infinity
}) {
  if (!Array.isArray(systems) || systems.length === 0) return null;
  const bound = Array.isArray(bindings) ? bindings : [];
  const bindingOf = id => bound.find(binding => binding.id === id);
  const actionsOf = binding => (Array.isArray(binding?.actions) ? binding.actions : []);

  const toggleSystem = (system, checked) =>
    onChange(
      checked
        ? [
            ...bound.filter(binding => binding.id !== system.id),
            { id: system.id, actions: actionNames(system).slice(0, maxActions) }
          ]
        : bound.filter(binding => binding.id !== system.id)
    );
  const toggleAction = (system, action, checked) => {
    const binding = bindingOf(system.id);
    const actions = checked
      ? actionNames(system).filter(name => name === action || actionsOf(binding).includes(name))
      : actionsOf(binding).filter(name => name !== action);
    // A binding names its actions; without one the system is not bound.
    onChange(
      actions.length === 0
        ? bound.filter(entry => entry.id !== system.id)
        : bound.map(entry => (entry.id === system.id ? { ...entry, actions } : entry))
    );
  };

  return (
    <fieldset className="space-y-3">
      <legend className={LABEL_CLASS}>{legend}</legend>
      {help && <p className={HELP_CLASS}>{help}</p>}
      {systems.map(system => {
        const binding = bindingOf(system.id);
        const label = system.label || system.id;
        return (
          <div key={system.id} data-testid={`${testIdPrefix}-${system.id}`}>
            <CheckboxSwitch
              checked={Boolean(binding)}
              onChange={checked => toggleSystem(system, checked)}
              label={label}
              disabled={!binding && bound.length >= max}
            />
            {binding && (
              <fieldset className="ml-6 mt-2 space-y-1.5">
                <legend className="sr-only">{label}</legend>
                {(Array.isArray(system.actions) ? system.actions : []).map(action => {
                  const name = typeof action === 'string' ? action : action?.name;
                  if (!name) return null;
                  const on = actionsOf(binding).includes(name);
                  return (
                    <CheckboxSwitch
                      key={name}
                      checked={on}
                      disabled={!on && actionsOf(binding).length >= maxActions}
                      onChange={checked => toggleAction(system, name, checked)}
                      label={(typeof action === 'object' && action.title) || name}
                      help={typeof action === 'object' ? action.description : undefined}
                    />
                  );
                })}
              </fieldset>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

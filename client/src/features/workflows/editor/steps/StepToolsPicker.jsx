// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WEB_SEARCH_TOOL, integrationsOfCatalog } from './stepCatalog';
import { FIELD_INPUT_CLASS, FIELD_LABEL_CLASS, SMALL_BUTTON_CLASS } from './stepFields';

const matches = (query, ...texts) =>
  texts.some(text =>
    String(text || '')
      .toLowerCase()
      .includes(query)
  );

/** One tick of the list. */
function ToolCheckbox({ label, detail, checked, disabled, onChange }) {
  const detailId = useId();
  return (
    <div className="min-w-0 flex-1">
      <label className="flex items-start gap-2 text-sm text-fg">
        <input
          type="checkbox"
          className="mt-1"
          checked={checked}
          disabled={disabled}
          aria-describedby={detail ? detailId : undefined}
          onChange={event => onChange(event.target.checked)}
        />
        <span className="min-w-0 break-words">{label}</span>
      </label>
      {detail && (
        <p id={detailId} className="ml-6 line-clamp-2 text-xs text-fg-muted">
          {detail}
        </p>
      )}
    </div>
  );
}

/** The actions of an integration to tick. */
function ActionList({ id, integration, selected, all = false, onToggle }) {
  return (
    <ul id={id} className="mt-1 ml-6 space-y-1">
      {integration.shown.map(action => (
        <li key={action.value}>
          <ToolCheckbox
            label={action.name}
            detail={action.description}
            checked={all || selected.includes(action.value)}
            disabled={all}
            onChange={on => onToggle(action.value, on)}
          />
        </li>
      ))}
    </ul>
  );
}

/** One integration: all of it, or single actions of it. */
function IntegrationRow({ integration, selected, expanded, onExpand, onToggle }) {
  const { t } = useTranslation();
  const actionsId = useId();
  const all = selected.includes(integration.id);
  return (
    <li className="px-2 py-1.5">
      <div className="flex items-start gap-2">
        <ToolCheckbox
          label={t('workflows.stepEditor.tools.all', '{{name}} (all actions)', {
            name: integration.name
          })}
          checked={all}
          onChange={on => onToggle(integration.id, on)}
        />
        <button
          type="button"
          className={`${SMALL_BUTTON_CLASS} shrink-0`}
          aria-expanded={expanded}
          aria-controls={expanded ? actionsId : undefined}
          aria-label={t('workflows.stepEditor.tools.actionsOf', 'Actions of {{name}}', {
            name: integration.name
          })}
          onClick={onExpand}
        >
          {t('workflows.stepEditor.tools.actions', 'Actions ({{number}})', {
            number: integration.actions.length
          })}
        </button>
      </div>
      {expanded && (
        <ActionList
          id={actionsId}
          integration={integration}
          selected={selected}
          all={all}
          onToggle={onToggle}
        />
      )}
    </li>
  );
}

/** One integration of a personal workflow, which names single actions only. */
function NamedActionsRow({ integration, selected, onToggle }) {
  return (
    <li className="px-2 py-1.5">
      <p className="text-sm font-medium text-fg">{integration.name}</p>
      <ActionList integration={integration} selected={selected} onToggle={onToggle} />
    </li>
  );
}

/**
 * The tools an Agent step may use: web search, whole integrations and single
 * actions, ticked in a list that opens below the ones already picked. An
 * entry the installation does not offer (any more) stays until it is removed.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string[]|undefined} props.tools - The step's `tools`.
 * @param {(tools: string[]) => void} props.onChange
 * @param {Object[]|null} props.catalog - The tool catalog; null while it is not loaded.
 * @param {Array<{id: string, name: string}>|null} [props.engines] - The web search engines a
 *   personal workflow may name. With them single actions are ticked, never a whole integration.
 */
function StepToolsPicker({ label, tools, onChange, catalog, engines = null }) {
  const { t, i18n } = useTranslation();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState([]);
  const selected = Array.isArray(tools) ? tools : [];
  const integrations = useMemo(
    () => integrationsOfCatalog(catalog, i18n.language),
    [catalog, i18n.language]
  );
  const webSearch = t('workflows.stepEditor.tools.webSearch', 'Web search');
  const searches = useMemo(
    () =>
      engines
        ? engines.map(({ id, name }) => [
            id,
            t('workflows.stepEditor.tools.webSearchWith', 'Web search with {{name}}', { name })
          ])
        : [[WEB_SEARCH_TOOL, webSearch]],
    [engines, webSearch, t]
  );

  const names = useMemo(() => {
    const map = new Map(searches);
    for (const integration of integrations) {
      if (!engines) map.set(integration.id, integration.name);
      for (const action of integration.actions) {
        map.set(action.value, `${integration.name}: ${action.name}`);
      }
    }
    return map;
  }, [integrations, searches, engines]);
  const chipName = entry => {
    if (names.has(entry) || catalog === null) return names.get(entry) || entry;
    return t('workflows.stepEditor.notAvailable', '{{name}} (not available)', { name: entry });
  };

  const toggle = (entry, on) => {
    const rest = selected.filter(
      // All of an integration covers its single actions.
      other => other !== entry && !(on && other.startsWith(`${entry}:`))
    );
    onChange(on ? [...rest, entry] : rest);
  };

  const needle = query.trim().toLowerCase();
  const rows = integrations
    .map(integration => {
      const whole = !needle || matches(needle, integration.name, integration.id);
      return {
        ...integration,
        whole,
        shown: whole
          ? integration.actions
          : integration.actions.filter(action =>
              matches(needle, action.name, action.value, action.description)
            )
      };
    })
    .filter(row => row.whole || row.shown.length > 0);
  const shownSearches = searches.filter(entry => !needle || matches(needle, webSearch, ...entry));

  return (
    <fieldset className="space-y-2" data-testid="step-tools">
      <legend className={FIELD_LABEL_CLASS}>{label}</legend>
      {selected.length === 0 ? (
        <p className="text-xs text-fg-muted">
          {t('workflows.stepEditor.tools.none', 'No tools: the step only uses the model.')}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1">
          {selected.map(entry => (
            <li
              key={entry}
              className="inline-flex max-w-full items-center gap-1 rounded-control bg-chip px-2 py-0.5 text-xs text-chip-fg"
            >
              <span className="min-w-0 break-words">{chipName(entry)}</span>
              <button
                type="button"
                className="rounded-control px-1 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
                aria-label={t('workflows.stepEditor.tools.remove', 'Remove {{name}}', {
                  name: chipName(entry)
                })}
                onClick={() => toggle(entry, false)}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className={SMALL_BUTTON_CLASS}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        {open
          ? t('workflows.stepEditor.tools.close', 'Close the list')
          : t('workflows.stepEditor.tools.choose', 'Choose tools')}
      </button>
      {open && (
        <div id={panelId} className="rounded-control border border-line">
          <div className="border-b border-line p-2">
            <input
              type="search"
              value={query}
              aria-label={t('workflows.stepEditor.tools.search', 'Search tools')}
              placeholder={t('workflows.stepEditor.tools.search', 'Search tools')}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => event.key === 'Enter' && event.preventDefault()}
              className={FIELD_INPUT_CLASS}
            />
          </div>
          <ul className="max-h-72 divide-y divide-line overflow-y-auto">
            {shownSearches.map(([id, name]) => (
              <li key={id} className="px-2 py-1.5">
                <ToolCheckbox
                  label={name}
                  checked={selected.includes(id)}
                  onChange={on => toggle(id, on)}
                />
              </li>
            ))}
            {rows.map(row =>
              engines ? (
                <NamedActionsRow
                  key={row.id}
                  integration={row}
                  selected={selected}
                  onToggle={toggle}
                />
              ) : (
                <IntegrationRow
                  key={row.id}
                  integration={row}
                  selected={selected}
                  // A search that finds single actions shows them.
                  expanded={expanded.includes(row.id) || !row.whole}
                  onExpand={() =>
                    setExpanded(ids =>
                      ids.includes(row.id) ? ids.filter(id => id !== row.id) : [...ids, row.id]
                    )
                  }
                  onToggle={toggle}
                />
              )
            )}
          </ul>
          {catalog === null && (
            <p className="p-2 text-xs text-fg-muted">
              {t(
                'workflows.stepEditor.tools.notLoaded',
                'The integrations are not loaded. If they do not appear, reload the page.'
              )}
            </p>
          )}
          {catalog !== null && shownSearches.length === 0 && rows.length === 0 && (
            <p className="p-2 text-xs text-fg-muted">
              {t('workflows.stepEditor.tools.noMatch', 'No tool matches.')}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

export default StepToolsPicker;

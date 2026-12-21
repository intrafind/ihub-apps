// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { SwitchIndicator } from '../../../../shared/components/Switch';
import IntegrationLogo from '../../../integrations/picker/IntegrationLogo';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { useToasts } from '../../../../shared/components/ToastHost';
import { useCommandMenuItems } from './useCommandMenuItems';
import IntegrationPicker from '../../../integrations/picker/IntegrationPicker';
import { scopeMapOf } from '../../../integrations/picker/pickerState';
import { saveIntegrationDefault } from '../../../integrations/picker/useIntegrationDefaults';

/**
 * The one command menu of the chat input (iAssistant patterns, issue #4225):
 * "+" and a typed "/" open the same list, in sections — Attach, Tools and
 * integrations, Message context, Prompts, Skills (`useCommandMenuItems`).
 *
 * Accessibility: the filter line at the top is a `combobox` that keeps the
 * focus while the list (`listbox`, a `group` per section, named by its
 * heading) shows which row is active (`aria-activedescendant`). An on/off row
 * is an `option` with `aria-checked`.
 *
 * Keyboard:
 * - typing filters; ↑/↓, Home and End move between rows; Enter runs the row
 *   (an on/off row switches and the menu stays open);
 * - → on a row with a chevron drills in (a panel with Back and a heading);
 *   ←, or Backspace on an empty filter, goes back;
 * - Escape closes and the focus returns to "+" (or, for "/", to the text:
 *   `onClose('escape')`); Tab closes.
 *
 * The "Scopes and more settings" panel holds the integrations picker as it is
 * (`IntegrationPicker`, from `integrations`), a `role="menu"` of its own.
 *
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {'plus'|'slash'} [props.openedVia='plus'] - What opened it: "/" starts on the prompts
 * @param {() => void} props.onOpen - The "+" button was pressed
 * @param {(reason: 'escape'|'tab'|'outside'|'toggle'|'action') => void} props.onClose
 * @param {Object} props.attach - See `buildCommandMenuSections`
 * @param {Object} props.tools - See `buildCommandMenuSections`
 * @param {Object[]} [props.context] - See `buildCommandMenuSections`
 * @param {Object} props.promptSource - Which prompts and skills to offer (`usePromptSearchItems`)
 * @param {(item: Object) => *} props.onPick - Uses a prompt or skill (resolves to whether it was used)
 * @param {Object} [props.integrations] - The full picker's props (`IntegrationPicker`): `rows`,
 *   `loading`, `enabledTools`, `onEnabledToolsChange`, `websearch`, `scopeIntegrations`,
 *   `onScopeChange`, `imageGeneration`, `onConnect`, and `defaultAppId` (the app whose
 *   default "Use as default for new chats" saves; null hides it)
 * @param {number} [props.offCount=0] - Integrations switched off: a dot on "+"
 * @param {boolean} [props.disabled=false] - The composer is busy
 * @param {string} [props.triggerClassName] - Classes of the "+" button
 * @param {'up'|'down'} [props.direction='up'] - Where the panel opens: above the "+" (a chat,
 *   where the composer sits at the bottom) or below it (the start page and the project page,
 *   where the composer sits near the top and the room is below)
 * @returns {JSX.Element}
 */
export default function CommandMenu({
  isOpen,
  openedVia = 'plus',
  onOpen,
  onClose,
  attach,
  tools,
  context = [],
  promptSource,
  onPick,
  integrations = null,
  offCount = 0,
  disabled = false,
  triggerClassName = '',
  direction = 'up'
}) {
  const { t } = useTranslation();
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const [panel, setPanel] = useState('root');
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);

  const { sections, promptCount, skillCount } = useCommandMenuItems({
    isOpen,
    panel,
    query,
    attach,
    tools,
    context,
    promptSource,
    onPick,
    disabled
  });

  // Every row in order, with its option id.
  const flatRows = useMemo(
    () =>
      sections.flatMap(section =>
        section.rows.map(row => ({ ...row, optionId: `${baseId}-opt-${row.id}` }))
      ),
    [sections, baseId]
  );
  const active = flatRows[Math.min(activeIndex, flatRows.length - 1)] || null;

  // "No matching commands" is said once when a filter empties the list, through
  // the page's one live region; again only after the list had rows in between.
  const announce = useAnnounce();
  const { show: showToast } = useToasts();
  const listEmpty = isOpen && panel !== 'integrations' && query !== '' && flatRows.length === 0;
  const saidEmptyRef = useRef(false);
  useEffect(() => {
    if (listEmpty && !saidEmptyRef.current) {
      saidEmptyRef.current = true;
      announce(t('commandMenu.empty', 'No matching commands'));
    } else if (!listEmpty) {
      saidEmptyRef.current = false;
    }
  }, [listEmpty, announce, t]);

  // A fresh start on every open: the root panel, no filter, the focus in the
  // filter line; "/" starts on the first prompt (or skill).
  const startOnPrompt = openedVia === 'slash';
  // Adjusted while rendering (not in an effect): the first frame is already fresh.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setPanel('root');
      setQuery('');
      setActiveIndex(0);
    }
  }
  const startedRef = useRef(false);
  useEffect(() => {
    if (!isOpen) {
      startedRef.current = false;
      return;
    }
    // The prompts arrive after the menu opened: wait for them, unless the
    // person already moved or typed.
    if (!startOnPrompt || startedRef.current) return;
    const first = flatRows.findIndex(
      row => row.id.startsWith('prompt-') || row.id.startsWith('skill-')
    );
    if (first >= 0) {
      startedRef.current = true;
      setActiveIndex(first);
    }
  }, [isOpen, flatRows, startOnPrompt]);

  useEffect(() => {
    if (isOpen && panel !== 'integrations') inputRef.current?.focus();
  }, [isOpen, panel]);

  // The active row stays in view.
  useEffect(() => {
    if (!active) return;
    document.getElementById(active.optionId)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  // A press outside closes the menu.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onPointerDown = event => {
      if (rootRef.current && !rootRef.current.contains(event.target)) onClose('outside');
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isOpen, onClose]);

  const close = reason => {
    onClose(reason);
    if (openedVia === 'plus' && reason !== 'tab' && reason !== 'outside') {
      setTimeout(() => triggerRef.current?.focus(), 0);
    }
  };

  const drill = next => {
    setPanel(next);
    setQuery('');
    setActiveIndex(0);
  };

  const back = () => {
    setPanel('root');
    setQuery('');
    setActiveIndex(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const runRow = row => {
    if (!row || row.disabled) return;
    if (row.kind === 'drill') {
      drill(row.panel);
      return;
    }
    if (row.kind === 'toggle') {
      row.run?.();
      return;
    }
    // An action closes the menu first; what it opens (a dialog, a file picker,
    // the text with the prompt) takes the focus. It still runs in the click
    // (a file picker opens only there); a failure it reports later is a toast,
    // which is also said to a screen reader, as the menu is gone by then.
    onClose('action');
    const result = row.run?.();
    if (typeof result?.then === 'function') {
      result.then(undefined, () => {
        if (row.failedText) {
          showToast({ id: `command-failed-${row.id}`, text: row.failedText, tone: 'danger' });
        }
      });
    }
  };

  const move = to => {
    startedRef.current = true;
    if (flatRows.length === 0) return;
    setActiveIndex((to + flatRows.length) % flatRows.length);
  };

  const onFilterKeyDown = event => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(activeIndex + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        move(activeIndex - 1);
        break;
      case 'Home':
        event.preventDefault();
        move(0);
        break;
      case 'End':
        event.preventDefault();
        move(flatRows.length - 1);
        break;
      case 'Enter':
        event.preventDefault();
        runRow(active);
        break;
      case 'ArrowRight':
        if (active?.kind === 'drill') {
          event.preventDefault();
          drill(active.panel);
        }
        break;
      case 'ArrowLeft':
        if (panel !== 'root' && event.currentTarget.selectionStart === 0) {
          event.preventDefault();
          back();
        }
        break;
      case 'Backspace':
        if (panel !== 'root' && query === '') {
          event.preventDefault();
          back();
        }
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close('escape');
        break;
      case 'Tab':
        // Shift+Tab reaches the Back button of a panel; anything else leaves the menu.
        if (event.shiftKey && panel !== 'root') break;
        close('tab');
        break;
      default:
    }
  };

  // The integrations panel: its own menu; ← (outside a scope row that is open)
  // goes back, Escape closes.
  const onPanelKeyDown = event => {
    // Form controls of the panel (the image generation selects) keep their keys.
    const tag = event.target?.tagName;
    const formControl = tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close('escape');
    } else if (formControl) {
      return;
    } else if (
      event.key === 'ArrowLeft' &&
      event.target.getAttribute?.('aria-expanded') !== 'true'
    ) {
      event.preventDefault();
      back();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = Array.from(
        panelRef.current?.querySelectorAll(
          '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
        ) || []
      );
      if (items.length === 0) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      const next =
        event.key === 'ArrowDown'
          ? (index + 1) % items.length
          : (index - 1 + items.length) % items.length;
      items[next].focus();
    }
  };

  useEffect(() => {
    if (!isOpen || panel !== 'integrations') return;
    panelRef.current
      ?.querySelector('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')
      ?.focus();
  }, [isOpen, panel]);

  const panelTitle =
    panel === 'prompts'
      ? t('commandMenu.allPrompts', 'All prompts ({{count}})', { count: promptCount })
      : panel === 'skills'
        ? t('commandMenu.allSkills', 'All skills ({{count}})', { count: skillCount })
        : panel === 'integrations'
          ? t('commandMenu.integrationSettings', 'Scopes and more settings')
          : null;
  const panelHeadingId = `${baseId}-panel-heading`;

  return (
    // From `sm` up the panel hangs off the "+" itself, above it (or, with
    // `direction="down"`, below it) and over the text being written, so the pointer
    // has only a short way to go. On a phone the root is not positioned: the panel
    // spans the composer box, its nearest positioned ancestor.
    <div ref={rootRef} className="sm:relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (isOpen ? close('toggle') : onOpen())}
        className={triggerClassName}
        title={t('commandMenu.label', 'Commands')}
        aria-label={t('commandMenu.label', 'Commands')}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        data-testid="command-menu-trigger"
      >
        <Icon name="plus-circle" size="md" />
        {offCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 h-3 w-3 rounded-full border border-surface bg-danger-fill"
          ></span>
        )}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label={t('commandMenu.label', 'Commands')}
          data-testid="command-menu"
          className={`absolute inset-x-0 z-50 ${direction === 'down' ? 'top-full mt-2' : 'bottom-full mb-2'} flex sm:inset-x-auto sm:start-0 sm:w-96 flex-col overflow-hidden rounded-card border border-line bg-surface-raised text-fg shadow-lg`}
        >
          {panelTitle && (
            <div className="flex items-center gap-2 border-b border-line px-2 py-1.5">
              <button
                type="button"
                onClick={back}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    close('escape');
                  } else if (event.key === 'Tab' && event.shiftKey) {
                    close('tab');
                  }
                }}
                className="inline-flex h-8 items-center gap-1 rounded-control px-2 text-sm text-fg-muted hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
                data-testid="command-menu-back"
              >
                <Icon name="chevron-left" size="sm" />
                {t('commandMenu.back', 'Back')}
              </button>
              <h2 id={panelHeadingId} className="truncate text-sm font-semibold text-fg">
                {panelTitle}
              </h2>
            </div>
          )}

          {panel === 'integrations' ? (
            <div
              ref={panelRef}
              role="menu"
              aria-labelledby={panelHeadingId}
              tabIndex={-1}
              onKeyDown={onPanelKeyDown}
              className="max-h-96 overflow-y-auto"
              data-testid="command-menu-integrations"
            >
              {integrations && (
                <IntegrationPicker
                  rows={integrations.rows}
                  loading={integrations.loading}
                  enabledTools={integrations.enabledTools}
                  onEnabledToolsChange={integrations.onEnabledToolsChange}
                  websearch={integrations.websearch}
                  scopeIntegrations={integrations.scopeIntegrations}
                  onScopeChange={integrations.onScopeChange}
                  imageGeneration={integrations.imageGeneration}
                  onConnect={integrations.onConnect}
                  onSaveDefault={
                    integrations.defaultAppId
                      ? () =>
                          saveIntegrationDefault(integrations.defaultAppId, {
                            enabledTools: integrations.enabledTools,
                            ...(integrations.websearch
                              ? { websearchEnabled: Boolean(integrations.websearch.enabled) }
                              : {}),
                            integrationScopes: scopeMapOf(integrations.scopeIntegrations || [])
                          })
                      : null
                  }
                  disabled={disabled}
                  onDone={() => close('action')}
                />
              )}
            </div>
          ) : (
            <>
              <div className="border-b border-line p-2">
                <label className="relative block">
                  <span className="sr-only">{t('commandMenu.filter', 'Filter commands')}</span>
                  <Icon
                    name="search"
                    size="sm"
                    aria-hidden="true"
                    className="pointer-events-none absolute start-2 top-1/2 -translate-y-1/2 text-fg-subtle"
                  />
                  <input
                    ref={inputRef}
                    type="text"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    aria-activedescendant={active ? active.optionId : undefined}
                    value={query}
                    onChange={event => {
                      startedRef.current = true;
                      setQuery(event.target.value);
                      setActiveIndex(0);
                    }}
                    onKeyDown={onFilterKeyDown}
                    placeholder={t('commandMenu.filter', 'Filter commands')}
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="command-menu-filter"
                    className="w-full rounded-control border border-line-control bg-surface py-1.5 pe-2 ps-8 text-sm text-fg placeholder-fg-placeholder focus:border-focus focus:outline-hidden focus:ring-1 focus:ring-focus"
                  />
                </label>
              </div>
              {flatRows.length === 0 && (
                <p className="px-3 py-3 text-sm text-fg-muted" data-testid="command-menu-empty">
                  {t('commandMenu.empty', 'No matching commands')}
                </p>
              )}
              <div
                id={listboxId}
                role="listbox"
                aria-label={panelTitle || t('commandMenu.label', 'Commands')}
                className="max-h-96 overflow-y-auto p-1"
                data-testid="command-menu-list"
              >
                {sections.map(section => {
                  const headingId = `${baseId}-section-${section.id}`;
                  return (
                    <div key={section.id} role="group" aria-labelledby={headingId} className="mb-1">
                      <div
                        id={headingId}
                        role="presentation"
                        className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-fg-muted"
                      >
                        {section.label}
                      </div>
                      {section.rows.map(row => {
                        const optionId = `${baseId}-opt-${row.id}`;
                        const isActive = active?.optionId === optionId;
                        return (
                          <div
                            key={row.id}
                            id={optionId}
                            role="option"
                            aria-selected={isActive}
                            aria-checked={row.kind === 'toggle' ? row.checked : undefined}
                            aria-disabled={row.disabled ? 'true' : undefined}
                            data-testid={`command-row-${row.id}`}
                            onMouseDown={event => event.preventDefault()}
                            onMouseMove={() => {
                              const index = flatRows.findIndex(r => r.optionId === optionId);
                              if (index !== activeIndex) setActiveIndex(index);
                            }}
                            onClick={() => runRow(row)}
                            // The filter field keeps the focus (aria-activedescendant) and
                            // handles the keys; these cover a focus moved here by a pointer.
                            tabIndex={-1}
                            onKeyDown={event => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                runRow(row);
                              }
                            }}
                            className={`flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-sm ${
                              isActive ? 'bg-subtle' : ''
                            } ${row.disabled ? 'cursor-not-allowed opacity-50' : ''}`}
                          >
                            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-fg-muted">
                              {row.logoRow ? (
                                <IntegrationLogo row={row.logoRow} size="sm" />
                              ) : (
                                <Icon name={row.icon || 'chevron-right'} size="sm" />
                              )}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-fg">{row.label}</span>
                              {row.description && (
                                <span className="block truncate text-xs text-fg-muted">
                                  {row.description}
                                </span>
                              )}
                            </span>
                            {row.hint && (
                              <span className="shrink-0 font-mono text-xs text-fg-muted">
                                {row.hint}
                              </span>
                            )}
                            {row.kind === 'toggle' && (
                              <SwitchIndicator checked={Boolean(row.checked)} size="sm" />
                            )}
                            {row.kind === 'drill' && (
                              <Icon
                                name="chevron-right"
                                size="sm"
                                className="shrink-0 text-fg-muted"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon';

/**
 * A kebab ("More …") button with a `role="menu"` of actions: the answer
 * toolbar's extra actions and the chat header's menu (iAssistant patterns).
 *
 * Keyboard (WAI-ARIA APG menu button): Enter, Space or ↓ on the button opens
 * the menu with the focus on the first item (↑: the last); ↑/↓, Home and End
 * move; Enter and Space run an item; Escape closes the menu and returns the
 * focus to the button; Tab closes it and moves on. A press outside closes it.
 *
 * An item with `checked` (true or false) is a `menuitemcheckbox`; one with
 * `disabled` stays in the list but does nothing.
 *
 * @param {Object} props
 * @param {string} props.label - The button's accessible name ("More chat actions")
 * @param {Array<{
 *   id: string,
 *   label: string,
 *   icon?: string,
 *   onSelect: () => void,
 *   checked?: boolean,
 *   disabled?: boolean,
 *   danger?: boolean
 * }>} props.items - The actions, in menu order; empty hides the button
 * @param {string} [props.buttonClassName] - Classes of the kebab button
 * @param {'start'|'end'} [props.align='end'] - Which edge of the button the menu lines up with
 * @param {'top'|'bottom'} [props.placement='bottom'] - Where the menu opens
 * @param {Object} [props.buttonProps] - Extra attributes for the button (`data-toolbar-item`)
 * @param {string} [props.testId] - `data-testid` of the button; the menu gets `<testId>-menu`
 * @param {React.ReactNode} [props.buttonContent] - What the button shows instead of the kebab
 *   (an icon and a visible label); its accessible name is then that label, not `label`
 * @returns {JSX.Element|null}
 *
 * @example
 * <ActionMenu
 *   label={t('chatHeader.more', 'More chat actions')}
 *   items={[{ id: 'export', label: t('common.export'), icon: 'download', onSelect: openExport }]}
 * />
 */
export default function ActionMenu({
  label,
  items,
  buttonClassName = '',
  align = 'end',
  placement = 'bottom',
  buttonProps = {},
  testId = 'action-menu',
  buttonContent = null
}) {
  const [open, setOpen] = useState(false);
  const [initialFocus, setInitialFocus] = useState('first');
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();

  const itemElements = useCallback(
    () =>
      menuRef.current
        ? Array.from(
            menuRef.current.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')
          )
        : [],
    []
  );

  const closeMenu = useCallback((returnFocus = true) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  // Focus the first (or last) item once the menu is drawn.
  useEffect(() => {
    if (!open) return;
    const elements = itemElements();
    const target = initialFocus === 'last' ? elements[elements.length - 1] : elements[0];
    target?.focus();
  }, [open, initialFocus, itemElements]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = event => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  if (!Array.isArray(items) || items.length === 0) return null;

  const openWith = where => {
    setInitialFocus(where);
    setOpen(true);
  };

  const onButtonKeyDown = event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openWith('first');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openWith('last');
    }
  };

  const run = item => {
    if (item.disabled) return;
    closeMenu(true);
    item.onSelect?.();
  };

  const onMenuKeyDown = event => {
    const elements = itemElements();
    const index = elements.indexOf(document.activeElement);
    let next = null;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % elements.length;
        break;
      case 'ArrowUp':
        next = (index - 1 + elements.length) % elements.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = elements.length - 1;
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        return;
      case 'Tab':
        closeMenu(false);
        return;
      default:
        return;
    }
    event.preventDefault();
    elements[next]?.focus();
  };

  return (
    <div className="relative inline-flex" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={buttonContent ? undefined : label}
        title={buttonContent ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? closeMenu(false) : openWith('first'))}
        onKeyDown={onButtonKeyDown}
        className={buttonClassName}
        data-testid={testId}
        {...buttonProps}
      >
        {buttonContent || <Icon name="ellipsis-vertical" size="sm" />}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
          data-testid={`${testId}-menu`}
          className={`absolute ${placement === 'top' ? 'bottom-full mb-1' : 'top-full mt-1'} ${
            align === 'start' ? 'start-0' : 'end-0'
          } z-40 min-w-48 max-w-[calc(100vw-2rem)] rounded-card border border-line bg-surface-raised py-1 text-fg shadow-lg`}
        >
          {items.map(item => {
            const isCheckbox = typeof item.checked === 'boolean';
            return (
              <button
                key={item.id}
                type="button"
                role={isCheckbox ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={isCheckbox ? item.checked : undefined}
                aria-disabled={item.disabled ? 'true' : undefined}
                tabIndex={-1}
                onClick={() => run(item)}
                data-testid={`${testId}-item-${item.id}`}
                className={`flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-start text-sm hover:bg-subtle focus:bg-subtle focus:outline-hidden aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${
                  item.danger ? 'text-danger' : 'text-fg'
                }`}
              >
                {item.icon && (
                  <Icon name={item.icon} size="sm" className="shrink-0 text-fg-muted" />
                )}
                <span className="flex-1">{item.label}</span>
                {isCheckbox && item.checked && (
                  <Icon name="check" size="sm" className="shrink-0 text-primary-fg" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

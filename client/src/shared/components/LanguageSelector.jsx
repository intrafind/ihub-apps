// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useUIConfig } from '../contexts/UIConfigContext';
import { i18nService } from '../../i18n/i18n';
import Icon from './Icon';
import { useKeyboardNavigation } from '../hooks/useKeyboardNavigation';

function LanguageSelector({ variant = 'header' }) {
  const { i18n, t } = useTranslation();
  const { uiConfig, isLoading } = useUIConfig();
  const [isChanging, setIsChanging] = useState(false);
  const [open, setOpen] = useState(false);
  const compactRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  // Arrow keys / Home / End move between languages, Enter or Space picks one,
  // Escape closes; focus returns to the trigger when the popover closes.
  const closeMenu = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  useKeyboardNavigation(menuRef, {
    isActive: open,
    onSelect: index => {
      menuRef.current?.querySelectorAll('[role="menuitemradio"]')?.[index]?.click();
    },
    onClose: closeMenu
  });

  // Close the compact popover when clicking outside
  useEffect(() => {
    if (!open) return;
    const handleClickOutside = e => {
      if (compactRef.current && !compactRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  // Handle language change with error handling
  const changeLanguage = async language => {
    if (isChanging) return; // Prevent multiple changes at once

    try {
      setIsChanging(true);
      await i18nService.changeLanguage(language);
      console.log(`Language changed to: ${language}`);
    } catch (error) {
      console.error('Error changing language:', error);
    } finally {
      setIsChanging(false);
    }
  };

  // Extract available languages from UI config
  const availableLanguages = useMemo(() => {
    if (!uiConfig)
      return [
        { code: 'en', name: 'English' },
        { code: 'de', name: 'Deutsch' }
      ];

    // Look for language codes in the UI config
    const languages = [];

    // Using the title field as it's guaranteed to have language entries
    // Add null safety checks for header and title
    if (uiConfig.header?.title) {
      Object.keys(uiConfig.header.title).forEach(langCode => {
        const localizedName = t(`languages.${langCode}`);
        languages.push({
          code: langCode,
          // Use explicit language name if translation key doesn't resolve
          name:
            localizedName === `languages.${langCode}`
              ? langCode === 'en'
                ? 'English'
                : langCode === 'de'
                  ? 'Deutsch'
                  : langCode
              : localizedName
        });
      });
    }

    return languages.length
      ? languages
      : [
          { code: 'en', name: 'English' },
          { code: 'de', name: 'Deutsch' }
        ];
  }, [uiConfig, t]);

  if (isLoading) {
    return <div className="language-selector-loading">{t('common.loading', 'Loading...')}</div>;
  }

  // Compact variant for the sidebar: a small button showing just the current
  // language code (EN/DE); clicking opens a popover with the full names so it
  // never overlaps the neighbouring user button.
  if (variant === 'sidebar' || variant === 'rail') {
    const isRail = variant === 'rail';
    const current = (i18n.language || 'en').split('-')[0];
    return (
      <div className="relative flex-none" ref={compactRef}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(o => !o)}
          disabled={isChanging}
          aria-haspopup="menu"
          aria-expanded={open}
          // The visible text (the language code) must be part of the accessible
          // name (WCAG 2.5.3, axe label-content-name-mismatch).
          aria-label={`${t('common.selectLanguage', 'Select language')}: ${current.toUpperCase()}`}
          // Hover outside the rail: the fill derived from a customised page
          // colour, else the Classic gray-50 / gray-800 (no token has that pair).
          className={
            isRail
              ? 'w-10 h-10 flex items-center justify-center rounded-xl text-xs font-semibold text-fg-muted hover:bg-sunken-hover hover:text-fg'
              : 'flex items-center gap-1 rounded-lg border border-line px-2 py-1.5 text-xs font-semibold text-fg-muted-strong hover:bg-[var(--ih-sunken-hover,var(--color-gray-50))] dark:hover:bg-sunken-hover focus:outline-hidden focus:ring-1 focus:ring-indigo-400'
          }
        >
          {current.toUpperCase()}
          {!isRail && (
            <Icon
              name="chevron-down"
              size="xs"
              className={`transition-transform ${open ? 'rotate-180' : ''}`}
            />
          )}
        </button>
        {open && (
          <ul
            ref={menuRef}
            role="menu"
            aria-label={t('common.selectLanguage', 'Select language')}
            className={`absolute ${
              isRail ? 'bottom-0 left-full ml-2' : 'bottom-full right-0 mb-2'
            } min-w-32 bg-surface rounded-lg shadow-xl border border-line py-1 z-50`}
          >
            {availableLanguages.map(lang => (
              <li key={lang.code} role="none">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={i18n.language === lang.code}
                  onClick={() => {
                    void changeLanguage(lang.code);
                    closeMenu();
                  }}
                  className={`flex items-center justify-between w-full px-3 py-2 text-sm text-left hover:bg-subtle ${
                    i18n.language === lang.code
                      ? 'text-primary-fg font-medium'
                      : 'text-fg-secondary'
                  }`}
                >
                  {lang.name}
                  {i18n.language === lang.code && <Icon name="check" size="sm" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const selectClassName =
    'bg-transparent text-white border border-white rounded-sm px-2 py-1 text-sm focus:outline-hidden focus:ring-1 focus:ring-white cursor-pointer';

  return (
    <div className="language-selector">
      <select
        value={i18n.language || 'en'}
        onChange={e => changeLanguage(e.target.value)}
        className={selectClassName}
        disabled={isChanging}
        aria-label={t('common.selectLanguage', 'Select language')}
      >
        {availableLanguages.map(lang => (
          <option key={lang.code} value={lang.code} className="text-black">
            {lang.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export default LanguageSelector;

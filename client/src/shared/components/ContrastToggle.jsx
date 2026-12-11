// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from './Icon';
import useContrastPreference from '../hooks/useContrastPreference';
import { useUIConfig } from '../contexts/UIConfigContext';

/**
 * The Enhanced contrast switch next to the light/dark toggle, so every user can
 * reach it: the account menu that also offers it is hidden in proxy and
 * anonymous-only modes. Shown only in the IntraFind look, the one look with an
 * enhanced-contrast variant (styles/looks/intrafind.css).
 *
 * @param {Object} props
 * @param {string} [props.className] - Extra classes for the button
 * @param {'header'|'sidebar'|'rail'} [props.variant='sidebar'] - Where it sits, as DarkModeToggle
 * @returns {JSX.Element|null}
 */
export default function ContrastToggle({ className = '', variant = 'sidebar' }) {
  const { t } = useTranslation();
  const { uiConfig } = useUIConfig();
  const { isMore, toggle } = useContrastPreference();
  if (uiConfig?.look !== 'intrafind') return null;

  const label = t('auth.menu.enhancedContrast', 'Enhanced contrast');
  const variantClasses =
    variant === 'rail'
      ? `w-10 h-10 rounded-xl hover:bg-sunken-hover ${
          isMore ? 'bg-primary-subtle text-primary-fg' : 'text-fg-muted hover:text-fg'
        }`
      : variant === 'sidebar'
        ? `p-1.5 rounded-lg border border-line hover:bg-sunken-hover ${
            isMore ? 'bg-primary-subtle text-primary-fg' : 'text-fg-muted-strong'
          }`
        : `px-2 py-1.5 rounded-sm border border-white/50 hover:bg-white/10 text-sm ${
            isMore ? 'bg-white/20' : ''
          }`;

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={isMore}
      aria-label={label}
      title={label}
      className={`flex items-center justify-center transition-colors ${variantClasses} ${className}`}
    >
      <Icon name="eye" size="sm" className="text-current" aria-hidden="true" />
    </button>
  );
}

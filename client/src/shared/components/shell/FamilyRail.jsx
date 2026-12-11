// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../Icon';
import DarkModeToggle from '../DarkModeToggle';
import ContrastToggle from '../ContrastToggle';
import LanguageSelector from '../LanguageSelector';
import UserAuthMenu from '../../../features/auth/components/UserAuthMenu';
import { getLocalizedContent } from '../../../utils/localizeContent';
import useRailItems from './useRailItems';
import BrandMark from './BrandMark';
import { ACTIVE_MARKER } from './navStyles';

/** How long a tooltip stays after the pointer left its item, so it can reach the tooltip. */
const TOOLTIP_HIDE_DELAY_MS = 300;

/**
 * The tooltip of a rail item: shown on hover and keyboard focus, on the right,
 * `position: fixed` so the rail's scrolling list does not clip it, and
 * dismissible with Escape (WCAG 1.4.13). It also names the item
 * (`aria-labelledby`), so the name and the tooltip are one text.
 *
 * @param {Object} props
 * @param {string} props.id - The tooltip's id.
 * @param {{top: number, left: number}|null} props.position - Where to show it; null hides it.
 * @param {() => void} [props.onMouseEnter] - The pointer reached the tooltip (keeps it).
 * @param {() => void} [props.onMouseLeave] - The pointer left it (hides it after a delay).
 * @param {React.ReactNode} props.children
 * @returns {JSX.Element}
 */
function RailTooltip({ id, position, onMouseEnter, onMouseLeave, children }) {
  return (
    <span
      id={id}
      role="tooltip"
      data-testid="rail-tooltip"
      style={position ? { top: position.top, left: position.left } : undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      // Hoverable while shown (WCAG 1.4.13): the pointer may move onto it without it vanishing.
      className={`fixed z-50 -translate-y-1/2 whitespace-nowrap rounded-md bg-fg px-2 py-1 text-xs font-medium text-bg shadow-md transition-opacity ${
        position ? 'opacity-100' : 'opacity-0 top-0 left-0 pointer-events-none'
      }`}
    >
      {children}
    </span>
  );
}

/**
 * One rail item: a link with a 24 px icon in a 48×48 hit area (44×44 in the
 * compact drawer rail), the active marker and tint, an optional new-items dot,
 * and the tooltip.
 *
 * @param {Object} props
 * @param {Object} props.item - From {@link useRailItems}.
 * @param {boolean} [props.compact=false] - The drawer's rail: no tooltip, the name in `aria-label`.
 * @param {() => void} [props.onNavigate] - Called after a click (closes the drawer).
 * @returns {JSX.Element}
 */
function RailItem({ item, compact = false, onNavigate }) {
  const { t } = useTranslation();
  const tooltipId = useId();
  const linkRef = useRef(null);
  const [position, setPosition] = useState(null);
  const newInTab = item.external ? t('shell.rail.newTab', '(opens in a new tab)') : '';
  const badgeText = item.badge ? `, ${item.badge}` : '';

  // A pointer leaving the item hides the tooltip after a short delay, so it can cross the gap
  // onto the tooltip; entering the tooltip cancels the hide (WCAG 1.4.13, hoverable).
  const hideTimerRef = useRef(null);
  const cancelHide = useCallback(() => {
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  }, []);
  const show = useCallback(() => {
    cancelHide();
    if (compact || !linkRef.current) return;
    const rect = linkRef.current.getBoundingClientRect();
    setPosition({ top: rect.top + rect.height / 2, left: rect.right + 8 });
  }, [compact, cancelHide]);
  const hide = useCallback(() => {
    cancelHide();
    setPosition(null);
  }, [cancelHide]);
  const hideSoon = useCallback(() => {
    cancelHide();
    hideTimerRef.current = setTimeout(() => setPosition(null), TOOLTIP_HIDE_DELAY_MS);
  }, [cancelHide]);
  useEffect(() => cancelHide, [cancelHide]);

  // A scroll of the rail or a resize would leave the tooltip behind its item.
  useLayoutEffect(() => {
    if (!position) return undefined;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [position, hide]);

  const className = `relative flex items-center justify-center rounded-xl transition-colors ${
    compact ? 'w-11 h-11' : 'w-12 h-12'
  } ${
    item.active
      ? `bg-primary-subtle text-primary-fg ${ACTIVE_MARKER}`
      : 'text-fg-muted hover:bg-sunken-hover hover:text-fg'
  }`;

  const content = (
    <>
      <Icon name={item.icon} className="w-6 h-6" aria-hidden="true" />
      {item.external && (
        <Icon
          name="external-link"
          className="absolute top-1.5 right-1 w-3.5 h-3.5 rounded-sm bg-sunken p-px text-fg-muted"
          aria-hidden="true"
        />
      )}
      {item.badge && (
        <span
          className="absolute top-2 right-2 w-2 h-2 rounded-full bg-primary ring-2 ring-sunken"
          aria-hidden="true"
        />
      )}
    </>
  );

  const common = {
    ref: linkRef,
    className,
    onClick: () => {
      hide();
      onNavigate?.();
    },
    onMouseEnter: show,
    onMouseLeave: hideSoon,
    onFocus: event => {
      // Only a keyboard focus shows it; a click focuses too.
      if (event.target.matches(':focus-visible')) show();
    },
    onBlur: hide,
    onKeyDown: event => {
      if (event.key === 'Escape' && position) {
        event.stopPropagation();
        hide();
      }
    },
    'data-rail-item': item.id,
    ...(compact
      ? { 'aria-label': `${item.label}${badgeText}${newInTab ? ` ${newInTab}` : ''}` }
      : { 'aria-labelledby': tooltipId })
  };

  return (
    <li className="flex justify-center">
      {item.external ? (
        <a href={item.to} target="_blank" rel="noopener noreferrer" {...common}>
          {content}
        </a>
      ) : (
        <Link to={item.to} aria-current={item.active ? 'page' : undefined} {...common}>
          {content}
        </Link>
      )}
      {!compact && (
        <RailTooltip
          id={tooltipId}
          position={position}
          onMouseEnter={cancelHide}
          onMouseLeave={hideSoon}
        >
          {/* One text node for the name, so it reads "Tasks, 2 new" without stray spaces. */}
          <span aria-hidden="true">{item.label}</span>
          <span className="sr-only">{`${item.label}${badgeText}${newInTab ? ` ${newInTab}` : ''}`}</span>
        </RailTooltip>
      )}
    </li>
  );
}

/**
 * The family rail (concept "iHub in the iFinder family", FamilyRail): product
 * navigation like iFinder's app bar. Top to bottom: the brand mark, the areas
 * (Home, Chat, Projects, Tasks, Library), the family links (configured header
 * links that leave iHub), then Admin, Help, Notifications, the theme and
 * language switches and the account menu.
 *
 * The theme and language switches stay on the rail rather than only in the
 * account menu: the account menu is absent in the anonymous-only and proxy
 * modes, and both controls must stay reachable there.
 *
 * @param {Object} props
 * @param {string} props.area - The current area (`areaForPath`).
 * @param {boolean} [props.compact=false] - The 56 px rail of the phone drawer.
 * @param {() => void} [props.onNavigate] - Called after an item was followed.
 * @param {string|null} [props.lastChatRoute] - The last chat-area route of this tab (the Chat item's target).
 * @returns {JSX.Element}
 */
export default function FamilyRail({ area, compact = false, onNavigate, lastChatRoute = null }) {
  const { t, i18n } = useTranslation();
  const { primary, family, bottom, showLanguage } = useRailItems(area, { lastChatRoute });

  return (
    <div
      data-f6-region={compact ? undefined : 'rail'}
      data-testid={compact ? 'drawer-rail' : 'family-rail'}
      className={`flex flex-none flex-col items-center h-full bg-sunken border-r border-line pt-3 pb-3 ${
        compact ? 'w-14' : 'w-18'
      }`}
    >
      <Link
        to="/"
        onClick={onNavigate}
        aria-label={t('shell.rail.brandLink', '$t(product.nameShort) home')}
        className="mb-2 rounded-lg p-1 hover:bg-sunken-hover transition-colors"
      >
        <BrandMark size={32} />
      </Link>

      <nav
        aria-label={t('shell.rail.label', 'Product navigation')}
        className="flex flex-1 min-h-0 w-full flex-col items-center"
      >
        <ul className="flex w-full min-h-0 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden">
          {primary.map(item => (
            <RailItem key={item.id} item={item} compact={compact} onNavigate={onNavigate} />
          ))}
          {family.length > 0 && (
            <li aria-hidden="true" className="my-1 h-px w-8 bg-line" role="presentation" />
          )}
          {family.map(link => (
            <RailItem
              key={link.id}
              item={{
                ...link,
                label: getLocalizedContent(link.name, i18n.language) || link.to
              }}
              compact={compact}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
        <div className="flex-1" />
        <ul className="flex w-full flex-col items-center gap-1 pt-1">
          {bottom.map(item => (
            <RailItem key={item.id} item={item} compact={compact} onNavigate={onNavigate} />
          ))}
        </ul>
      </nav>

      <div className="flex flex-col items-center gap-1.5 pt-2">
        <ContrastToggle variant="rail" />
        <DarkModeToggle variant="rail" />
        {showLanguage && <LanguageSelector variant="rail" />}
        <UserAuthMenu variant="rail" />
      </div>
    </div>
  );
}

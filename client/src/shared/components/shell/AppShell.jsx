// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useUIConfig } from '../../contexts/UIConfigContext';
import useMediaQuery from '../../hooks/useMediaQuery';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import Icon from '../Icon';
import BrandTitle from '../BrandTitle';
import BrandMark from './BrandMark';
import FamilyRail from './FamilyRail';
import AreaPanel from './AreaPanel';
import { findOpenModal, SHELL_DRAWER_ATTRIBUTE } from '../../utils/openModal';
import {
  DOCKED_FROM,
  DRAWER_BELOW,
  readLastChatRoute,
  readPanelState,
  rememberChatRoute,
  writePanelState
} from './areas';
import {
  SIDEBAR_SESSION_KEY,
  WORKSPACE_PANE_EVENT,
  shouldAutoCollapseSidebar
} from '../../../features/workspace/utils/workspaceState';

/**
 * The title of an area: the panel's heading, the page header's label while the
 * panel is hidden, and the phone top bar's title.
 *
 * @param {string} area
 * @param {Function} t
 * @returns {string}
 */
export function areaTitle(area, t) {
  switch (area) {
    case 'admin':
      return t('shell.rail.admin', 'Administration');
    case 'projects':
      return t('sidebar.projects', 'Projects');
    case 'tasks':
      return t('sidebar.tasks', 'Scheduled tasks');
    case 'library':
      return t('sidebar.library', 'Library');
    case 'home':
      return t('shell.rail.home', 'Home');
    default:
      return t('shell.rail.chat', 'Chat');
  }
}

/**
 * Whether a docked panel is open: the stored choice per panel, else open.
 *
 * @param {string|null} panelKey
 * @returns {boolean}
 */
function storedOpen(panelKey) {
  if (!panelKey) return false;
  const state = readPanelState();
  return state[panelKey] !== false;
}

/**
 * The app shell (concept "iHub in the iFinder family", Layout): the 72 px
 * family rail, the 280 px area panel of the current area, then the content.
 *
 * - From 1090 px the panel is docked and can be hidden; the choice is stored
 *   per panel (`ihub_area_panel`).
 * - From 768 to 1089 px it is hidden by default and, when shown, overlays the
 *   content; the content is `inert` then, and Escape or a click beside it closes it.
 * - Below 768 px the rail is hidden. A 48 px top bar has the menu button, the
 *   brand and the area's title; the menu opens the rail and the panel as a
 *   focus-trapped drawer.
 * - In the hosted mode (`showRail={false}`, iHub inside iFinder) there is no
 *   rail and no brand: the host's rail is there. The panel stays.
 *
 * The panel is mounted once and stays mounted while hidden, so what it holds
 * survives a hide (a confirmation dialog, an inline rename).
 *
 * @param {Object} props
 * @param {string} props.area - The current area (`areaForPath`).
 * @param {'chat'|'admin'|null} props.panelKey - Which panel the area shows (stored state key).
 * @param {React.ReactNode} props.panel - The panel's content, or null for none.
 * @param {(close: () => void, options: { closeDrawer: () => void }) => React.ReactNode}
 *   [props.renderPanel] - Like `panel`, given a function that closes the drawer or the
 *   overlay after a link was followed, and one that closes only the phone drawer (before a
 *   dialog opens from the panel: the overlay stays, so the focus can return into it).
 * @param {boolean} [props.showRail=true] - False in the hosted mode.
 * @param {React.ReactNode} props.children - The content column (it holds the page's `<main>`).
 * @returns {JSX.Element}
 */
export default function AppShell({ area, panelKey, renderPanel, showRail = true, children }) {
  const { t, i18n } = useTranslation();
  const { uiConfig } = useUIConfig();
  const location = useLocation();
  const isPhone = !useMediaQuery(`(min-width: ${DRAWER_BELOW}px)`);
  const isWide = useMediaQuery(`(min-width: ${DOCKED_FROM}px)`);
  const panelId = useId();
  const hasPanel = Boolean(panelKey && renderPanel);
  // The page header and the phone's top bar name the area; the panel names its content.
  const title = areaTitle(area, t);
  const panelTitle = areaTitle(panelKey === 'admin' ? 'admin' : 'chat', t);

  // Docked (wide) state, per panel and stored.
  const [dockedOpen, setDockedOpen] = useState(() => storedOpen(panelKey));
  // The overlay (768–1089 px) and the phone drawer are never stored.
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const showButtonRef = useRef(null);
  const hideButtonRef = useRef(null);
  const menuButtonRef = useRef(null);
  const drawerRef = useRef(null);
  const focusAfterToggleRef = useRef(null);

  // The area changed: its panel brings its own stored state.
  useEffect(() => {
    setDockedOpen(storedOpen(panelKey));
  }, [panelKey]);

  // The rail's Chat item returns to the last chat-area route of this tab. On a chat route that
  // is the current one (no lag behind the render); elsewhere the one kept in state.
  const currentRoute = `${location.pathname}${location.search}`;
  const [storedChatRoute, setStoredChatRoute] = useState(() => readLastChatRoute());
  const lastChatRoute = area === 'chat' ? currentRoute : storedChatRoute;

  // A route change closes the overlay and the drawer, and remembers chat routes for the rail.
  useEffect(() => {
    setOverlayOpen(false);
    setDrawerOpen(false);
    if (area === 'chat') {
      rememberChatRoute(currentRoute);
      setStoredChatRoute(currentRoute);
    }
  }, [area, currentRoute]);

  // Leaving a width closes what belongs to it.
  useEffect(() => {
    if (!isPhone) setDrawerOpen(false);
    if (isWide || isPhone) setOverlayOpen(false);
  }, [isPhone, isWide]);

  const mode = isPhone ? 'drawer' : isWide ? 'docked' : 'overlay';
  const panelVisible = hasPanel && (isPhone ? true : isWide ? dockedOpen : overlayOpen);

  // The workspace pane folds the docked Chat panel below 1280 px when it opens
  // (once per tab session) and unfolds it when it closes. A fold the pane made
  // is not stored, and a show by the user always wins. Only a docked panel
  // folds: below 1090 px the panel is an overlay or the drawer, closed while
  // the pane is used, so there is nothing to fold (and nothing to announce).
  const autoCollapsedRef = useRef(false);
  const userShownRef = useRef(false);
  const dockedOpenRef = useRef(dockedOpen);
  dockedOpenRef.current = dockedOpen;
  const isWideRef = useRef(isWide);
  isWideRef.current = isWide;
  useEffect(() => {
    if (panelKey !== 'chat') return undefined;
    const onPane = event => {
      const detail = event.detail || {};
      if (detail.open) {
        if (!isWideRef.current) return;
        let already = false;
        try {
          already = sessionStorage.getItem(SIDEBAR_SESSION_KEY) === 'true';
        } catch {
          already = false;
        }
        if (
          !shouldAutoCollapseSidebar({
            viewportWidth: window.innerWidth,
            collapsed: !dockedOpenRef.current,
            alreadyThisSession: already,
            userExpanded: userShownRef.current
          })
        ) {
          return;
        }
        try {
          sessionStorage.setItem(SIDEBAR_SESSION_KEY, 'true');
        } catch {
          // Without storage it may fold again in this tab: harmless.
        }
        autoCollapsedRef.current = true;
        setDockedOpen(false);
        detail.onCollapsed?.();
      } else if (autoCollapsedRef.current) {
        autoCollapsedRef.current = false;
        setDockedOpen(true);
      }
    };
    window.addEventListener(WORKSPACE_PANE_EVENT, onPane);
    return () => window.removeEventListener(WORKSPACE_PANE_EVENT, onPane);
  }, [panelKey]);

  const showPanel = useCallback(() => {
    focusAfterToggleRef.current = 'hide';
    if (isWide) {
      userShownRef.current = true;
      autoCollapsedRef.current = false;
      setDockedOpen(true);
      if (panelKey) writePanelState(panelKey, true);
    } else {
      setOverlayOpen(true);
    }
  }, [isWide, panelKey]);

  const hidePanel = useCallback(() => {
    if (isPhone) {
      // The drawer's focus trap hands the focus back to the menu button.
      setDrawerOpen(false);
      return;
    }
    focusAfterToggleRef.current = 'show';
    if (isWide) {
      autoCollapsedRef.current = false;
      setDockedOpen(false);
      if (panelKey) writePanelState(panelKey, false);
    } else {
      setOverlayOpen(false);
    }
  }, [isPhone, isWide, panelKey]);

  // After a show or a hide the focus lands on the counterpart button.
  useEffect(() => {
    const target = focusAfterToggleRef.current;
    if (!target) return;
    focusAfterToggleRef.current = null;
    (target === 'show' ? showButtonRef : hideButtonRef).current?.focus();
  }, [dockedOpen, overlayOpen]);

  // The overlay closes on Escape, unless a dialog opened from it has the key (the dialog's own
  // Escape listener is on the window and runs after this one on the document).
  useEffect(() => {
    if (!overlayOpen) return undefined;
    const onKey = event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !findOpenModal()) {
        event.preventDefault();
        hidePanel();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [overlayOpen, hidePanel]);

  // The phone drawer is a modal dialog: trap the focus, close on Escape, lock the page scroll.
  useFocusTrap(drawerRef, { isActive: isPhone && drawerOpen, returnFocusOnDeactivate: true });
  useEffect(() => {
    if (!(isPhone && drawerOpen)) return undefined;
    const onKey = event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setDrawerOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [isPhone, drawerOpen]);

  const closeTransient = useCallback(() => {
    setDrawerOpen(false);
    setOverlayOpen(false);
  }, []);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const panelContent = hasPanel ? renderPanel(closeTransient, { closeDrawer }) : null;
  const drawerVisible = isPhone && drawerOpen;
  const contentInert = drawerVisible || (mode === 'overlay' && overlayOpen);
  const showLabel = t('shell.panel.show', 'Show panel');

  const brand = (
    <Link to="/" className="flex items-center gap-2 min-w-0 rounded-md">
      <BrandMark size={24} />
      <BrandTitle
        uiConfig={uiConfig}
        currentLanguage={i18n.language}
        className="text-sm truncate"
      />
    </Link>
  );

  return (
    <div className="relative flex flex-1 min-h-0 overflow-hidden" data-testid="app-shell">
      {/* The navigation: rail and panel side by side; on a phone, the same two in the drawer. */}
      {drawerVisible && (
        <div
          className="fixed inset-0 z-40 bg-scrim"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      <div
        ref={drawerRef}
        {...(isPhone
          ? {
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': t('shell.drawer.label', 'Navigation'),
              [SHELL_DRAWER_ATTRIBUTE]: '',
              hidden: !drawerOpen,
              inert: !drawerOpen ? true : undefined
            }
          : {})}
        data-testid={isPhone ? 'shell-drawer' : undefined}
        className={
          isPhone
            ? `fixed inset-y-0 left-0 z-50 flex bg-sunken shadow-xl ${
                hasPanel ? 'w-[min(336px,86vw)]' : ''
              }`
            : 'contents'
        }
      >
        {showRail && (
          <FamilyRail
            area={area}
            compact={isPhone}
            onNavigate={closeTransient}
            lastChatRoute={lastChatRoute}
          />
        )}
        {hasPanel && (
          <AreaPanel
            ref={hideButtonRef}
            id={panelId}
            title={panelTitle}
            mode={mode}
            railShown={showRail}
            visible={panelVisible}
            onHide={hidePanel}
          >
            {panelContent}
          </AreaPanel>
        )}
      </div>

      {/* Clicking beside the overlay closes it. */}
      {mode === 'overlay' && overlayOpen && (
        <div
          className={`absolute inset-y-0 right-0 z-30 bg-scrim ${showRail ? 'left-18' : 'left-0'}`}
          aria-hidden="true"
          data-testid="overlay-scrim"
          onClick={hidePanel}
        />
      )}

      <div
        className="flex flex-col flex-1 min-w-0 overflow-hidden"
        inert={contentInert ? true : undefined}
        data-testid="shell-content"
      >
        {isPhone ? (
          // The phone's top bar: the only way to reach the navigation there.
          <div className="flex items-center gap-2 h-12 px-2 border-b border-line bg-bg flex-none">
            {(showRail || hasPanel) && (
              <button
                ref={menuButtonRef}
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label={t('sidebar.openMenu', 'Open navigation')}
                aria-expanded={drawerOpen}
                aria-haspopup="dialog"
                className="w-11 h-11 flex flex-none items-center justify-center rounded-md text-fg-muted-strong hover:bg-sunken-hover"
              >
                <Icon name="menu" size="md" />
              </button>
            )}
            {showRail && brand}
            <span className="ml-auto truncate pr-2 text-sm font-medium text-fg-muted">{title}</span>
          </div>
        ) : (
          hasPanel &&
          !panelVisible && (
            // The page header while the panel is hidden: the way to show it again.
            <div className="flex items-center gap-2 h-12 px-2 border-b border-line bg-bg flex-none">
              <button
                ref={showButtonRef}
                type="button"
                onClick={showPanel}
                aria-expanded={false}
                aria-controls={panelId}
                aria-label={showLabel}
                title={showLabel}
                data-testid="show-panel"
                className="w-11 h-11 flex flex-none items-center justify-center rounded-md text-fg-muted hover:bg-sunken-hover hover:text-fg"
              >
                <Icon name="view-columns" size="md" aria-hidden="true" />
              </button>
              <span className="truncate text-sm font-medium text-fg-muted">{title}</span>
            </div>
          )
        )}
        {children}
      </div>
    </div>
  );
}

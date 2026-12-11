// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../Icon';

/**
 * The area panel of the shell (concept "AreaPanel"): 280 px beside the rail,
 * with a 56 px header row holding the area's title (`<h2>`) and the button that
 * hides the panel. The content is the current area's (the Chat panel, the
 * admin navigation).
 *
 * The panel stays mounted while it is hidden (`hidden` + `inert`), so its
 * state (open sections, a running rename, a confirmation) survives.
 *
 * @param {Object} props
 * @param {string} props.id - The panel's id; the show/hide buttons point at it (`aria-controls`).
 * @param {string} props.title - The area's title.
 * @param {boolean} props.visible - Whether the panel is shown.
 * @param {'docked'|'overlay'|'drawer'} props.mode - Beside the content, over it (768–1089 px), or in the phone drawer.
 * @param {boolean} [props.railShown=true] - The rail is beside it (the overlay starts after the rail).
 * @param {() => void} props.onHide - Hides the panel (or closes the drawer).
 * @param {React.Ref<HTMLButtonElement>} [props.ref] - The hide button (focus lands on it after showing).
 * @param {React.ReactNode} props.children
 * @returns {JSX.Element}
 */
export default function AreaPanel({
  id,
  title,
  visible,
  mode,
  railShown = true,
  onHide,
  ref: hideButtonRef,
  children
}) {
  const { t } = useTranslation();
  const inDrawer = mode === 'drawer';
  const hideLabel = inDrawer
    ? t('sidebar.closeMenu', 'Close navigation')
    : t('shell.panel.hide', 'Hide panel');

  const placement =
    mode === 'overlay'
      ? `absolute inset-y-0 z-40 shadow-xl ${railShown ? 'left-18' : 'left-0'}`
      : inDrawer
        ? 'min-w-0 flex-1'
        : 'relative';

  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      data-f6-region="panel"
      data-testid="area-panel"
      data-mode={mode}
      hidden={!visible}
      inert={!visible ? true : undefined}
      className={`${placement} flex flex-none flex-col bg-sunken border-r border-line ${
        inDrawer ? '' : 'w-70'
      } h-full`}
    >
      <div className="flex h-14 flex-none items-center gap-2 pl-4 pr-2">
        <h2 id={`${id}-title`} className="flex-1 min-w-0 truncate text-base font-semibold text-fg">
          {title}
        </h2>
        <button
          ref={hideButtonRef}
          type="button"
          onClick={onHide}
          aria-expanded={inDrawer ? undefined : true}
          aria-controls={inDrawer ? undefined : id}
          aria-label={hideLabel}
          title={hideLabel}
          className="w-11 h-11 flex flex-none items-center justify-center rounded-lg text-fg-muted hover:bg-sunken-hover hover:text-fg transition-colors"
        >
          <Icon name={inDrawer ? 'x' : 'view-columns'} size="md" aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-1 min-h-0 flex-col">{children}</div>
    </section>
  );
}

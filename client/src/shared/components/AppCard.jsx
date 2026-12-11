// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from './Icon';
import { getLocalizedContent } from '../../utils/localizeContent';

/**
 * The one app card of the web app (concept "iHub in the iFinder family",
 * "One shared app card"): a neutral surface with a 1 px line and no shadow at
 * rest, the app's colour only on its icon tile, the name, up to two lines of
 * description, and the info and favourite buttons on the right.
 *
 * The whole card is a link (or a button) through a stretched `::after` on the
 * name, so the inner buttons stay separate Tab stops and nothing interactive
 * is nested in anything interactive.
 *
 * Variants:
 * - `tile`: the card of the apps list and the start page's Apps card.
 * - `row`: one compact line for narrow places (the Office task pane, `AppListPanel`).
 *
 * Structural class hooks (`app-card`, `app-card-icon`, `app-card-name`,
 * `app-card-desc`) let a host stylesheet adapt the layout (the Office pane
 * hides the description on short panes).
 *
 * @param {Object} props
 * @param {Object} props.app - The app (`name`, `description`, `icon`, `color`).
 * @param {'tile'|'row'} [props.variant='tile']
 * @param {string} [props.to] - Where the card links to; without it the card is a button.
 * @param {(app: Object) => void} [props.onSelect] - Called when the card is chosen (button mode,
 *   or in addition to the navigation of a link).
 * @param {string} [props.language] - The language of the name and description (default: the UI's).
 * @param {string} [props.kindLabel] - A kind shown under the description ("Workflow").
 * @param {boolean} [props.isFavorite=false]
 * @param {(event: Event, appId: string) => void} [props.onToggleFavorite] - Shows the star when set.
 * @param {(app: Object) => void} [props.onInfo] - Shows an info button ("About …") when set.
 * @param {React.ReactNode} [props.meta] - Extra marks after the name (a "recent" clock, a badge).
 * @param {React.ReactNode} [props.actions] - Extra controls on the right (a "more actions" menu).
 * @param {string} [props.className] - Classes on the card's root.
 * @returns {JSX.Element}
 *
 * @example
 * <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
 *   {apps.map(app => (
 *     <li key={app.id}>
 *       <AppCard app={app} to={`/apps/${app.id}`} isFavorite={isFav(app.id)} onToggleFavorite={toggle} />
 *     </li>
 *   ))}
 * </ul>
 */
export default function AppCard({
  app,
  variant = 'tile',
  to,
  onSelect,
  language,
  kindLabel,
  isFavorite = false,
  onToggleFavorite,
  onInfo,
  meta = null,
  actions = null,
  className = ''
}) {
  const { t, i18n } = useTranslation();
  const lang = language || i18n.language;
  const name = getLocalizedContent(app.name, lang) || app.id;
  const description = getLocalizedContent(app.description, lang) || '';
  const isRow = variant === 'row';

  const favoriteLabel = isFavorite
    ? t('pages.appsList.unfavorite', 'Remove from favorites')
    : t('pages.appsList.favorite', 'Add to favorites');
  const infoLabel = t('appCard.info', 'About {{name}}', { name });

  // The stretched target: its ::after covers the card, the inner buttons sit above it.
  const targetClass =
    "text-left text-sm font-semibold text-fg outline-hidden after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-focus";
  const nameContent = (
    <span className={`app-card-name ${isRow ? 'block truncate' : 'line-clamp-2'}`}>{name}</span>
  );

  return (
    <div
      className={`app-card group relative flex w-full rounded-xl border border-line bg-surface transition-[box-shadow,border-color] hover:shadow-sm hover:border-line-control ${
        isRow ? 'app-card--row items-center gap-3 p-3' : 'items-start gap-3 p-4'
      } ${className}`}
      data-testid="app-card"
      data-variant={variant}
    >
      <span
        className={`app-card-icon flex flex-none items-center justify-center rounded-lg text-white ${
          isRow ? 'w-8 h-8' : 'w-10 h-10'
        }`}
        style={{ backgroundColor: app.color || '#4f46e5' }}
        aria-hidden="true"
      >
        <Icon name={app.icon || 'chat'} size={isRow ? 'sm' : 'md'} />
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {to ? (
            <Link
              to={to}
              onClick={onSelect ? () => onSelect(app) : undefined}
              className={`min-w-0 ${targetClass}`}
              data-tile-id={app.id}
            >
              {nameContent}
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => onSelect?.(app)}
              className={`min-w-0 ${targetClass}`}
              data-tile-id={app.id}
            >
              {nameContent}
            </button>
          )}
          {meta}
        </span>
        {description && (
          <span
            className={`app-card-desc mt-0.5 text-xs text-fg-muted ${
              isRow ? 'block truncate' : 'line-clamp-2'
            }`}
            title={description}
          >
            {description}
          </span>
        )}
        {kindLabel && (
          <span className="mt-1 block text-xs font-medium text-fg-muted">{kindLabel}</span>
        )}
      </span>

      {/* Positioned without a z-index: above the stretched link by DOM order, and no
          stacking context that would trap an open menu under the next card. */}
      {(onInfo || onToggleFavorite || actions) && (
        <span className="relative flex flex-none items-center gap-0.5 -mr-1 -mt-1">
          {actions}
          {onInfo && (
            <button
              type="button"
              onClick={() => onInfo(app)}
              aria-label={infoLabel}
              title={infoLabel}
              className="flex w-8 h-8 items-center justify-center rounded-lg text-fg-muted hover:bg-subtle hover:text-fg"
            >
              <Icon name="information-circle" size="sm" />
            </button>
          )}
          {onToggleFavorite && (
            <button
              type="button"
              onClick={event => {
                event.preventDefault();
                event.stopPropagation();
                onToggleFavorite(event, app.id);
              }}
              aria-pressed={isFavorite}
              aria-label={favoriteLabel}
              title={favoriteLabel}
              className={`flex w-8 h-8 items-center justify-center rounded-lg hover:bg-subtle transition-opacity ${
                isFavorite
                  ? 'opacity-100'
                  : 'opacity-60 [@media(hover:none)]:opacity-100 group-hover:opacity-100 focus:opacity-100'
              }`}
            >
              <Icon
                name="star"
                size="sm"
                className={isFavorite ? 'text-star' : 'text-fg-muted'}
                solid={isFavorite}
              />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import Icon from '../Icon';
import { ACTIVE_MARKER, ACTIVE_ROW_WEIGHT } from './navStyles';
import useRailItems from './useRailItems';

/**
 * Some of the rail's area items as panel rows, for the hosted mode, where the
 * host's rail replaces iHub's. The Chat panel lists Projects, Scheduled tasks
 * (with the number of new runs) and Library; the Admin panel lists Home and
 * Chat, the way back out of the admin. Each item appears only where its
 * feature is on for the viewer (the rail's gates, `useRailItems`).
 *
 * @param {Object} props
 * @param {string} [props.area] - The current area (marks the current item).
 * @param {Array<'home'|'chat'|'projects'|'tasks'|'library'>} props.ids - The rail items to list,
 *   in the rail's order.
 * @param {string|null} [props.lastChatRoute=null] - The last chat-area route of this tab (the
 *   Chat item's target).
 * @param {() => void} [props.onNavigate] - Called when a link was followed.
 * @param {string} [props.testId]
 * @returns {JSX.Element|null}
 *
 * @example
 * <AreaLinks area="admin" ids={['home', 'chat']} lastChatRoute={readLastChatRoute()} />
 */
export default function AreaLinks({
  area,
  ids,
  lastChatRoute = null,
  onNavigate = () => {},
  testId
}) {
  const { primary, bottom } = useRailItems(area, { lastChatRoute });
  const newRuns = bottom.find(item => item.id === 'notifications')?.badge || null;
  const items = primary.filter(item => ids.includes(item.id));
  if (items.length === 0) return null;
  return (
    <ul className="px-2 pb-1" data-testid={testId}>
      {items.map(item => {
        const badge = item.id === 'tasks' ? newRuns : null;
        return (
          <li key={item.id}>
            <Link
              to={item.to}
              onClick={onNavigate}
              aria-current={item.active ? 'page' : undefined}
              className={`flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm transition-colors text-left ${
                item.active
                  ? `bg-primary-subtle text-primary-fg ${ACTIVE_ROW_WEIGHT} ${ACTIVE_MARKER}`
                  : 'font-medium text-fg-secondary hover:bg-sunken-hover'
              }`}
            >
              <Icon
                name={item.icon}
                size="sm"
                className={item.active ? 'text-primary-fg' : 'text-fg-muted'}
              />
              <span className="flex-1 min-w-0 truncate">{item.label}</span>
              {badge && (
                <span className="text-xs font-semibold text-primary-fg bg-primary-subtle rounded px-1.5">
                  <span className="sr-only">, </span>
                  {badge}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import Icon from '../../../shared/components/Icon';

const SIZES = { md: 'w-10 h-10', lg: 'w-12 h-12' };

/**
 * The tile of an agent: its icon on its colour, or a chip on indigo.
 *
 * @param {Object} props
 * @param {{icon?: string, color?: string}} props.agent
 * @param {'md'|'lg'} [props.size='md']
 */
export default function AgentAvatar({ agent, size = 'md' }) {
  return (
    <span
      aria-hidden="true"
      className={`${SIZES[size] || SIZES.md} shrink-0 inline-flex items-center justify-center rounded-xl text-white ${
        agent?.color ? '' : 'bg-indigo-600'
      }`}
      style={agent?.color ? { backgroundColor: agent.color } : undefined}
    >
      <Icon name={agent?.icon || 'cpu-chip'} size="md" />
    </span>
  );
}

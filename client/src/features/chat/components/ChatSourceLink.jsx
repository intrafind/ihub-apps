// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link, useInRouterContext } from 'react-router-dom';
import { agentChatLink } from '../../../../../shared/sources/index.js';
import { buildAppHref } from '../../../utils/runtimeBasePath';

/**
 * A link to the earlier chat a source names (`source.chat`). It opens in the
 * same tab like every chat of iHub; a surface without a router loads the page.
 *
 * @param {Object} props
 * @param {{chat: {agentId: string, chatId: string}}} props.source
 * @param {string} [props.className]
 * @param {import('react').Ref} [props.linkRef]
 * @param {import('react').ReactNode} props.children
 */
export default function ChatSourceLink({ source, className, linkRef, children }) {
  const routed = useInRouterContext();
  const path = agentChatLink(source.chat.agentId, source.chat.chatId);
  return routed ? (
    <Link ref={linkRef} to={path} className={className}>
      {children}
    </Link>
  ) : (
    <a ref={linkRef} href={buildAppHref(path)} className={className}>
      {children}
    </a>
  );
}

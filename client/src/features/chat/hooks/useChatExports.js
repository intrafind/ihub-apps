// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { isActiveChatExport } from '../../../../../shared/chatExport.js';

/** How often to ask how far a running export is. */
const POLL_MS = 3000;

/**
 * The exports of chats, followed while one is being written.
 *
 * @param {() => Promise<Object[]>} list - Loads them. Must be the same function on each render.
 * @param {() => void} [onEnded] - An export has ended since the last look.
 * @returns {{ items: Object[]|null, running: boolean, loadError: { text: string }|null,
 *   load: () => Promise<void> }}
 */
export function useChatExports(list, onEnded) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState(null);
  // The status each export had at the last look: tells which ones have ended since.
  const statusRef = useRef(new Map());
  const latestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++latestRef.current;
    try {
      const next = await list();
      if (request !== latestRef.current) return;
      const ended = next.filter(
        item =>
          isActiveChatExport(statusRef.current.get(item.id)) && !isActiveChatExport(item.status)
      );
      statusRef.current = new Map(next.map(item => [item.id, item.status]));
      setItems(next);
      setLoadError(null);
      for (const item of ended) {
        announce(
          t(
            item.status === 'done'
              ? 'admin.governance.export.announceDone'
              : 'admin.governance.export.announceFailed'
          )
        );
      }
      if (ended.length > 0) onEnded?.();
    } catch (err) {
      if (request !== latestRef.current) return;
      // An object, so that a second failure with the same text is a change too and the page
      // looks again.
      setLoadError({ text: apiErrorMessage(err, t, t('admin.governance.export.loadError')) });
    }
  }, [list, t, announce, onEnded]);

  useEffect(() => {
    void load();
  }, [load]);

  // The time of the next look counts from the end of this one, so slow answers never pile up.
  const running = Boolean(items?.some(item => isActiveChatExport(item.status)));
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
  }, [running, items, loadError, load]);

  return { items, running, loadError, load };
}

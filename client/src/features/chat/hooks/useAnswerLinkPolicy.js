// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { usePlatformConfig } from '../../../shared/contexts/platformConfigContextValue';
import {
  unverifiedLinkMode,
  verifiedLinkMap,
  verifiedLinkSignature
} from '../../../../../shared/sources/answerLinks.js';

/**
 * What the chat does with a link in an answer that no source backs
 * (`answers.unverifiedLinks`): `confirm`, `text` or `allow`. Read from the
 * platform config; surfaces without the platform config provider (the Office
 * task pane, the browser extension) fetch it. Until it is known, and when it
 * cannot be read, it is `confirm`.
 *
 * @returns {'confirm'|'text'|'allow'}
 */
export function useUnverifiedLinkMode() {
  const { platformConfig } = usePlatformConfig();
  const fromContext = platformConfig?.answers?.unverifiedLinks;
  const [fetched, setFetched] = useState(null);

  useEffect(() => {
    if (platformConfig) return undefined;
    let alive = true;
    // Loaded only here, for surfaces without the provider, so the chat's message list does
    // not pull the whole API client in. Any failure keeps the safe default.
    import('../../../api/endpoints/config')
      .then(({ fetchPlatformConfig }) => fetchPlatformConfig())
      .then(config => {
        if (alive) setFetched(config?.answers?.unverifiedLinks ?? null);
      })
      .catch(() => {
        // The safe default stays.
      });
    return () => {
      alive = false;
    };
  }, [platformConfig]);

  return unverifiedLinkMode(platformConfig ? fromContext : fetched);
}

/**
 * The link policy for the answers of one chat: the mode and every address the
 * chat's answers have as a source. The object stays the same while the mode
 * and the set of addresses do, so streaming text does not re-render the other
 * answers.
 *
 * @param {Array} messages - The chat's messages.
 * @returns {{mode: string, verified: Map<string, string>}}
 */
export function useAnswerLinkPolicy(messages) {
  const mode = useUnverifiedLinkMode();
  const verified = useMemo(() => verifiedLinkMap(messages), [messages]);
  const signature = verifiedLinkSignature(verified);
  // Keyed by the signature, not the map: a new map with the same addresses keeps the policy.
  // eslint-disable-next-line @eslint-react/exhaustive-deps
  return useMemo(() => ({ mode, verified }), [mode, signature]);
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

/**
 * Text a screen reader also hears when it changes. `onAppear` says it when it first shows as well,
 * as for an error.
 */
export default function Spoken({ as: Tag = 'p', onAppear = false, children, ...rest }) {
  const announce = useAnnounce();
  const elementRef = useRef(null);
  const saidRef = useRef(null);
  useEffect(() => {
    const text = elementRef.current?.textContent || '';
    if (text === saidRef.current) return;
    if (saidRef.current !== null || onAppear) announce(text);
    saidRef.current = text;
  });
  return (
    <Tag ref={elementRef} {...rest}>
      {children}
    </Tag>
  );
}

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useAnnounce } from '../announce/AnnouncerProvider';

/** An error line in the page that a screen reader hears through the page's one live region. */
function AnnouncedError({ message, id, className = 'text-sm text-danger' }) {
  const announce = useAnnounce();
  useEffect(() => announce(message), [announce, message]);
  return (
    <p id={id} className={className}>
      {message}
    </p>
  );
}

export default AnnouncedError;

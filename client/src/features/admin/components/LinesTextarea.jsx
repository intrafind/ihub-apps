// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { linesOf, textOfLines } from '../utils/modelRoutingForm';

/**
 * A list typed one item per line. While the admin types, the field keeps the
 * text as typed (an empty last line after Enter included); the list is
 * updated on each change and the field shows it tidied once it loses focus.
 */
export default function LinesTextarea({ lines, onLines, ...props }) {
  const [typed, setTyped] = useState(null);
  return (
    <textarea
      {...props}
      value={typed ?? textOfLines(lines)}
      onChange={event => {
        setTyped(event.target.value);
        onLines(linesOf(event.target.value));
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

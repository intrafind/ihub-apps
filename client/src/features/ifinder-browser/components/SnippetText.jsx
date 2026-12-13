// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Fragment } from 'react';

/** The highlight of a matched word, light and dark (frontend.md 1.12). */
export const MATCH_CLASS =
  'rounded-sm bg-yellow-200 px-0.5 font-semibold text-gray-900 dark:bg-yellow-500/30 dark:text-yellow-100'; // palette-ok: fixed text on a fixed yellow mark; no token has these pairs (bg-highlight is amber-100/amber-700 at 40 %)

/**
 * One snippet's segments as text: a matched segment inside `<mark>`, every
 * other one as plain text.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderSnippetSegment[]} props.segments
 * @returns {JSX.Element}
 */
export function SegmentText({ segments }) {
  return segments.map((segment, index) =>
    segment.match ? (
      // Segments have no id; their order is their identity.
      // eslint-disable-next-line @eslint-react/no-array-index-key
      <mark key={index} className={MATCH_CLASS}>
        {segment.text}
      </mark>
    ) : (
      // eslint-disable-next-line @eslint-react/no-array-index-key
      <Fragment key={index}>{segment.text}</Fragment>
    )
  );
}

/**
 * Snippet text from the server's segments (frontend.md 1.12, control C16):
 * each segment `{ text, match }` becomes text, a matched one inside `<mark>`.
 * React escapes the text, so a segment holding `<img onerror=…>` shows those
 * characters and runs nothing. No markup is ever built from a string, and
 * nothing in this feature may insert raw HTML (a grep test
 * watches the folder).
 *
 * Several snippets are joined with " … " and clamped to two lines.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderSnippetSegment[][]} props.snippets
 * @returns {JSX.Element|null}
 */
export default function SnippetText({ snippets }) {
  if (!Array.isArray(snippets) || snippets.length === 0) return null;
  return (
    <p className="line-clamp-2 text-sm leading-snug text-fg-secondary [overflow-wrap:anywhere]">
      {snippets.map((segments, index) => (
        // eslint-disable-next-line @eslint-react/no-array-index-key
        <Fragment key={index}>
          {index > 0 && ' … '}
          <SegmentText segments={segments} />
        </Fragment>
      ))}
    </p>
  );
}

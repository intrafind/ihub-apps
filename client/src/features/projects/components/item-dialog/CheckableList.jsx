// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The status badge of an unavailable row ("Already linked", "Already added").
 * Dark text on a light grey pill and light text on a dark grey pill. In the
 * Classic look the tokens are gray-700 on gray-100 (about 9.4:1) and gray-200
 * on gray-700 (8.3:1), well above the 4.5:1 that WCAG 1.4.3 asks for.
 */
const STATUS_BADGE =
  'shrink-0 inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full bg-subtle text-fg-secondary-strong';

/**
 * A scrolling list of rows with a checkbox each, as the "Add item" dialog
 * shows documents to link and pages of a website to add. A row the project
 * has already is shown ticked and disabled, and says so in words: its
 * `status` text appears as a badge. Rows are never only greyed out (the old
 * `opacity-60` dimmed the text below the contrast WCAG asks for, and told a
 * colour-blind or screen-reader user nothing).
 *
 * @param {Object} props
 * @param {Array<{key: string, checked: boolean, disabled?: boolean, muted?: boolean,
 *   status?: string, onToggle: () => void, content: JSX.Element, badge?: JSX.Element,
 *   action?: JSX.Element}>} props.rows - `content` sits in the checkbox's label;
 *   `status` is the text badge of an unavailable row ("Already linked"), read as
 *   part of the label; `badge` holds any other marks (a file type, an item's
 *   state); `action` (a button) sits beside the label. `muted` marks a row that
 *   cannot be chosen: it drops the hover highlight, and nothing else.
 * @param {string} [props.emptyText] - Shown when there are no rows.
 * @param {string} [props.testId]
 * @returns {JSX.Element}
 */
function CheckableList({ rows, emptyText, testId }) {
  return (
    <ul
      className="max-h-64 overflow-y-auto border border-gray-200 dark:border-gray-700 rounded-md divide-y divide-gray-100 dark:divide-gray-700"
      data-testid={testId}
    >
      {rows.length === 0 && emptyText && (
        <li className="p-3 text-sm text-gray-500 dark:text-gray-400">{emptyText}</li>
      )}
      {rows.map(row => (
        <li key={row.key} className="flex items-center">
          <label
            className={`flex items-center gap-3 flex-1 min-w-0 px-3 py-2 text-sm ${
              row.muted ? '' : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
            }`}
          >
            <input
              type="checkbox"
              checked={row.checked}
              onChange={row.onToggle}
              disabled={row.disabled}
              className="h-4 w-4 text-indigo-600 border-gray-300 rounded-sm focus:ring-indigo-500"
            />
            <span className="flex-1 min-w-0">{row.content}</span>
            {row.status && (
              <span className={STATUS_BADGE} data-testid="checkable-row-status">
                {row.status}
              </span>
            )}
            {row.badge}
          </label>
          {row.action && <span className="pr-2">{row.action}</span>}
        </li>
      ))}
    </ul>
  );
}

export default CheckableList;

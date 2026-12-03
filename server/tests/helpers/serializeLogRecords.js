// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Log records captured by a test, as one string a privacy check searches.
 *
 * `JSON.stringify` writes an `Error` as `{}`: its `message` and `stack` are not
 * own enumerable properties. The production logger writes both
 * (`utils/logger.js`), so a check that serialized with `JSON.stringify` alone
 * would pass a record that leaks through `error: new Error(secret)`. Here an
 * `Error` is written with its `message`, its `stack` and its own fields (a
 * `cause`, a `code`), and a `Set` as its values.
 *
 * @param {unknown} records - What the test captured, typically
 *   `[{ level, args }]`.
 * @returns {string}
 *
 * @example
 * serializeLogRecords([{ level: 'error', args: ['failed', { error: new Error('doc-1') }] }]);
 * // contains 'doc-1'
 */
export function serializeLogRecords(records) {
  return (
    JSON.stringify(records, (_key, value) => {
      if (value instanceof Error) {
        // `cause`, like `message` and `stack`, is not enumerable on an Error
        // made with `new Error(text, { cause })`, so the spread does not copy it.
        return { message: value.message, stack: value.stack, cause: value.cause, ...value };
      }
      if (value instanceof Set) return [...value];
      return value;
    }) ?? ''
  );
}

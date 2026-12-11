// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether this is a development build, for warnings meant for developers.
 *
 * Read here, in one module, so that components stay free of `import.meta`:
 * jest loads client code as CommonJS, where `import.meta` is a syntax error,
 * and maps this module to `tests/config/isDevBuildMock.js` (the same pattern
 * as `IS_DEV_BUILD` in `client/src/api/client.js`). A production build
 * replaces `import.meta.env.DEV` with `false`.
 *
 * @type {boolean}
 */
export const IS_DEV_BUILD = import.meta.env?.DEV === true;

export default IS_DEV_BUILD;

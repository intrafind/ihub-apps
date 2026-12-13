// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// jest stand-in for client/src/shared/utils/isDevBuild.js, which reads
// `import.meta` (a syntax error under CommonJS). Tests run as a development build.
export const IS_DEV_BUILD = true;
export default IS_DEV_BUILD;

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// The browser guardrail check without a worker: jest has none, and the
// worker's module uses a Vite `?worker` import. The check then runs on the page.
module.exports = { __esModule: true, default: () => null };

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// The worker of the browser's entity model (#4437): its module uses a Vite
// `?worker` import, which jest cannot load. A test gives the worker with
// `mockImplementation`; without it the browser has none.
module.exports = { __esModule: true, default: jest.fn(() => null), hasPiiModelWorker: true };
